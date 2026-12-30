from __future__ import annotations

import json
import logging
import threading
from datetime import datetime, timedelta, timezone
from functools import partial

from sqlalchemy import select

from app.db.retention import delete_rows_before
from app.db.session import SessionLocal
from app.models.alert_event import AlertEvent
from app.models.alert_rule import AlertRule
from app.services.alerting import snooze as alert_snooze
from app.services.alerting.cooldown import cooldown_ok
from app.models.monitor import Monitor, MonitorCheckHistory
from app.models.notification_delivery import NotificationDelivery
from app.services.monitoring import loop_health
from app.services.monitoring.port_checker import CheckResult, check_url, http_check_limit
from app.services.monitoring.probe_runner import Probe, ProbeRunner
from app.core.secrets import decrypt_secret
from app.services.status_pages import events as status_page_events
from app.services.notifications import (
    list_notification_profiles,
    load_notification_settings,
    send_notification_target,
)

logger = logging.getLogger(__name__)

TICK_SECONDS = 5
HISTORY_RETAIN_DAYS = 30
MAX_CHECK_WORKERS = 8
ROUND_SECONDS = 300


def endpoint_check_limit(monitor: Monitor) -> float:
    # Signing in with OAuth is a second request with its own timeout.
    return http_check_limit(monitor.timeout_seconds) + (monitor.timeout_seconds if monitor.auth_type == "oauth2" else 0)


class StandaloneMonitorService:
    def __init__(self) -> None:
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._last_pruned_at: datetime | None = None
        self._runner = ProbeRunner("endpoint")
        self.health = loop_health.LoopHealth("Endpoint checks")

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        loop_health.register(self.health)
        self._thread = threading.Thread(target=self._run, name="standalone-monitors", daemon=True)
        self._thread.start()
        logger.info("Standalone monitor service started")

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=10)
        self.health.stopped()

    def _run(self) -> None:
        self.health.finished(next_within=ROUND_SECONDS)
        if self._stop.wait(5):
            return
        while True:
            try:
                self._tick()
                self.health.finished(next_within=ROUND_SECONDS)
            except Exception:
                logger.exception("Standalone monitor tick failed")
            loop_health.log_stalled()
            if self._stop.wait(TICK_SECONDS):
                break

    def _tick(self) -> None:
        from app.services.status_pages import evaluator, maintenance
        from app.services.status_pages.sources import SourceRef

        now = datetime.now(timezone.utc)

        # Phase 1 — read what the checks need, then release the connection.
        # HTTP probes and notification sends must never run while a pooled
        # connection is checked out: a stalled target would otherwise pin it
        # (and any transaction on it) for the whole timeout, starving request
        # handlers and other writers.
        with SessionLocal() as db:
            monitors = db.scalars(select(Monitor).where(Monitor.enabled == True)).all()  # noqa: E712
            due = [
                m for m in monitors
                if m.last_checked_at is None
                or (now - self._as_aware(m.last_checked_at)).total_seconds() >= (
                    m.retry_interval_seconds
                    if m.consecutive_failures > 0 and m.check_interval_seconds > 0
                    else m.check_interval_seconds
                )
            ]
            if not due:
                self._prune_history()
                return

            rules = db.scalars(select(AlertRule).where(
                AlertRule.enabled == True,  # noqa: E712
                AlertRule.event_type.in_(("monitor_down", "monitor_slow", "monitor_certificate_expiry")),
            )).all()
            notif_settings = load_notification_settings(db)
            profiles = {
                int(profile["id"]): profile
                for profile in list_notification_profiles(db, redacted=False)
            }
            app_name = self._get_app_name(db)
        suppressed: set[str] = set()
        exits: set[str] = set()
        existing: set[str] = set()
        try:
            with SessionLocal() as db:
                suppressed = maintenance.globally_suppressed(db, now)
                exits = maintenance.take_exit_reevaluations(db, now, ("monitor",))
                existing = {SourceRef("monitor", monitor_id=i).key for i in db.scalars(select(Monitor.id))}
                db.commit()
        except Exception:
            logger.exception("Could not read maintenance windows; monitor alerts are not suppressed this tick")
        snoozes: dict[int, alert_snooze.Snooze] = {}
        try:
            with SessionLocal() as db:
                snoozes = alert_snooze.load(db, "monitor")
        except Exception:
            logger.exception("Could not read alert snoozes; snoozed monitors can alert this tick")
        settled: dict[int, alert_snooze.Snooze] = {}
        evaluated = exits - existing
        exit_fired: set[int] = set()

        # Phase 2 — probe and notify with no session open. `due` and `rules` are
        # detached but still fully loaded, so reading their attributes is safe.
        results: dict[int, object] = {}
        outcomes = self._runner.run({
            (m.id, m.url): Probe(
                partial(
                    check_url, m.url, m.timeout_seconds,
                    method=m.http_method, expected_status_min=m.expected_status_min,
                    expected_status_max=m.expected_status_max, verify_tls=m.verify_tls,
                    follow_redirects=m.follow_redirects, max_redirects=m.max_redirects,
                    accepted_status_codes=m.accepted_status_codes,
                    headers=self._decrypt_json(m.request_headers_encrypted),
                    body=self._decrypt(m.request_body_encrypted), body_encoding=m.body_encoding,
                    auth_type=m.auth_type, auth_username=m.auth_username,
                    auth_password=self._decrypt(m.auth_password_encrypted),
                    bearer_token=self._decrypt(m.bearer_token_encrypted),
                    oauth_token_url=m.oauth_token_url, oauth_client_id=m.oauth_client_id,
                    oauth_client_secret=self._decrypt(m.oauth_client_secret_encrypted),
                    oauth_scopes=m.oauth_scopes, oauth_audience=m.oauth_audience,
                    oauth_auth_method=m.oauth_auth_method,
                    proxy_url=self._decrypt(m.proxy_url_encrypted),
                    tls_ca=self._decrypt(m.tls_ca_encrypted),
                    tls_cert=self._decrypt(m.tls_cert_encrypted),
                    tls_key=self._decrypt(m.tls_key_encrypted),
                    keyword=m.keyword, keyword_inverted=m.keyword_inverted,
                    json_path=m.json_path, json_operator=m.json_operator,
                    expected_value=m.expected_value, cache_bust=m.cache_bust,
                    upside_down=m.upside_down,
                ),
                endpoint_check_limit(m), f"The check of endpoint {m.name}",
            )
            for m in due
        }, MAX_CHECK_WORKERS)
        upside_down = {m.id for m in due if m.upside_down}
        for (monitor_id, _), outcome in outcomes.items():
            if outcome.timed_out:
                inverted = monitor_id in upside_down
                results[monitor_id] = CheckResult(open=inverted, error=None if inverted else "Check did not finish in time")
            elif outcome.error is not None:
                logger.error("Standalone monitor check raised for monitor %d", monitor_id, exc_info=outcome.error)
            else:
                results[monitor_id] = outcome.value

        history_rows = []
        # monitor id -> (consecutive_failures, last_status) to persist in phase 3
        monitor_states: dict[int, tuple[int, str | None]] = {}
        new_events: list[AlertEvent] = []
        new_deliveries: list[NotificationDelivery] = []
        rule_updates: list[tuple[int, datetime]] = []
        fired: set[tuple[int, int]] = set()

        def fire(rule: AlertRule, monitor: Monitor, message: str) -> None:
            if SourceRef("monitor", monitor_id=monitor.id).key in suppressed:
                return
            fired.add((rule.id, monitor.id))
            channels = json.loads(rule.channels) if isinstance(rule.channels, str) else rule.channels
            for channel in channels:
                result = send_notification_target(channel, message, notif_settings, profiles)
                new_deliveries.append(NotificationDelivery(
                    rule_name=rule.name,
                    device_id=None,
                    target=channel,
                    status="sent" if result == "ok" else "failed",
                    detail="" if result == "ok" else str(result)[:255],
                    message=message,
                    event_type=rule.event_type,
                    source_label=(monitor.name or "")[:255],
                    sent_at=now,
                ))
            rule_updates.append((rule.id, now))
            new_events.append(AlertEvent(
                alert_rule_id=rule.id,
                alert_rule_name=rule.name,
                device_id=None,
                event_type=rule.event_type,
                fired_at=now,
                message=message,
            ))

        for monitor in due:
            result = results.get(monitor.id)
            if result is None:
                continue
            was_status = monitor.last_status
            raw_status = "online" if result.open else "offline"
            failures = monitor.consecutive_failures
            new_status = was_status
            if result.open:
                failures = 0
                new_status = "online"
            else:
                failures += 1
                if failures > monitor.max_retries:
                    new_status = "offline"
            monitor_states[monitor.id] = (failures, new_status)
            ref = SourceRef("monitor", monitor_id=monitor.id)
            snooze = snoozes.get(monitor.id)
            snooze_ended = snooze is not None and snooze.ended(now)
            if snooze is not None and snooze.until is None and new_status == "online":
                settled[monitor.id] = snooze
            elif snooze is not None and not snooze_ended:
                suppressed.add(ref.key)
            if not result.open and was_status != "offline":
                # Misses while a monitor is still up (retries); once offline, only the change is logged.
                logger.info(
                    "Monitor %r check failed (%d in a row): %s",
                    monitor.name, failures, (result.error or "Check failed")[:255],
                )
            if new_status != was_status and new_status is not None:
                logger.log(
                    logging.WARNING if new_status == "offline" else logging.INFO,
                    "Monitor %r is %s (was %s)", monitor.name, new_status, was_status or "unknown",
                )

            history_rows.append({
                "monitor_id": monitor.id,
                "checked_at": now,
                "status": raw_status,
                "response_time_ms": round(result.response_time_ms, 2) if result.response_time_ms is not None else None,
                "status_code": result.status_code,
                "error": None if result.open else (result.error or "Check failed")[:255],
                "assertion_detail": result.assertion_detail,
                "response_size_bytes": result.response_size_bytes,
                "cert_expires_at": result.cert_expires_at,
            })

            if was_status != "offline" and new_status == "offline":
                for rule in rules:
                    if rule.event_type != "monitor_down":
                        continue
                    if rule.monitor_id is not None and rule.monitor_id != monitor.id:
                        continue
                    if not self._cooldown_ok(rule, now):
                        continue
                    fire(rule, monitor, self._build_message(
                        "monitor_down", monitor.name, monitor.url, "offline", app_name,
                    ))

            if result.open and result.response_time_ms is not None:
                for rule in rules:
                    if rule.event_type != "monitor_slow" or rule.threshold_ms is None:
                        continue
                    if rule.monitor_id is not None and rule.monitor_id != monitor.id:
                        continue
                    if result.response_time_ms <= rule.threshold_ms:
                        continue
                    if not self._cooldown_ok(rule, now):
                        continue
                    fire(rule, monitor, self._build_message(
                        "monitor_slow", monitor.name, monitor.url, "online", app_name,
                        response_time_ms=result.response_time_ms, threshold_ms=rule.threshold_ms,
                    ))

            if monitor.certificate_expiry_alert and result.cert_expires_at is not None:
                expires_at = self._as_aware(result.cert_expires_at)
                days_remaining = max(0, int((expires_at - now).total_seconds() // 86400))
                if expires_at <= now + timedelta(days=monitor.certificate_expiry_days):
                    for rule in rules:
                        if rule.event_type != "monitor_certificate_expiry":
                            continue
                        if rule.monitor_id is not None and rule.monitor_id != monitor.id:
                            continue
                        if not self._cooldown_ok(rule, now):
                            continue
                        fire(rule, monitor, self._build_message(
                            "monitor_certificate_expiry", monitor.name, monitor.url,
                            "online", app_name, certificate_days_remaining=days_remaining,
                        ))

            if (ref.key in exits or snooze_ended) and ref.key not in suppressed:
                evaluated.add(ref.key)
                waiting = False
                observation = evaluator.Observation(
                    at=now, status=new_status, health={"online": "healthy", "offline": "unhealthy"}.get(new_status, "unknown"),
                    response_ms=result.response_time_ms if result.open else None, cert_expires_at=result.cert_expires_at,
                    cert_days=monitor.certificate_expiry_days if monitor.certificate_expiry_alert else None,
                )
                for rule in rules:
                    if (rule.id, monitor.id) in fired or (rule.id in exit_fired and not snooze_ended):
                        continue
                    if evaluator.predicate(rule, ref, observation) is not True:
                        continue
                    if not self._cooldown_ok(rule, now):
                        waiting = True
                        continue
                    expires_at = self._as_aware(result.cert_expires_at) if result.cert_expires_at is not None else None
                    fire(rule, monitor, self._build_message(
                        rule.event_type, monitor.name, monitor.url, new_status or "unknown", app_name,
                        response_time_ms=result.response_time_ms, threshold_ms=rule.threshold_ms,
                        certificate_days_remaining=max(0, int((expires_at - now).total_seconds() // 86400)) if expires_at else None,
                    ))
                    exit_fired.add(rule.id)
                if snooze_ended and (not waiting or any(monitor_id == monitor.id for _, monitor_id in fired)):
                    settled[monitor.id] = snooze

        # Phase 3 — one short write transaction for everything the tick produced.
        with SessionLocal() as db:
            live_ids: set[int] = set()
            for monitor_id, (failures, last_status) in monitor_states.items():
                row = db.get(Monitor, monitor_id)
                if row is None:  # deleted while the checks were running
                    continue
                live_ids.add(monitor_id)
                row.consecutive_failures = failures
                row.last_status = last_status
                row.last_checked_at = now
                result = results.get(monitor_id)
                if result is not None and result.cert_expires_at is not None:
                    row.last_cert_expires_at = result.cert_expires_at
                    row.last_cert_issuer = result.cert_issuer
            history_rows = [row for row in history_rows if row["monitor_id"] in live_ids]
            if history_rows:
                db.bulk_insert_mappings(MonitorCheckHistory, history_rows)
            for rule_id, triggered_at in rule_updates:
                db_rule = db.get(AlertRule, rule_id)
                if db_rule:
                    db_rule.last_triggered_at = triggered_at
            for event in new_events:
                db.add(event)
            for delivery in new_deliveries:
                db.add(delivery)
            maintenance.clear_exits(db, evaluated, now)
            alert_snooze.settle(db, "monitor", settled)
            db.commit()

        status_page_events.notify_sources_checked(SourceRef("monitor", monitor_id=m) for m in monitor_states)
        self._prune_history()

    def _prune_history(self) -> None:
        now = datetime.now(timezone.utc)
        if self._last_pruned_at is not None and (now - self._last_pruned_at).total_seconds() < 86400:
            return
        try:
            cutoff = now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=HISTORY_RETAIN_DAYS)
            delete_rows_before("monitor_check_history", "checked_at", cutoff)
            self._last_pruned_at = now
        except Exception:
            logger.exception("Failed to prune monitor check history")

    @staticmethod
    def _build_message(
        event_type: str,
        name: str,
        url: str,
        status: str,
        app_name: str,
        response_time_ms: float | None = None,
        threshold_ms: int | None = None,
        certificate_days_remaining: int | None = None,
    ) -> str:
        if event_type == "monitor_down":
            body = f"🔻 Monitor \"{name}\" ({url}) is DOWN"
            return f"{app_name} Alert\n\n{body}"
        if event_type == "monitor_slow":
            rtt_text = f"{response_time_ms:.0f}" if response_time_ms is not None else "?"
            body = f"🐢 Monitor \"{name}\" ({url}) response time {rtt_text} ms is above the {threshold_ms} ms threshold"
            return f"{app_name} Alert\n\n{body}"
        if event_type == "monitor_certificate_expiry":
            days = "?" if certificate_days_remaining is None else str(certificate_days_remaining)
            body = f"🔐 Monitor \"{name}\" ({url}) certificate expires in {days} day(s)"
            return f"{app_name} Alert\n\n{body}"
        return f"{app_name} Alert\n\n{name} ({url}) status: {status}"

    @staticmethod
    def _as_aware(dt: datetime) -> datetime:
        # SQLite round-trips DateTime(timezone=True) columns as naive — every
        # datetime this app stores is UTC, so a naive value is safely UTC too.
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)

    _cooldown_ok = staticmethod(cooldown_ok)

    @staticmethod
    def _get_app_name(db) -> str:  # type: ignore[no-untyped-def]
        try:
            from app.models.system_setting import SystemSetting
            row = db.scalar(select(SystemSetting).where(SystemSetting.key == "app_name"))
            return row.value if row else "NetMap"
        except Exception:
            return "NetMap"

    @staticmethod
    def _decrypt(value: str | None) -> str | None:
        if not value:
            return None
        try:
            return decrypt_secret(value)
        except Exception:
            logger.error("Unable to decrypt a standalone monitor secret")
            return None

    @classmethod
    def _decrypt_json(cls, value: str | None) -> dict[str, str] | None:
        plaintext = cls._decrypt(value)
        if not plaintext:
            return None
        try:
            parsed = json.loads(plaintext)
            return parsed if isinstance(parsed, dict) else None
        except ValueError:
            return None


standalone_monitor_service = StandaloneMonitorService()
