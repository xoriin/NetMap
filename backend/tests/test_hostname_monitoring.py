"""Monitoring a device by hostname instead of its saved IP address (GitHub #32)."""

import socket
import time
from datetime import datetime
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.main import app  # noqa: F401 - register all model relationships
from app.api.v1 import topology
from app.db.session import Base, _live_columns, _migrate_device_monitor_target
from app.models.alert_event import AlertEvent
from app.models.alert_rule import AlertRule
from app.models.device import Device
from app.models.monitor_history import DeviceMonitorHistory
from app.models.port_target import DevicePortTarget
from app.models.user import User, UserRole
from app.schemas.topology import DeviceCreate, DeviceLiveStatusRequest, DeviceUpdate, HostnameLookupRequest
from app.services.alerting import service
from app.services.monitoring import resolver
from app.services.status_pages.sources import _device_usable

HOST = "nas.home.lan"


def _infos(*addresses):
    return [(socket.AF_INET6 if ":" in a else socket.AF_INET, socket.SOCK_STREAM, 6, "", (a, 0)) for a in addresses]


@pytest.fixture(autouse=True)
def _empty_cache():
    resolver.clear_cache()
    yield
    resolver.clear_cache()


@pytest.fixture
def dns(monkeypatch):
    """A fake resolver: set `answer` to addresses or an exception; `calls` counts real lookups."""
    state = SimpleNamespace(answer=["192.168.1.57"], calls=[])

    def fake(host, *_args, **_kwargs):
        state.calls.append(host)
        if isinstance(state.answer, Exception):
            raise state.answer
        return _infos(*state.answer)

    monkeypatch.setattr(resolver.socket, "getaddrinfo", fake)
    return state


@pytest.fixture
def factory():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine)


# --- lookup ---------------------------------------------------------------


def test_lookup_prefers_ipv4_removes_duplicates_and_keeps_three(dns):
    dns.answer = ["fd00::5", "10.0.0.1", "10.0.0.1", "10.0.0.2", "10.0.0.3"]
    assert resolver.resolve_hostname(HOST).addresses == ("10.0.0.1", "10.0.0.2", "10.0.0.3")
    dns.answer = ["fd00::5", "10.0.0.1"]
    assert resolver.resolve_hostname(HOST, fresh=True).addresses == ("10.0.0.1", "fd00::5")


def test_lookup_is_cached_until_it_expires_or_a_fresh_one_is_asked_for(dns, monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(resolver.time, "monotonic", lambda: clock[0])
    resolver.resolve_hostname(HOST)
    resolver.resolve_hostname(HOST.upper())
    assert len(dns.calls) == 1
    resolver.resolve_hostname(HOST, fresh=True)
    assert len(dns.calls) == 2
    clock[0] += resolver.CACHE_SECONDS + 1
    resolver.resolve_hostname(HOST)
    assert len(dns.calls) == 3


@pytest.mark.parametrize("answer,error", [
    (socket.gaierror(socket.EAI_NONAME, "x"), resolver.NOT_FOUND),
    (socket.gaierror(socket.EAI_AGAIN, "x"), resolver.UNAVAILABLE),
    (["169.254.169.254"], resolver.BLOCKED),
    (["127.0.0.1", "::1"], resolver.BLOCKED),
    (["224.0.0.1"], resolver.BLOCKED),
    (["0.0.0.0"], resolver.BLOCKED),
])
def test_lookup_failures_give_a_reason_and_no_address(dns, answer, error):
    dns.answer = answer
    lookup = resolver.resolve_hostname(HOST)
    assert (lookup.addresses, lookup.error) == ((), error)


def test_lookup_keeps_the_usable_addresses_when_one_is_blocked(dns):
    dns.answer = ["127.0.0.1", "10.0.0.9"]
    assert resolver.resolve_hostname(HOST).addresses == ("10.0.0.9",)


def test_a_hung_lookup_gives_up(monkeypatch):
    monkeypatch.setattr(resolver, "LOOKUP_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(resolver.socket, "getaddrinfo", lambda *a, **k: time.sleep(0.4))
    started = time.perf_counter()
    assert resolver.resolve_hostname(HOST).error == resolver.UNAVAILABLE
    assert time.perf_counter() - started < 0.3


# --- database and API -----------------------------------------------------


@pytest.mark.sqlite_only
def test_0096_adds_columns_keeps_devices_on_ip_and_is_idempotent():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    with engine.begin() as conn:
        _migrate_device_monitor_target(conn, None)  # no table yet
        conn.execute(text("CREATE TABLE devices (id INTEGER PRIMARY KEY, ip_address VARCHAR(64) NOT NULL)"))
        conn.execute(text("INSERT INTO devices (ip_address) VALUES ('10.0.0.1')"))
        _migrate_device_monitor_target(conn, None)
        _migrate_device_monitor_target(conn, None)
        row = conn.execute(text(
            "SELECT ip_address, monitor_target, monitor_hostname, monitor_resolved_ip, monitor_resolved_at, "
            "monitor_resolution_error FROM devices"
        )).one()
        assert "monitor_target" in _live_columns(conn, "devices")
    assert tuple(row) == ("10.0.0.1", "ip", None, None, None, None)


def test_hostname_mode_needs_a_valid_hostname():
    assert DeviceCreate(ip_address="10.0.0.1").monitor_target == "ip"
    assert DeviceCreate(monitor_target="hostname", monitor_hostname=f" {HOST} ").monitor_hostname == HOST
    for bad in [None, "", "bad host!", "-x", "a" * 300]:
        with pytest.raises(ValidationError):
            DeviceCreate(monitor_target="hostname", monitor_hostname=bad)
    with pytest.raises(ValidationError):
        DeviceUpdate(monitor_target="dns")


def _actor(db):
    actor = User(username="admin", password_hash="x", role=UserRole.SUPER_ADMIN.value)
    db.add(actor)
    db.commit()
    return actor


def test_switching_modes_saves_and_clears_the_old_lookup(factory):
    with factory() as db:
        actor = _actor(db)
        created = topology.create_device(
            DeviceCreate(ip_address="192.168.1.40", monitor_target="hostname", monitor_hostname=HOST), actor, db)
        assert (created.monitor_target, created.monitor_hostname) == ("hostname", HOST)
        device = db.get(Device, created.id)
        device.monitor_resolved_ip = "192.168.1.57"
        device.monitor_resolved_at = datetime(2026, 1, 1)
        db.commit()

        same = topology.update_device(created.id, DeviceUpdate(notes="x", monitor_hostname=HOST), actor, db)
        assert same.monitor_resolved_ip == "192.168.1.57"
        assert same.monitor_resolved_at.tzinfo is not None

        moved = topology.update_device(created.id, DeviceUpdate(monitor_hostname="other.home.lan"), actor, db)
        assert (moved.monitor_resolved_ip, moved.monitor_resolved_at) == (None, None)

        with pytest.raises(HTTPException) as exc:
            topology.update_device(created.id, DeviceUpdate(monitor_hostname=None), actor, db)
        assert exc.value.status_code == 422

        back = topology.update_device(created.id, DeviceUpdate(monitor_target="ip"), actor, db)
        assert (back.monitor_target, back.ip_address) == ("ip", "192.168.1.40")


def test_test_lookup_is_always_fresh_and_reports_failures(factory, dns):
    with factory() as db:
        actor = _actor(db)
        payload = HostnameLookupRequest(hostname=HOST)
        assert topology.lookup_hostname(payload, actor).addresses == ["192.168.1.57"]
        dns.answer = socket.gaierror(socket.EAI_NONAME, "x")
        result = topology.lookup_hostname(payload, actor)
        assert (result.addresses, result.error) == ([], resolver.NOT_FOUND)


def test_live_status_follows_the_hostname(factory, dns, monkeypatch):
    pinged = []
    monkeypatch.setattr(topology, "ping_host", lambda p, **k: pinged.append(p.host) or SimpleNamespace(
        received=1, average_ms=1.0, raw_output=""))
    with factory() as db:
        db.add(Device(id=1, ip_address="192.168.1.40", monitor_target="hostname", monitor_hostname=HOST))
        db.commit()
        ask = DeviceLiveStatusRequest(device_ids=[1])
        assert topology.list_live_device_status(ask, object(), db).statuses[0].status == "online"
        assert pinged == ["192.168.1.57"]
        resolver.clear_cache()
        dns.answer = socket.gaierror(socket.EAI_NONAME, "x")
        failed = topology.list_live_device_status(ask, object(), db).statuses[0]
        assert (failed.status, failed.error, len(pinged)) == ("unknown", resolver.NOT_FOUND, 1)


def test_status_pages_accept_a_hostname_device_with_no_saved_ip():
    base = dict(status="online", monitoring_paused=False, lifecycle="active", ip_address="")
    assert _device_usable(Device(**base, monitor_target="hostname", monitor_hostname=HOST))
    assert not _device_usable(Device(**base, monitor_target="ip"))


# --- monitoring cycle -----------------------------------------------------


@pytest.fixture
def cycle(factory, monkeypatch):
    """A monitor with one hostname device; `up` holds the addresses that answer ping."""
    with factory() as db:
        db.add(Device(id=1, display_name="NAS", ip_address="192.168.1.40", status="online", lifecycle="active",
                      monitoring_paused=False, monitor_target="hostname", monitor_hostname=HOST))
        db.add(DevicePortTarget(id=1, port=443, label="Web", enabled=True))
        db.commit()
    out = SimpleNamespace(up={"192.168.1.57"}, pings=[], ports=[], sent=[], factory=factory)
    monkeypatch.setattr(service, "SessionLocal", factory)
    monkeypatch.setattr(service, "load_notification_settings", lambda db: {})
    monkeypatch.setattr(service, "list_notification_profiles", lambda *a, **kw: [])
    monkeypatch.setattr(service, "send_notification_target", lambda channel, message, *a: out.sent.append(message) or "ok")

    def ping(payload, **_kwargs):
        out.pings.append(payload.host)
        return SimpleNamespace(received=int(payload.host in out.up), average_ms=1.0, transmitted=3, raw_output="")

    def refuse(*_args, **_kwargs):
        raise OSError("closed")

    monkeypatch.setattr(service, "ping_host", ping)
    monkeypatch.setattr(service.socket, "create_connection", refuse)
    monkeypatch.setattr(service, "check_port", lambda ip, port, *a, **kw: out.ports.append(ip) or SimpleNamespace(
        open=True, response_time_ms=1, status_code=None, error=None))
    out.worker = service.AlertMonitorService()
    monkeypatch.setattr(out.worker, "_prune_history", lambda: None)

    def run():
        resolver.clear_cache()
        out.pings.clear()
        out.ports.clear()
        assert out.worker._check()
        with factory() as db:
            return db.get(Device, 1)

    out.run = run
    return out


def _rules(cycle, *events):
    with cycle.factory() as db:
        db.add_all([AlertRule(name=e, event_type=e, channels='["ntfy"]', cooldown_minutes=0, enabled=True) for e in events])
        db.commit()


def _events(cycle):
    with cycle.factory() as db:
        return [e.event_type for e in db.scalars(select(AlertEvent).order_by(AlertEvent.id)).all()]


def test_checks_follow_the_address_and_leave_the_saved_ip_alone(cycle, dns):
    device = cycle.run()
    assert (cycle.pings, cycle.ports) == (["192.168.1.57"], ["192.168.1.57"])
    assert (device.monitor_status, device.ip_address, device.monitor_resolved_ip) == ("online", "192.168.1.40", "192.168.1.57")
    assert device.monitor_resolved_at is not None

    dns.answer, cycle.up = ["192.168.1.99"], {"192.168.1.99"}
    device = cycle.run()
    assert (device.monitor_status, device.ip_address, device.monitor_resolved_ip) == ("online", "192.168.1.40", "192.168.1.99")


def test_the_next_address_is_tried_when_the_first_is_silent(cycle, dns):
    dns.answer = ["10.0.0.1", "192.168.1.57"]
    device = cycle.run()
    assert cycle.pings == ["10.0.0.1", "192.168.1.57"]
    assert (device.monitor_status, device.monitor_resolved_ip, cycle.ports) == ("online", "192.168.1.57", ["192.168.1.57"])


def test_an_ip_device_never_does_a_lookup(cycle, dns):
    with cycle.factory() as db:
        db.get(Device, 1).monitor_target = "ip"
        db.commit()
    device = cycle.run()
    assert (cycle.pings, cycle.ports, dns.calls) == (["192.168.1.40"], ["192.168.1.40"], [])
    assert (device.monitor_status, device.monitor_resolved_ip) == ("offline", None)


def test_a_failed_lookup_is_unknown_and_keeps_the_last_address(cycle, dns):
    cycle.run()
    dns.answer = socket.gaierror(socket.EAI_NONAME, "x")
    device = cycle.run()
    assert (cycle.pings, cycle.ports) == ([], [])
    assert (device.monitor_status, device.monitor_resolution_error) == ("unknown", resolver.NOT_FOUND)
    assert device.monitor_resolved_ip == "192.168.1.57"
    with cycle.factory() as db:
        last = db.scalars(select(DeviceMonitorHistory).order_by(DeviceMonitorHistory.id.desc())).first()
        assert (last.status, last.is_healthy) == ("unknown", None)
    dns.answer = ["192.168.1.57"]
    device = cycle.run()
    assert (device.monitor_status, device.monitor_resolution_error) == ("online", None)


def test_lookup_alerts_fire_once_each_way_without_up_or_down_alerts(cycle, dns):
    _rules(cycle, "device_lookup_failed", "device_lookup_restored", "device_offline", "device_online",
           "device_unexpected_state", "device_expected_state_restored")
    cycle.run()
    dns.answer = socket.gaierror(socket.EAI_NONAME, "x")
    cycle.run()
    cycle.run()
    assert _events(cycle) == ["device_lookup_failed"]
    assert HOST in cycle.sent[0] and "192.168.1.40" not in cycle.sent[0]
    dns.answer = ["192.168.1.57"]
    cycle.run()
    cycle.run()
    assert _events(cycle) == ["device_lookup_failed", "device_lookup_restored"]


def test_a_device_that_went_down_during_a_failed_lookup_still_alerts(cycle, dns):
    _rules(cycle, "device_offline")
    cycle.run()
    dns.answer = socket.gaierror(socket.EAI_NONAME, "x")
    cycle.run()
    dns.answer, cycle.up = ["192.168.1.57"], set()
    cycle.run()
    assert _events(cycle) == ["device_offline"]
    assert "192.168.1.57" in cycle.sent[0]


def test_any_status_change_rules_hear_about_lookups(cycle, dns):
    _rules(cycle, "any_status_change")
    cycle.run()
    dns.answer = socket.gaierror(socket.EAI_NONAME, "x")
    cycle.run()
    cycle.run()
    dns.answer = ["192.168.1.57"]
    cycle.run()
    assert _events(cycle) == ["any_status_change", "any_status_change"]


def test_maintenance_mutes_a_lookup_alert_until_the_window_ends(cycle, dns, monkeypatch):
    from app.services.status_pages import maintenance
    from app.services.status_pages.sources import SourceRef

    key = SourceRef("device", device_id=1).key
    _rules(cycle, "device_lookup_failed")
    cycle.run()
    dns.answer = socket.gaierror(socket.EAI_NONAME, "x")
    monkeypatch.setattr(maintenance, "globally_suppressed", lambda *a: {key})
    cycle.run()
    assert _events(cycle) == []
    monkeypatch.setattr(maintenance, "globally_suppressed", lambda *a: set())
    monkeypatch.setattr(maintenance, "take_exit_reevaluations", lambda *a: {key})
    cycle.run()
    assert _events(cycle) == ["device_lookup_failed"]


def test_no_database_connection_is_held_during_a_lookup(cycle, monkeypatch):
    open_sessions = []
    original = cycle.factory

    class Tracked:
        def __enter__(self):
            self.db = original()
            open_sessions.append(self)
            return self.db

        def __exit__(self, *_exc):
            open_sessions.remove(self)
            self.db.close()

    monkeypatch.setattr(service, "SessionLocal", Tracked)
    seen = []
    monkeypatch.setattr(resolver.socket, "getaddrinfo", lambda *a, **k: seen.append(len(open_sessions)) or _infos("192.168.1.57"))
    cycle.run()
    assert seen == [0]
