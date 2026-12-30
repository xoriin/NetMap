from __future__ import annotations

import json
import logging
import socket
import threading
import time
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import partial

from sqlalchemy import bindparam, case, func, select, update

from app.db.retention import delete_rows_before
from app.db.session import SessionLocal
from app.models.alert_event import AlertEvent
from app.models.alert_rule import AlertRule
from app.services.alerting import snooze as alert_snooze
from app.services.alerting.cooldown import cooldown_ok
from app.models.device import Device
from app.models.monitor_history import DeviceMonitorHistory
from app.models.notification_delivery import NotificationDelivery
from app.models.port_target import DevicePortTarget
from app.models.system_setting import SystemSetting
from app.schemas.tools import PingRequest
from app.services.monitoring import loop_health
from app.services.monitoring.port_checker import CheckResult, check_port, http_check_limit
from app.services.monitoring.probe_runner import Outcome, Probe, ProbeRunner
from app.services.monitoring.health import observed_health, observed_is_healthy
from app.services.monitoring.resolver import resolve_hostname
from app.services.status_pages import events as status_page_events
from app.services.notifications import (
    list_notification_profiles,
    load_notification_settings,
    send_notification_target,
)
from app.services.tools.service import ping_host

logger = logging.getLogger(__name__)

DEFAULT_INTERVAL_SECONDS = 300
HISTORY_RETAIN_DAYS = 30
# Not 53: a firewall that redirects DNS answers it for every address.
LIVE_STATUS_FALLBACK_PORTS = (80, 443, 22, 8080, 8443)
LIVE_STATUS_FALLBACK_TIMEOUT_SECONDS = 0.5
MONITOR_STATUS_WORKERS = 12
HTTP_CHECK_TIMEOUT_SECONDS = 5.0
FLAP_WINDOW_SECONDS = 3600
FLAP_MIN_TRANSITIONS = 4
DEFAULT_LOSS_WINDOW_MINUTES = 60
MIN_LOSS_SAMPLE_SIZE = 3
DEVICE_PROBE_LIMIT_SECONDS = 60.0
port_check_limit = http_check_limit


@dataclass(frozen=True)
class ProbeResult:
    status: str
    rtt_ms: float | None = None
    address: str | None = None  # what was checked; None when there was nothing to check
    lookup_error: str | None = None
    looked_up_at: datetime | None = None


def _device_label(device: Device) -> str:
    return device.display_name or device.hostname or device.ip_address or device.monitored_hostname or ""


class AlertMonitorService:
    def __init__(self) -> None:
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._known: dict[int, str] = {}
        self._known_health: dict[int, str] = {}
        # (device_id, port_target_id) -> was it open on the previous poll
        self._known_ports: dict[tuple[int, int], bool] = {}
        self._lookup_failed: set[int] = set()
        self._flap_times: dict[int, list[datetime]] = {}
        self._initialized = False
        self._check_lock = threading.Lock()
        self._last_pruned_at: datetime | None = None
        self._runner = ProbeRunner("device")
        self.health = loop_health.LoopHealth("Device checks", active=self._live_ping_enabled)

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        loop_health.register(self.health)
        self._thread = threading.Thread(target=self._run, name="alert-monitor", daemon=True)
        self._thread.start()
        logger.info("Alert monitor started")

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=10)
        self.health.stopped()

    def _get_interval(self) -> int:
        try:
            with SessionLocal() as db:
                row = db.scalar(select(SystemSetting).where(SystemSetting.key == "monitor_interval_seconds"))
                if row:
                    return min(3600, max(30, int(row.value)))
        except Exception:
            pass
        return DEFAULT_INTERVAL_SECONDS

    def _live_ping_enabled(self) -> bool:
        try:
            with SessionLocal() as db:
                row = db.scalar(select(SystemSetting).where(SystemSetting.key == "live_ping_enabled"))
                if row:
                    return str(row.value).lower() not in ("false", "0", "")
        except Exception:
            pass
        return True

    def _run(self) -> None:
        self.health.finished(next_within=2 * self._get_interval())
        if self._stop.wait(5):
            return
        while True:
            started = time.monotonic()
            finished = False
            try:
                finished = self._check() if self._live_ping_enabled() else True
            except Exception:
                logger.exception("Alert monitor check failed")
            interval = self._get_interval()
            if finished:
                self.health.finished(next_within=2 * interval)
            # The interval is a start-to-start cadence, not an extra delay after probes.
            remaining = max(0.0, interval - (time.monotonic() - started))
            if self._stop.wait(remaining):
                break

    def _check(self, device_id: int | None = None) -> bool:
        # One worker owns transition state, including on-demand checks.
        if not self._check_lock.acquire(blocking=False):
            return False
        try:
            self._check_devices(device_id)
            return True
        finally:
            self._check_lock.release()

    def _remember(self, current, health, ports, device_id: int | None, lookup_failed: set[int]) -> None:
        # A failed lookup says nothing about the device, so its last known state stands.
        current = {**current, **{d: self._known[d] for d in lookup_failed if d in self._known}}
        health = {**health, **{d: self._known_health[d] for d in lookup_failed if d in self._known_health}}
        self._lookup_failed = lookup_failed if device_id is None else (self._lookup_failed - {device_id}) | lookup_failed
        if device_id is None:
            self._known, self._known_health, self._known_ports = current, health, ports
        else:
            self._known.update(current)
            self._known_health.update(health)
            self._known_ports = {key: value for key, value in self._known_ports.items() if key[0] != device_id}
            self._known_ports.update(ports)

    def _check_devices(self, scoped_device_id: int | None = None) -> None:
        with SessionLocal() as db:
            devices = db.scalars(select(Device).where(
                Device.status != "disabled",
                Device.monitoring_paused == False,  # noqa: E712
                Device.lifecycle == "active",
                *([Device.id == scoped_device_id] if scoped_device_id is not None else []),
            )).all()
            rules = db.scalars(select(AlertRule).where(AlertRule.enabled == True)).all()  # noqa: E712
            port_targets = db.scalars(select(DevicePortTarget).where(DevicePortTarget.enabled == True)).all()  # noqa: E712
            notif_settings = load_notification_settings(db)
            profiles = {
                int(profile["id"]): profile
                for profile in list_notification_profiles(db, redacted=False, migrate_legacy=False)
            }
            app_name = self._get_app_name(db)

        if not devices:
            if scoped_device_id is None:
                self._initialized = True
            return

        # Build per-device port list (global targets + device-specific)
        global_ports = [pt for pt in port_targets if pt.device_id is None]
        device_extra_ports: dict[int, list[DevicePortTarget]] = {}
        for pt in port_targets:
            if pt.device_id is not None:
                device_extra_ports.setdefault(pt.device_id, []).append(pt)

        from app.services.status_pages import maintenance
        from app.services.status_pages.sources import SourceRef

        current: dict[int, str] = {}
        rtt_map: dict[int, float | None] = {}
        probes: dict[int, ProbeResult] = {}
        lookup_failed: set[int] = set()
        current_ports: dict[tuple[int, int], dict] = {}
        device_map = {device.id: device for device in devices}
        history_ids: dict[int, int] = {}
        ports_by_device: dict[int, list[dict]] = {}
        targets_by_key: dict[tuple, DevicePortTarget] = {}
        target_order = {target.id: target.sort_order for target in port_targets}

        def publish(batch: dict[tuple, Outcome]) -> dict[tuple, Probe]:
            next_probes: dict[tuple, Probe] = {}
            pending_history: list[DeviceMonitorHistory] = []
            updates: list[dict] = []
            changed_ports: set[int] = set()
            refs: list[SourceRef] = []
            for key, outcome in batch.items():
                kind, device_id, *_ = key
                at = outcome.observed_at
                if kind == "port":
                    if at is None:
                        continue
                    target = targets_by_key[key]
                    result = outcome.value or CheckResult(
                        open=False, error="Check did not finish in time" if outcome.timed_out else "Probe failed",
                    )
                    entry = {
                        "target_id": target.id,
                        "port": target.port,
                        "label": target.label,
                        "check_type": target.check_type,
                        "open": result.open,
                        "status": "open" if result.open else "closed",
                        "response_time_ms": round(result.response_time_ms, 2) if result.response_time_ms is not None else None,
                        "status_code": result.status_code,
                        "error": result.error,
                        "observed_at": at.isoformat(),
                    }
                    current_ports[(device_id, target.id)] = entry
                    ports_by_device.setdefault(device_id, []).append(entry)
                    changed_ports.add(device_id)
                    refs.append(SourceRef("service_check", device_id=device_id, port_target_id=target.id))
                    continue

                device = device_map[device_id]
                if outcome.error is not None:
                    logger.error("Probe thread raised for device %d", device_id, exc_info=outcome.error)
                probe = outcome.value or ProbeResult("unknown")
                probes[device_id] = probe
                current[device_id], rtt_map[device_id] = probe.status, probe.rtt_ms
                if at is None or probe.lookup_error:
                    lookup_failed.add(device_id)
                if at is None:
                    continue
                pending_history.append(DeviceMonitorHistory(
                    device_id=device_id, checked_at=at, status=probe.status,
                    expected_status=device.expected_status or "online",
                    is_healthy=observed_is_healthy(probe.status, device.expected_status), rtt_ms=probe.rtt_ms,
                ))
                values = {"id": device_id, "monitor_status": probe.status, "last_monitored_at": at}
                if probe.lookup_error:
                    values["monitor_resolution_error"] = probe.lookup_error
                elif probe.looked_up_at:
                    values.update(monitor_resolved_ip=probe.address, monitor_resolved_at=probe.looked_up_at,
                                  monitor_resolution_error=None)
                updates.append(values)
                refs.append(SourceRef("device", device_id=device_id))

                if probe.address:
                    for target in global_ports + device_extra_ports.get(device_id, []):
                        port_key = ("port", device_id, target.id, probe.address, target.port, target.check_type, target.http_path)
                        targets_by_key[port_key] = target
                        next_probes[port_key] = self._port_probe(device, target, probe.address)

            with SessionLocal() as db:
                if updates:
                    live_ids = set(db.scalars(select(Device.id).where(Device.id.in_([row["id"] for row in updates]))))
                    db.bulk_update_mappings(Device, [row for row in updates if row["id"] in live_ids])
                    saved = [row for row in pending_history if row.device_id in live_ids]
                    db.add_all(saved)
                    db.flush()
                    history_ids.update((row.device_id, row.id) for row in saved)
                port_updates = []
                for device_id in changed_ports:
                    if device_id not in history_ids:
                        continue
                    entries = ports_by_device[device_id]
                    entries.sort(key=lambda item: (target_order[item["target_id"]], item["label"].casefold(), item["port"], item["target_id"]))
                    port_updates.append({"history_id": history_ids[device_id], "results": json.dumps(entries)})
                if port_updates:
                    table = DeviceMonitorHistory.__table__
                    db.execute(update(table).where(table.c.id == bindparam("history_id")).values(
                        port_results=bindparam("results"),
                    ), port_updates)
                db.commit()
            status_page_events.notify_sources_checked(refs)
            return {key: probe for key, probe in next_probes.items() if key[1] in history_ids}

        self._runner.run({
            ("device", device.id, device.monitored_hostname or device.ip_address): Probe(
                partial(self._probe_device, device), DEVICE_PROBE_LIMIT_SECONDS, f"The check of {_device_label(device)}",
            )
            for device in devices
        }, MONITOR_STATUS_WORKERS, publish)

        checked_at = datetime.now(timezone.utc)
        suppressed: set[str] = set()
        exits: set[str] = set()
        try:
            with SessionLocal() as db:
                suppressed = maintenance.globally_suppressed(db, checked_at)
                if self._initialized and scoped_device_id is None:
                    exits = maintenance.take_exit_reevaluations(db, checked_at, ("device", "service_check"))
                db.commit()
        except Exception:
            logger.exception("Could not read maintenance windows; device alerts are not suppressed this cycle")
        snoozes: dict[int, alert_snooze.Snooze] = {}
        try:
            with SessionLocal() as db:
                snoozes = {d: s for d, s in alert_snooze.load(db, "device").items() if d in current}
        except Exception:
            logger.exception("Could not read alert snoozes; snoozed devices can alert this cycle")

        self._prune_history()

        known_ports_now = {key: entry["open"] for key, entry in current_ports.items()}
        current_health = {
            device.id: observed_health(current.get(device.id, "unknown"), device.expected_status)
            for device in devices
        }
        ended = {d for d, s in snoozes.items() if s.ended(checked_at)}
        recovered = {
            d for d, s in snoozes.items()
            if s.until is None and current_health[d] == "healthy" and (
                self._known_health.get(d) == "unhealthy"
                or all(entry["open"] for (device_id, _), entry in current_ports.items() if device_id == d)
            )
        }
        suppressed |= self._snooze_keys(snoozes.keys() - ended - recovered, current_ports, exits)
        if not self._initialized or scoped_device_id is not None:
            ended = set()
        ended_keys = self._snooze_keys(ended, current_ports)
        settled = {d: snoozes[d] for d in recovered}

        if not self._initialized and (scoped_device_id is None or scoped_device_id not in self._known):
            self._settle_snoozes(settled)
            self._remember(current, current_health, known_ports_now, scoped_device_id, lookup_failed)
            if scoped_device_id is None:
                self._initialized = True
            logger.debug("Alert monitor: initial state learned for %d devices", len(current))
            return

        if not rules:
            self._clear_exits(exits, checked_at)
            self._settle_snoozes(settled | {d: snoozes[d] for d in ended})
            self._remember(current, current_health, known_ports_now, scoped_device_id, lookup_failed)
            return

        now = checked_at

        rule_updates: list[tuple[int, datetime]] = []
        new_events: list[AlertEvent] = []
        new_deliveries: list[NotificationDelivery] = []
        fired: set[tuple[int, str]] = set()

        def fire(rule: AlertRule, device_id: int, message: str, key: str | None = None) -> bool:
            key = key or SourceRef("device", device_id=device_id).key
            if key in suppressed:
                return False
            fired.add((rule.id, key))
            channels = json.loads(rule.channels) if isinstance(rule.channels, str) else rule.channels
            device = device_map.get(device_id)
            source_label = _device_label(device) if device else ""
            for channel in channels:
                result = send_notification_target(channel, message, notif_settings, profiles)
                logger.info("Alert '%s' fired via %s: %s", rule.name, channel, result)
                new_deliveries.append(NotificationDelivery(
                    rule_name=rule.name,
                    device_id=device_id,
                    target=channel,
                    status="sent" if result == "ok" else "failed",
                    detail="" if result == "ok" else str(result)[:255],
                    message=message,
                    event_type=rule.event_type,
                    source_label=(source_label or "")[:255],
                    sent_at=now,
                ))
            rule_updates.append((rule.id, now))
            new_events.append(AlertEvent(
                alert_rule_id=rule.id,
                alert_rule_name=rule.name,
                device_id=device_id,
                event_type=rule.event_type,
                fired_at=now,
                message=message,
            ))
            return True

        waiting: set[int] = set()  # snooze ended while still down, but the rule is cooling down
        ready = {rule.id for rule in rules if self._cooldown_ok(rule, now)}
        checked = {
            device.id: probes[device.id].address or device.monitored_hostname or device.ip_address for device in devices
        }

        for device in devices:
            failed = device.id in lookup_failed
            # Muted during maintenance: tell people when it ends if the lookup is still failing.
            muted_failure = failed and SourceRef("device", device_id=device.id).key in exits | ended_keys
            if not device.monitored_hostname or (failed == (device.id in self._lookup_failed) and not muted_failure):
                continue
            event_type = "device_lookup_failed" if failed else "device_lookup_restored"
            message = self._build_message(
                event_type, _device_label(device), checked[device.id], current[device.id], app_name,
                hostname=device.monitored_hostname, lookup_error=probes[device.id].lookup_error,
            )
            for rule in rules:
                if rule.event_type not in (event_type, "any_status_change"):
                    continue
                if rule.device_id is not None and rule.device_id != device.id:
                    continue
                if self._cooldown_ok(rule, now):
                    fire(rule, device.id, message)
                elif device.id in ended:
                    waiting.add(device.id)

        for device_id, new_status in current.items():
            old_status = self._known.get(device_id, "unknown")
            if new_status == old_status or device_id in lookup_failed:
                continue
            if old_status != "unknown":
                changed = device_map[device_id]
                logger.log(
                    logging.WARNING if new_status == "offline" else logging.INFO,
                    "Device %r is %s (was %s)",
                    _device_label(changed), new_status, old_status,
                )

            self._flap_times.setdefault(device_id, []).append(now)

            device = device_map[device_id]
            label = _device_label(device)

            for rule in rules:
                if rule.device_id is not None and rule.device_id != device_id:
                    continue
                if not self._event_matches(rule.event_type, old_status, new_status):
                    continue
                if not self._cooldown_ok(rule, now):
                    continue
                fire(rule, device_id, self._build_message(rule.event_type, label, checked[device_id], new_status, app_name))

        for device_id, new_health in current_health.items():
            old_health = self._known_health.get(device_id, "unknown")
            if new_health == old_health or new_health == "unknown" or device_id in lookup_failed:
                continue

            device = device_map[device_id]
            label = _device_label(device)
            event_type = (
                "device_unexpected_state"
                if new_health == "unhealthy"
                else "device_expected_state_restored"
            )
            for rule in rules:
                if rule.event_type != event_type:
                    continue
                if rule.device_id is not None and rule.device_id != device_id:
                    continue
                if not self._cooldown_ok(rule, now):
                    continue
                fire(rule, device_id, self._build_message(
                    event_type,
                    label,
                    checked[device_id],
                    current.get(device_id, "unknown"),
                    app_name,
                    expected_status=device.expected_status or "online",
                ))

        for rule, device_id, rtt in self._rtt_breaches(rules, rtt_map, now):
            device = device_map[device_id]
            label = _device_label(device)
            fire(rule, device_id, self._build_message(
                "rtt_above", label, checked[device_id], "online", app_name,
                rtt_ms=rtt, threshold_ms=rule.threshold_ms,
            ))

        for rule, device_id, loss_pct in self._ping_loss_breaches(rules, set(device_map), now):
            device = device_map[device_id]
            label = _device_label(device)
            fire(rule, device_id, self._build_message(
                "ping_loss_above", label, checked[device_id], "online", app_name,
                loss_pct=loss_pct, loss_pct_threshold=rule.loss_pct_threshold,
            ))

        # Service checks (port/service targets): edge-triggered down, threshold-based slow response
        for rule, device_id, target_id, service_label in self._service_down_breaches(rules, self._known_ports, current_ports, now):
            device = device_map.get(device_id)
            if device is None:
                continue
            label = _device_label(device)
            fire(rule, device_id, self._build_message(
                "service_down", label, checked[device_id], "offline", app_name,
                service_label=service_label,
            ), SourceRef("service_check", device_id=device_id, port_target_id=target_id).key)

        for rule, device_id, target_id, response_ms, service_label in self._service_slow_breaches(rules, current_ports, now):
            device = device_map.get(device_id)
            if device is None:
                continue
            label = _device_label(device)
            fire(rule, device_id, self._build_message(
                "service_slow", label, checked[device_id], "online", app_name,
                rtt_ms=response_ms, threshold_ms=rule.threshold_ms, service_label=service_label,
            ), SourceRef("service_check", device_id=device_id, port_target_id=target_id).key)

        # Flapping: devices with too many status transitions inside the window
        cutoff = now - timedelta(seconds=FLAP_WINDOW_SECONDS)
        self._flap_times = {
            device_id: kept
            for device_id, times in self._flap_times.items()
            if (kept := [t for t in times if t >= cutoff]) and (scoped_device_id is not None or device_id in device_map)
        }
        flap_counts = {
            device_id: len(times)
            for device_id, times in self._flap_times.items()
            if len(times) >= FLAP_MIN_TRANSITIONS and device_id in device_map
        }
        for rule in rules:
            if rule.event_type != "device_flapping":
                continue
            if not self._cooldown_ok(rule, now):
                continue
            for device_id, flap_count in flap_counts.items():
                if rule.device_id is not None and rule.device_id != device_id:
                    continue
                device = device_map[device_id]
                label = _device_label(device)
                fire(rule, device_id, self._build_message(
                    "device_flapping", label, checked[device_id], current.get(device_id, "unknown"),
                    app_name, flap_count=flap_count,
                ))

        breaches, evaluated = self._exit_breaches(exits | ended_keys, suppressed, rules, device_map, current, current_ports, app_name, checked)
        for rule, ref, message in breaches:
            if (rule.id, ref.key) in fired:
                continue
            from_snooze = ref.key in ended_keys
            if not (rule.id in ready if from_snooze else self._cooldown_ok(rule, now)):
                if from_snooze:
                    waiting.add(ref.device_id)
            elif fire(rule, ref.device_id, message, ref.key):
                rule.last_triggered_at = now
        waiting -= {SourceRef.from_key(key).device_id for _, key in fired}
        settled |= {d: snoozes[d] for d in ended - waiting if self._snooze_keys({d}, current_ports) <= evaluated}

        if rule_updates or new_events or new_deliveries or evaluated or settled:
            with SessionLocal() as db:
                alert_snooze.settle(db, "device", settled)
                maintenance.clear_exits(db, evaluated, checked_at)
                for rule_id, triggered_at in rule_updates:
                    db_rule = db.get(AlertRule, rule_id)
                    if db_rule:
                        db_rule.last_triggered_at = triggered_at
                for event in new_events:
                    db.add(event)
                for delivery in new_deliveries:
                    db.add(delivery)
                db.commit()

        self._remember(current, current_health, known_ports_now, scoped_device_id, lookup_failed)

    @staticmethod
    def _port_probe(device: Device, target: DevicePortTarget, address: str) -> Probe:
        if target.check_type in ("http", "https"):
            timeout = target.timeout_seconds or HTTP_CHECK_TIMEOUT_SECONDS
            limit = port_check_limit(timeout)
        else:
            timeout = 3.0 if target.check_type == "dhcp" else 2.0
            limit = timeout + 5
        return Probe(
            partial(
                check_port, address, target.port, timeout,
                protocol=target.check_type, http_path=target.http_path, http_method=target.http_method,
                expected_status_min=target.expected_status_min, expected_status_max=target.expected_status_max,
                verify_tls=target.verify_tls, follow_redirects=target.follow_redirects,
            ),
            limit, f"The {target.label} check on {_device_label(device)}",
        )

    def _probe_device(self, device: Device) -> ProbeResult:
        hostname = device.monitored_hostname
        if not hostname:
            status, rtt_ms = self._probe_device_status(device)
            return ProbeResult(status, rtt_ms, (device.ip_address or "").strip() or None)
        lookup = resolve_hostname(hostname)
        if lookup.error:
            return ProbeResult("unknown", lookup_error=lookup.error)
        status, rtt_ms, address = self._probe_addresses(lookup.addresses)
        return ProbeResult(status, rtt_ms, address, looked_up_at=lookup.looked_up_at)

    def _probe_device_status(self, device: Device) -> tuple[str, float | None]:
        if not (device.ip_address or "").strip():
            return "unknown", None
        return self._probe_addresses((device.ip_address,))[:2]

    @staticmethod
    def _probe_addresses(addresses: tuple[str, ...]) -> tuple[str, float | None, str]:
        """Status, response time and the address that answered (or the first one, when none did)."""
        for address in addresses:
            try:
                result = ping_host(PingRequest(host=address, count=3, timeout_seconds=3), allow_public_targets=True)
                if (result.received or 0) > 0:
                    return "online", result.average_ms, address
                logger.debug(
                    "ICMP probe got 0 replies for %s (transmitted=%s, output=%r) — trying TCP fallback",
                    address, result.transmitted,
                    (result.raw_output or "")[:200],
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning("ICMP probe failed for %s: %s — trying TCP fallback", address, exc)

        for address in addresses:
            for port in LIVE_STATUS_FALLBACK_PORTS:
                try:
                    started = time.perf_counter()
                    with socket.create_connection(
                        (address, port),
                        timeout=LIVE_STATUS_FALLBACK_TIMEOUT_SECONDS,
                    ):
                        return "online", round((time.perf_counter() - started) * 1000, 2), address
                except OSError:
                    continue

        logger.debug("All probes failed for %s — marking offline", ", ".join(addresses))
        return "offline", None, addresses[0]

    def _prune_history(self) -> None:
        now = datetime.now(timezone.utc)
        if self._last_pruned_at is not None and (now - self._last_pruned_at).total_seconds() < 86400:
            return
        try:
            cutoff = now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=HISTORY_RETAIN_DAYS)
            delete_rows_before("device_monitor_history", "checked_at", cutoff)
            delete_rows_before("notification_deliveries", "sent_at", cutoff)
            self._last_pruned_at = now
        except Exception:
            logger.exception("Failed to prune monitor history")

    @staticmethod
    def _event_matches(event_type: str, old_status: str, new_status: str) -> bool:
        if event_type == "any_status_change":
            return True
        if event_type == "device_offline":
            return new_status == "offline" and old_status != "offline"
        if event_type == "device_online":
            return new_status == "online" and old_status != "online"
        if event_type == "device_warning":
            return new_status == "warning"
        return False

    @classmethod
    def _rtt_breaches(
        cls,
        rules: list[AlertRule],
        rtt_map: dict[int, float | None],
        now: datetime,
    ) -> list[tuple[AlertRule, int, float]]:
        """Return (rule, device_id, rtt_ms) for every rtt_above rule breach this cycle."""
        breaches: list[tuple[AlertRule, int, float]] = []
        for rule in rules:
            if rule.event_type != "rtt_above" or rule.threshold_ms is None:
                continue
            if not cls._cooldown_ok(rule, now):
                continue
            for device_id, rtt in rtt_map.items():
                if rule.device_id is not None and rule.device_id != device_id:
                    continue
                if rtt is None or rtt <= rule.threshold_ms:
                    continue
                breaches.append((rule, device_id, rtt))
        return breaches

    @classmethod
    def _ping_loss_breaches(
        cls,
        rules: list[AlertRule],
        device_ids: set[int],
        now: datetime,
    ) -> list[tuple[AlertRule, int, float]]:
        """Return (rule, device_id, loss_pct) for every ping_loss_above rule breach this cycle."""
        loss_rules = [r for r in rules if r.event_type == "ping_loss_above" and r.loss_pct_threshold is not None]
        if not loss_rules:
            return []

        breaches: list[tuple[AlertRule, int, float]] = []
        with SessionLocal() as db:
            for rule in loss_rules:
                if not cls._cooldown_ok(rule, now):
                    continue
                window_minutes = rule.loss_window_minutes or DEFAULT_LOSS_WINDOW_MINUTES
                cutoff = now - timedelta(minutes=window_minutes)
                query = select(
                    DeviceMonitorHistory.device_id,
                    func.count(DeviceMonitorHistory.id),
                    func.sum(case((DeviceMonitorHistory.status == "offline", 1), else_=0)),
                ).where(DeviceMonitorHistory.checked_at >= cutoff)
                if rule.device_id is not None:
                    query = query.where(DeviceMonitorHistory.device_id == rule.device_id)
                query = query.group_by(DeviceMonitorHistory.device_id)
                for device_id, total, offline_count in db.execute(query).all():
                    if device_id not in device_ids or total < MIN_LOSS_SAMPLE_SIZE:
                        continue
                    loss_pct = (offline_count or 0) / total * 100
                    if loss_pct >= rule.loss_pct_threshold:
                        breaches.append((rule, device_id, loss_pct))
        return breaches

    @classmethod
    def _service_down_breaches(
        cls,
        rules: list[AlertRule],
        known_ports: dict[tuple[int, int], bool],
        current_ports: dict[tuple[int, int], dict],
        now: datetime,
    ) -> list[tuple[AlertRule, int, int, str]]:
        """Return (rule, device_id, target_id, service_label) for every up->down service transition this cycle."""
        down_rules = [r for r in rules if r.event_type == "service_down"]
        if not down_rules:
            return []
        breaches: list[tuple[AlertRule, int, int, str]] = []
        for (device_id, target_id), entry in current_ports.items():
            was_open = known_ports.get((device_id, target_id))
            # was_open is None the first time this target is seen — nothing to compare yet
            if was_open is None or was_open is False or entry["open"]:
                continue
            for rule in down_rules:
                if rule.port_target_id is not None and rule.port_target_id != target_id:
                    continue
                if not cls._cooldown_ok(rule, now):
                    continue
                breaches.append((rule, device_id, target_id, entry["label"]))
        return breaches

    @classmethod
    def _service_slow_breaches(
        cls,
        rules: list[AlertRule],
        current_ports: dict[tuple[int, int], dict],
        now: datetime,
    ) -> list[tuple[AlertRule, int, int, float, str]]:
        """Return (rule, device_id, target_id, response_time_ms, service_label) for every service_slow breach this cycle."""
        slow_rules = [r for r in rules if r.event_type == "service_slow" and r.threshold_ms is not None]
        if not slow_rules:
            return []
        breaches: list[tuple[AlertRule, int, int, float, str]] = []
        for rule in slow_rules:
            if not cls._cooldown_ok(rule, now):
                continue
            for (device_id, target_id), entry in current_ports.items():
                if rule.port_target_id is not None and rule.port_target_id != target_id:
                    continue
                response_ms = entry.get("response_time_ms")
                if response_ms is None or response_ms <= rule.threshold_ms:
                    continue
                breaches.append((rule, device_id, target_id, response_ms, entry["label"]))
        return breaches

    @staticmethod
    def _snooze_keys(device_ids, current_ports, pending: Iterable[str] = ()) -> set[str]:  # type: ignore[no-untyped-def]
        """Source keys of these devices and their service checks."""
        from app.services.status_pages.sources import SourceRef

        keys = {SourceRef("device", device_id=d).key for d in device_ids}
        keys |= {SourceRef("service_check", device_id=d, port_target_id=t).key for d, t in current_ports if d in device_ids}
        return keys | {key for key in pending if SourceRef.from_key(key).device_id in device_ids}

    @staticmethod
    def _settle_snoozes(settled: dict[int, alert_snooze.Snooze]) -> None:
        if settled:
            with SessionLocal() as db:
                alert_snooze.settle(db, "device", settled)
                db.commit()

    @staticmethod
    def _clear_exits(keys: set[str], taken_at: datetime) -> None:
        if not keys:
            return
        from app.services.status_pages import maintenance

        with SessionLocal() as db:
            maintenance.clear_exits(db, keys, taken_at)
            db.commit()

    @staticmethod
    def _source_deleted(db, ref) -> bool:  # type: ignore[no-untyped-def]
        if db.get(Device, ref.device_id) is None:
            return True
        return ref.port_target_id is not None and db.get(DevicePortTarget, ref.port_target_id) is None

    def _exit_breaches(self, exits, suppressed, rules, device_map, current, current_ports, app_name, checked) -> tuple[list[tuple], set[str]]:
        """Rules still breaching on the fresh observation of sources whose alert suppression ended, plus the keys settled.

        A key stays pending while it is suppressed again or its source exists but has no fresh observation this cycle.
        """
        from app.services.status_pages import evaluator
        from app.services.status_pages.sources import SourceRef

        found: list[tuple] = []
        evaluated: set[str] = set()
        if not exits or not rules:
            return found, evaluated
        with SessionLocal() as db:
            for key in sorted(exits - suppressed):
                ref = SourceRef.from_key(key)
                device = device_map.get(ref.device_id)
                ref_rules = [r for r in rules if r.event_type in evaluator.CONDITION_FAMILY and evaluator.applies(r, ref)]
                observation = evaluator.latest_observation(db, ref, ref_rules) if device is not None and ref_rules else None
                if device is not None and not ref_rules:
                    evaluated.add(key)
                    continue
                if observation is None:
                    if self._source_deleted(db, ref):
                        evaluated.add(key)
                    continue
                evaluated.add(key)
                label = _device_label(device)
                entry = current_ports.get((ref.device_id, ref.port_target_id), {})
                for rule in ref_rules:
                    if evaluator.predicate(rule, ref, observation) is not True:
                        continue
                    counts = observation.loss.get(rule.loss_window_minutes or DEFAULT_LOSS_WINDOW_MINUTES)
                    found.append((rule, ref, self._build_message(
                        rule.event_type, label, checked[ref.device_id], current.get(ref.device_id, "unknown"), app_name,
                        rtt_ms=observation.response_ms, threshold_ms=rule.threshold_ms, flap_count=observation.flaps,
                        loss_pct=counts[1] / counts[0] * 100 if counts and counts[0] else None,
                        loss_pct_threshold=rule.loss_pct_threshold, service_label=entry.get("label"),
                        expected_status=device.expected_status or "online",
                    )))
        return found, evaluated

    _cooldown_ok = staticmethod(cooldown_ok)

    @staticmethod
    def _build_message(
        event_type: str,
        label: str,
        ip: str,
        status: str,
        app_name: str,
        rtt_ms: float | None = None,
        threshold_ms: int | None = None,
        flap_count: int | None = None,
        loss_pct: float | None = None,
        loss_pct_threshold: float | None = None,
        service_label: str | None = None,
        expected_status: str | None = None,
        hostname: str | None = None,
        lookup_error: str | None = None,
    ) -> str:
        if event_type == "rtt_above":
            rtt_text = f"{rtt_ms:.0f}" if rtt_ms is not None else "?"
            body = f"🐢 {label} ({ip}) RTT {rtt_text} ms is above the {threshold_ms} ms threshold"
            return f"{app_name} Alert\n\n{body}"
        if event_type == "ping_loss_above":
            loss_text = f"{loss_pct:.0f}" if loss_pct is not None else "?"
            threshold_text = f"{loss_pct_threshold:.0f}" if loss_pct_threshold is not None else "?"
            body = f"📶 {label} ({ip}) ping loss {loss_text}% is above the {threshold_text}% threshold"
            return f"{app_name} Alert\n\n{body}"
        if event_type == "service_down":
            service_text = service_label or "Service check"
            body = f"🔻 {service_text} on {label} ({ip}) is DOWN"
            return f"{app_name} Alert\n\n{body}"
        if event_type == "service_slow":
            service_text = service_label or "Service check"
            rtt_text = f"{rtt_ms:.0f}" if rtt_ms is not None else "?"
            body = f"🐢 {service_text} on {label} ({ip}) response time {rtt_text} ms is above the {threshold_ms} ms threshold"
            return f"{app_name} Alert\n\n{body}"
        if event_type == "device_flapping":
            count_text = str(flap_count) if flap_count is not None else "repeated"
            body = f"🔁 {label} ({ip}) is flapping — {count_text} status changes in the last hour"
            return f"{app_name} Alert\n\n{body}"
        if event_type == "device_lookup_failed":
            body = f"🔎 {label} is not being checked: {lookup_error or 'No address found'} for {hostname or ip}"
            return f"{app_name} Alert\n\n{body}"
        if event_type == "device_lookup_restored":
            body = f"✅ {label} is being checked again: {hostname or label} was found at {ip}"
            return f"{app_name} Alert\n\n{body}"
        expected_text = (expected_status or "online").upper()
        descriptions = {
            "device_offline": f"⚠️ {label} ({ip}) is now OFFLINE",
            "device_online": f"✅ {label} ({ip}) is back ONLINE",
            "device_warning": f"⚠️ {label} ({ip}) has a WARNING status",
            "any_status_change": f"ℹ️ {label} ({ip}) status changed to {status.upper()}",
            "device_unexpected_state": f"⚠️ {label} ({ip}) is {status.upper()}, expected {expected_text}",
            "device_expected_state_restored": f"✅ {label} ({ip}) returned to its expected {expected_text} state",
        }
        body = descriptions.get(event_type, f"{label} ({ip}) status: {status}")
        return f"{app_name} Alert\n\n{body}"

    @staticmethod
    def _get_app_name(db) -> str:  # type: ignore[no-untyped-def]
        try:
            from app.models.system_setting import SystemSetting
            row = db.scalar(select(SystemSetting).where(SystemSetting.key == "app_name"))
            return row.value if row else "NetMap"
        except Exception:
            return "NetMap"


alert_monitor = AlertMonitorService()
