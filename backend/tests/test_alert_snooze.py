from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.api.deps import get_current_user
from app.api.v1 import monitoring as monitoring_api
from app.api.v1 import monitors as monitors_api
from app.api.v1 import topology as topology_api
from app.db.session import get_db
from app.models.alert_rule import AlertRule
from app.models.alert_snooze import AlertSnooze
from app.models.audit_log import AuditLog
from app.models.monitor import Monitor
from app.models.port_target import DevicePortTarget
from app.models.user import UserRole
from app.services.alerting import snooze
from app.services.monitoring.port_checker import CheckResult
from app.services.monitors import service as monitors_service
from tests.test_status_maintenance import (  # noqa: F401
    STEP,
    _device,
    _monitor,
    _monitor_env,
    _rule,
    _user,
    _worker_env,
    db,
    factory,
    quiet,
)

HOUR = timedelta(hours=1)


def _now():
    return datetime.now(timezone.utc)


def _snooze(db, until, **target):  # noqa: F811
    snooze.set_snooze(db, until=until, username="rhys", **target)
    db.commit()


def _worker(factory, monkeypatch, status, **known):  # noqa: F811
    worker, sent = _worker_env(factory, monkeypatch)
    worker._known = {int(k[1:]): v for k, v in known.items()}
    worker._known_health = {k: "healthy" if v == "online" else "unhealthy" for k, v in worker._known.items()}
    worker._initialized = True
    state = SimpleNamespace(status=status)
    monkeypatch.setattr(worker, "_probe_device_status", lambda d: (state.status, 1.0 if state.status == "online" else None))
    return worker, sent, state


def test_snoozed_device_stays_quiet_and_others_still_alert(factory, db, monkeypatch):  # noqa: F811
    quiet_one, other = _device(db, at=_now() - STEP), _device(db, at=_now() - STEP)
    _rule(db, cooldown_minutes=0)
    _snooze(db, _now() + HOUR, device_id=quiet_one.id)
    worker, sent, _ = _worker(factory, monkeypatch, "offline", **{f"d{quiet_one.id}": "online", f"d{other.id}": "online"})
    assert worker._check()
    assert len(sent) == 1 and other.hostname in sent[0][1]


def test_timed_snooze_alerts_once_if_still_down_when_it_ends(factory, db, monkeypatch):  # noqa: F811
    device = _device(db, status="offline", at=_now() - STEP)
    _rule(db, cooldown_minutes=0)
    _snooze(db, _now() - timedelta(seconds=1), device_id=device.id)
    worker, sent, _ = _worker(factory, monkeypatch, "offline", **{f"d{device.id}": "offline"})
    assert worker._check() and worker._check()
    assert len(sent) == 1 and "OFFLINE" in sent[0][1]
    assert db.scalars(select(AlertSnooze)).all() == []


def test_timed_snooze_ends_silently_if_it_recovered(factory, db, monkeypatch):  # noqa: F811
    device = _device(db, at=_now() - STEP)
    _rule(db, cooldown_minutes=0)
    _snooze(db, _now() - timedelta(seconds=1), device_id=device.id)
    worker, sent, _ = _worker(factory, monkeypatch, "online", **{f"d{device.id}": "online"})
    assert worker._check()
    assert sent == [] and db.scalars(select(AlertSnooze)).all() == []


def test_still_down_alert_waits_for_a_rule_in_cooldown(factory, db, monkeypatch):  # noqa: F811
    device = _device(db, status="offline", at=_now() - STEP)
    rule = _rule(db, cooldown_minutes=30, last_triggered_at=_now() - timedelta(minutes=5))
    _snooze(db, _now() - timedelta(seconds=1), device_id=device.id)
    worker, sent, _ = _worker(factory, monkeypatch, "offline", **{f"d{device.id}": "offline"})
    assert worker._check()
    assert sent == []
    db.execute(AlertRule.__table__.update().where(AlertRule.id == rule.id).values(last_triggered_at=_now() - HOUR))
    db.commit()
    assert worker._check() and worker._check()
    assert len(sent) == 1


def test_two_snoozes_ending_together_both_alert(factory, db, monkeypatch):  # noqa: F811
    first, second = _device(db, status="offline", at=_now() - STEP), _device(db, status="offline", at=_now() - STEP)
    _rule(db, cooldown_minutes=30)
    for device in (first, second):
        _snooze(db, _now() - timedelta(seconds=1), device_id=device.id)
    worker, sent, _ = _worker(factory, monkeypatch, "offline", **{f"d{first.id}": "offline", f"d{second.id}": "offline"})
    assert worker._check()
    assert len(sent) == 2


def test_until_it_recovers_stays_quiet_then_sends_the_recovery(factory, db, monkeypatch):  # noqa: F811
    device = _device(db, status="offline", at=_now() - STEP)
    _rule(db, cooldown_minutes=0)
    _rule(db, "device_online", name="back", cooldown_minutes=0)
    _snooze(db, None, device_id=device.id)
    worker, sent, state = _worker(factory, monkeypatch, "offline", **{f"d{device.id}": "offline"})
    assert worker._check()
    assert sent == [] and len(db.scalars(select(AlertSnooze)).all()) == 1
    state.status = "online"
    assert worker._check()
    assert len(sent) == 1 and "ONLINE" in sent[0][1].upper()
    db.expire_all()
    assert db.scalars(select(AlertSnooze)).all() == []
    state.status = "offline"
    assert worker._check()
    assert len(sent) == 2


def test_snooze_covers_service_checks_until_they_open(factory, db, monkeypatch):  # noqa: F811
    from app.services.alerting import service as alerting_service

    device = _device(db, at=_now() - STEP)
    target = DevicePortTarget(label="Web", port=443, check_type="tcp", enabled=True, device_id=device.id)
    db.add(target)
    db.commit()
    _rule(db, "service_down", cooldown_minutes=0)
    _snooze(db, None, device_id=device.id)
    worker, sent, _ = _worker(factory, monkeypatch, "online", **{f"d{device.id}": "online"})
    worker._known_ports = {(device.id, target.id): True}
    port = SimpleNamespace(open=False)
    monkeypatch.setattr(worker, "_probe_device", lambda d: alerting_service.ProbeResult("online", 1.0, d.ip_address))
    monkeypatch.setattr(alerting_service, "check_port", lambda *a, **k: CheckResult(open=port.open, response_time_ms=1.0, status_code=None, error=None))
    assert worker._check()
    assert sent == [] and len(db.scalars(select(AlertSnooze)).all()) == 1
    port.open = True
    assert worker._check()
    db.expire_all()
    assert db.scalars(select(AlertSnooze)).all() == []
    port.open = False
    assert worker._check()
    assert len(sent) == 1 and "Web" in sent[0][1]


def test_a_new_snooze_set_during_a_check_is_kept(factory, db, monkeypatch):  # noqa: F811
    device = _device(db, status="offline", at=_now() - STEP)
    _snooze(db, _now() - timedelta(seconds=1), device_id=device.id)
    seen = snooze.load(db, "device")
    _snooze(db, _now() + HOUR, device_id=device.id)
    snooze.settle(db, "device", seen)
    db.commit()
    assert snooze.active(db, "device", [device.id])[device.id].by == "rhys"


def test_endpoint_snooze_mutes_then_alerts_if_still_down(factory, db, monkeypatch):  # noqa: F811
    site = _monitor(db, last_status="online")
    _rule(db, "monitor_down", cooldown_minutes=0)
    _snooze(db, _now() + HOUR, monitor_id=site.id)
    service, sent = _monitor_env(factory, monkeypatch)

    def tick():
        db.execute(Monitor.__table__.update().values(last_checked_at=_now() - timedelta(minutes=5)))
        db.commit()
        service._tick()

    tick()
    assert sent == []
    snooze.end_snooze(db, monitor_id=site.id)
    db.commit()
    tick()
    tick()
    assert len(sent) == 1 and "DOWN" in sent[0][1]
    db.expire_all()
    assert db.scalars(select(AlertSnooze)).all() == []

    _snooze(db, None, monitor_id=site.id)
    tick()
    assert len(sent) == 1 and len(db.scalars(select(AlertSnooze)).all()) == 1
    monkeypatch.setattr(monitors_service, "check_url", lambda *a, **k: CheckResult(open=True, response_time_ms=5.0, status_code=200, error=None))
    tick()
    db.expire_all()
    assert db.scalars(select(AlertSnooze)).all() == []


@pytest.fixture
def client(factory, db):  # noqa: F811
    app = FastAPI()
    for module in (monitoring_api, monitors_api, topology_api):
        app.include_router(module.router, prefix="/api/v1")
    users = {role: _user(db, role.value, role) for role in (UserRole.NETWORK_ADMIN, UserRole.VIEWER)}
    db.commit()

    def session():
        with factory() as s:
            yield s

    app.dependency_overrides[get_db] = session
    http = TestClient(app)

    def as_role(role):
        app.dependency_overrides[get_current_user] = lambda: users[role]
        return http

    monitoring_api._device_summaries_cache = None
    yield as_role
    monitoring_api._device_summaries_cache = None


def test_api_sets_changes_and_ends_a_snooze(client, db):  # noqa: F811
    device, site = _device(db), _monitor(db, last_status="offline")
    http = client(UserRole.NETWORK_ADMIN)
    until = (_now() + HOUR).isoformat()
    for url, listing, pick in (
        (f"/api/v1/monitoring/devices/{device.id}/snooze", "/api/v1/monitoring/devices", "device_id"),
        (f"/api/v1/monitors/{site.id}/snooze", "/api/v1/monitors", "id"),
    ):
        assert http.get(listing).json()[0]["alert_snooze"] is None
        done = http.put(url, json={"until": until})
        assert done.status_code == 200, done.text
        assert done.json()["by"] == UserRole.NETWORK_ADMIN.value and done.json()["until"].endswith(("Z", "+00:00"))
        assert http.get(listing).json()[0]["alert_snooze"] == done.json(), pick
        assert http.put(url, json={"until": None}).json()["until"] is None
        assert http.get(listing).json()[0]["alert_snooze"]["until"] is None
        assert http.delete(url).status_code == 204
        assert http.get(listing).json()[0]["alert_snooze"] is None
        assert http.delete(url).status_code == 204
    url = f"/api/v1/monitoring/devices/{device.id}/snooze"
    assert http.get(url).json() is None
    assert http.put(url, json={"until": until}).json() == http.get(url).json()
    assert http.delete(url).status_code == 204
    actions = [row.action for row in db.scalars(select(AuditLog).order_by(AuditLog.id))]
    assert actions == ["alerts.snoozed", "alerts.snoozed", "alerts.snooze_ended"] * 2 + ["alerts.snoozed", "alerts.snooze_ended"]


def test_api_refuses_bad_times_missing_things_and_viewers(client, db):  # noqa: F811
    device, site = _device(db), _monitor(db)
    http = client(UserRole.NETWORK_ADMIN)
    url = f"/api/v1/monitoring/devices/{device.id}/snooze"
    for until in ((_now() - HOUR).isoformat(), (_now() + timedelta(days=31)).isoformat(), "2027-01-01T08:00:00"):
        assert http.put(url, json={"until": until}).status_code == 422, until
    assert http.put(url, json={}).status_code == 422
    assert http.put("/api/v1/monitoring/devices/999/snooze", json={"until": None}).status_code == 404
    assert http.put("/api/v1/monitors/999/snooze", json={"until": None}).status_code == 404
    viewer = client(UserRole.VIEWER)
    for target in (url, f"/api/v1/monitors/{site.id}/snooze"):
        assert viewer.put(target, json={"until": None}).status_code == 403
        assert viewer.delete(target).status_code == 403
    assert db.scalars(select(AlertSnooze)).all() == []


def test_deleting_a_device_or_endpoint_removes_its_snooze(client, db):  # noqa: F811
    device, site = _device(db), _monitor(db)
    _snooze(db, None, device_id=device.id)
    _snooze(db, None, monitor_id=site.id)
    http = client(UserRole.NETWORK_ADMIN)
    assert http.delete(f"/api/v1/topology/devices/{device.id}").status_code == 204
    assert http.delete(f"/api/v1/monitors/{site.id}").status_code == 204
    assert db.scalars(select(AlertSnooze)).all() == []
