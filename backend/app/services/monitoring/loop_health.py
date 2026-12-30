"""Notice when a background check loop stops finishing its rounds."""

import logging
import threading
import time
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app.db.session import SessionLocal
from collections.abc import Callable

logger = logging.getLogger(__name__)

GRACE_SECONDS = 120
WATCH_SECONDS = 5
DELIVERY_RETRY_SECONDS = 300
_clock = time.monotonic
_loops: list["LoopHealth"] = []


class LoopHealth:
    def __init__(self, what: str, active: Callable[[], bool] = lambda: True) -> None:
        self._what = what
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
            logger.info("%s are running again", self._what)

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
            f"{self._what} have not finished for {minutes} minute{'' if minutes == 1 else 's'}, so statuses may be "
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
    if watchdog.freshness_warning:
        messages.append(watchdog.freshness_warning)
    return messages


def _page_warning(now: datetime) -> str | None:
    from app.models.status_page import StatusPageItem
    from app.models.system_setting import SystemSetting
    from app.services.status_pages.sources import SourceRef, load_current_states

    with SessionLocal() as db:
        live_ping = db.get(SystemSetting, "live_ping_enabled")
        kinds = ("monitor",) if live_ping and str(live_ping.value).lower() in ("false", "0", "") else (
            "device", "service_check", "monitor",
        )
        refs = {SourceRef(kind, device_id, monitor_id, port_target_id) for kind, device_id, monitor_id, port_target_id
                in db.execute(select(StatusPageItem.kind, StatusPageItem.device_id, StatusPageItem.monitor_id,
                                     StatusPageItem.port_target_id).where(StatusPageItem.kind.in_(kinds)).distinct())}
        if not refs:
            return None
        horizon = now + timedelta(seconds=WATCH_SECONDS)
        delayed = sum(state.is_stale(horizon) for state in load_current_states(db, refs, now, include_response=False).values())
    if delayed:
        return (
            f"Monitoring updates for {delayed} status page source{'s' if delayed != 1 else ''} "
            "are late or about to expire. Check Admin → Logs."
        )
    return None


def _email_operators(message: str) -> bool:
    from app.services.notifications import list_notification_profiles, load_notification_settings, send_notification_target

    with SessionLocal() as db:
        settings = load_notification_settings(db)
        profiles = {
            int(profile["id"]): profile for profile in list_notification_profiles(db, redacted=False, migrate_legacy=False)
            if profile["provider"] == "smtp" and profile["enabled"] and profile["config"].get("smtp_to")
        }
    targets = [f"profile:{profile_id}" for profile_id in profiles]
    if not targets and settings.get("smtp_host") and settings.get("smtp_to"):
        targets = ["smtp"]
    if not targets:
        logger.info("Configure an SMTP notification recipient to receive monitoring warnings by email")
        return True
    delivered = False
    for target in targets:
        result = send_notification_target(target, message, settings, profiles)
        if result == "ok":
            delivered = True
        else:
            logger.warning("Could not email monitoring warning via %s: %s", target, result)
    return delivered


class MonitoringWatchdog:
    """Observe published results independently of probes and notification delivery."""

    def __init__(self) -> None:
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._delivery: threading.Thread | None = None
        self._condition = threading.Lock()
        self._incident = 0
        self._reported = False
        self._delivered = False
        self._retry_at = 0.0
        self.freshness_warning: str | None = None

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
                logger.exception("Monitoring watchdog could not read observation freshness")
            self._stop.wait(WATCH_SECONDS)

    def check(self) -> None:
        for health in list(_loops):
            health.log_if_stalled()
        current = _page_warning(datetime.now(timezone.utc))
        if current and not self.freshness_warning:
            logger.error("%s", current)
        elif self.freshness_warning and not current:
            logger.info("Status page monitoring updates are current again")
        self.freshness_warning = current
        message = "\n".join(warnings())

        with self._condition:
            if not message:
                if self._reported:
                    self._incident += 1
                self._reported = self._delivered = False
                self._retry_at = 0.0
                return
            self._reported = True
            if self._delivered or _clock() < self._retry_at or (self._delivery and self._delivery.is_alive()):
                return
            self._retry_at = _clock() + DELIVERY_RETRY_SECONDS
            self._delivery = threading.Thread(
                target=self._send, args=(self._incident, message), name="monitoring-warning-email", daemon=True,
            )
            self._delivery.start()

    def _send(self, incident: int, message: str) -> None:
        try:
            delivered = _email_operators(message)
        except Exception:
            logger.exception("Could not email monitoring warning")
            return
        with self._condition:
            if self._incident == incident:
                self._delivered = delivered


watchdog = MonitoringWatchdog()
