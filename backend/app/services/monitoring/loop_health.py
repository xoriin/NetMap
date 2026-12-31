"""Notice when background checks stop, and tell SuperAdmins about the serious cases."""

import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app.db.session import SessionLocal

logger = logging.getLogger(__name__)

GRACE_SECONDS = 120
WATCH_SECONDS = 5
EMAIL_AFTER_SECONDS = 600
EMAIL_RETRY_SECONDS = 300
EMAIL_GAP = timedelta(hours=6)
EMAIL_SETTING_KEY = "monitoring_delay_emails_enabled"
EMAIL_SENT_KEY = "monitoring_delay_email_sent_at"
_clock = time.monotonic
_loops: list["LoopHealth"] = []


class LoopHealth:
    def __init__(self, what: str, active: Callable[[], bool] = lambda: True) -> None:
        self.what = what
        self._active = active
        self._lock = threading.Lock()
        self._finished_at: float | None = None
        self._due_at: float | None = None
        self._logged = False

    def finished(self, next_within: float) -> None:
        """A round finished; the next one should finish within this many seconds."""
        with self._lock:
            self._finished_at = _clock()
            self._due_at = self._finished_at + next_within + GRACE_SECONDS
            recovered, self._logged = self._logged, False
        if recovered:
            logger.info("%s are running again", self.what)

    def stopped(self) -> None:
        with self._lock:
            self._finished_at = self._due_at = None
            self._logged = False

    def warning(self) -> str | None:
        with self._lock:
            finished_at, due_at = self._finished_at, self._due_at
        now = _clock()
        if due_at is None or now <= due_at or not self._active():
            return None
        minutes = max(1, int((now - finished_at) // 60))
        return (
            f"{self.what} have not finished for {minutes} minute{'' if minutes == 1 else 's'}, so statuses may be "
            "out of date and alerts may not be sent. Check Admin → Logs, then restart NetMap."
        )

    def log_if_stalled(self) -> None:
        message = self.warning()
        if message is None:
            return
        with self._lock:
            already, self._logged = self._logged, True
        if not already:
            logger.error("%s", message)


def register(health: LoopHealth) -> None:
    if health not in _loops:
        _loops.append(health)


def warnings() -> list[str]:
    messages = [message for health in list(_loops) if (message := health.warning())]
    if watchdog.item_warning:
        messages.append(watchdog.item_warning)
    return messages


@dataclass(frozen=True)
class LateItem:
    name: str
    page: str
    last_checked: datetime | None


def _late_items(now: datetime) -> dict:
    """Status page items whose latest result is overdue, by source."""
    from app.models.status_page import StatusPage, StatusPageItem
    from app.models.system_setting import SystemSetting
    from app.services.status_pages.sources import SourceRef, load_current_states

    with SessionLocal() as db:
        live_ping = db.get(SystemSetting, "live_ping_enabled")
        kinds = ("monitor",) if live_ping and str(live_ping.value).lower() in ("false", "0", "") else (
            "device", "service_check", "monitor",
        )
        shown: dict[SourceRef, tuple[str, str]] = {}
        for kind, device_id, monitor_id, port_target_id, name, page in db.execute(
            select(StatusPageItem.kind, StatusPageItem.device_id, StatusPageItem.monitor_id,
                   StatusPageItem.port_target_id, StatusPageItem.display_name, StatusPage.name)
            .join(StatusPage, StatusPage.id == StatusPageItem.page_id)
            .where(StatusPageItem.kind.in_(kinds)).order_by(StatusPageItem.id)
        ):
            shown.setdefault(SourceRef(kind, device_id, monitor_id, port_target_id), (name, page))
        if not shown:
            return {}
        states = load_current_states(db, shown, now, include_response=False)
        return {
            ref: LateItem(*names, states[ref].observed_at)
            for ref, names in shown.items() if ref in states and states[ref].is_stale(now)
        }


def _item_warning(items: list[LateItem]) -> str | None:
    if not items:
        return None
    names = ", ".join(item.name for item in items[:3])
    if len(items) > 3:
        names += f" and {len(items) - 3} more"
    one = len(items) == 1
    return (
        f"{len(items)} status page item{' has' if one else 's have'} not been checked recently: {names}. "
        f"{'Its' if one else 'Their'} status may be out of date. Check Admin → Logs."
    )


def _email_allowed(now: datetime) -> bool:
    from app.models.system_setting import SystemSetting

    with SessionLocal() as db:
        enabled = db.get(SystemSetting, EMAIL_SETTING_KEY)
        if enabled is None or enabled.value != "true":
            return False
        sent = db.get(SystemSetting, EMAIL_SENT_KEY)
        try:
            sent_at = datetime.fromisoformat(sent.value) if sent else None
        except ValueError:
            sent_at = None
    return sent_at is None or not timedelta(0) <= now - sent_at < EMAIL_GAP


def _remember_email(now: datetime) -> None:
    from app.models.system_setting import SystemSetting

    with SessionLocal() as db:
        row = db.get(SystemSetting, EMAIL_SENT_KEY)
        if row is None:
            db.add(SystemSetting(key=EMAIL_SENT_KEY, value=now.isoformat(), updated_at=now))
        else:
            row.value, row.updated_at = now.isoformat(), now
        db.commit()


def _email_operators(stopped: list[str], items: list[LateItem]) -> bool | None:
    """True when sent, None when there is nobody to send it to."""
    from app.services.notifications import monitoring_delay_emails

    with SessionLocal() as db:
        emails = monitoring_delay_emails(db, stopped=stopped, items=[(i.name, i.page, i.last_checked) for i in items])
    if not emails:
        logger.info("Add an email notification method to receive monitoring warnings by email")
        return None
    delivered = False
    for name, send in emails:
        try:
            result = send()
        except Exception:
            logger.warning("Could not email the monitoring warning to %s", name, exc_info=True)
            continue
        if result == "ok":
            delivered = True
        else:
            logger.warning("Could not email the monitoring warning to %s: %s", name, result)
    return delivered


class MonitoringWatchdog:
    """Observe published results independently of probes and notification delivery."""

    def __init__(self) -> None:
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._delivery: threading.Thread | None = None
        self._lock = threading.Lock()
        self._late_since: dict = {}
        self._emailed: set = set()
        self._retry_at = 0.0
        self.item_warning: str | None = None

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="monitoring-watchdog", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=2)

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                self.check()
            except Exception:
                logger.exception("Monitoring watchdog could not read when items were last checked")
            self._stop.wait(WATCH_SECONDS)

    def check(self) -> None:
        for health in list(_loops):
            health.log_if_stalled()
        now, wall = _clock(), datetime.now(timezone.utc)
        items = _late_items(wall)
        stopped = {health.what for health in list(_loops) if health.warning()}
        self._late_since = {key: self._late_since.get(key, now) for key in [*stopped, *items]}
        late = {key: now - since for key, since in self._late_since.items()}

        overdue = [item for ref, item in items.items() if late[ref] >= GRACE_SECONDS]
        warning = _item_warning(overdue)
        if warning and not self.item_warning:
            logger.error("%s", warning)
        elif self.item_warning and not warning:
            logger.info("Status page items are being checked again")
        self.item_warning = warning

        with self._lock:
            self._emailed &= late.keys()
            told_all = any(key in self._emailed for key in stopped)
            serious = {key for key, seconds in late.items() if seconds >= EMAIL_AFTER_SECONDS} - self._emailed
            if not serious or told_all or now < self._retry_at or (self._delivery and self._delivery.is_alive()):
                return
            if not _email_allowed(wall):
                return
            self._retry_at = now + EMAIL_RETRY_SECONDS
            self._delivery = threading.Thread(
                target=self._send, args=(set(late), sorted(stopped), overdue), name="monitoring-warning-email", daemon=True,
            )
            self._delivery.start()

    def _send(self, keys: set, stopped: list[str], items: list[LateItem]) -> None:
        try:
            delivered = _email_operators(stopped, items)
            if delivered is False:
                return
            with self._lock:
                self._emailed |= keys
            if delivered:
                _remember_email(datetime.now(timezone.utc))
        except Exception:
            logger.exception("Could not email the monitoring warning")


watchdog = MonitoringWatchdog()
