"""One stuck check must not hold up the others (#74)."""

import threading
import time

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.main import app  # noqa: F401 - register all model relationships
from app.db.session import Base
from app.models.device import Device
from app.models.monitor import Monitor
from app.models.port_target import DevicePortTarget
from app.services.alerting import service as alerting
from app.services.monitoring import probe_runner
from app.services.monitoring.probe_runner import Probe, ProbeRunner
from app.services.monitoring.port_checker import CheckResult
from app.services.monitors import service as endpoints


@pytest.fixture
def release():
    event = threading.Event()
    yield event
    event.set()


@pytest.fixture
def factory(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    made = sessionmaker(bind=engine)
    for module in (alerting, endpoints):
        monkeypatch.setattr(module, "SessionLocal", made)
        monkeypatch.setattr(module, "load_notification_settings", lambda db: {})
        monkeypatch.setattr(module, "list_notification_profiles", lambda *a, **k: [])
    return made


def test_more_stuck_probes_than_workers_do_not_block_the_rest(release):
    runner = ProbeRunner("test")
    probes = {f"stuck{n}": Probe(release.wait, 0.2) for n in range(3)}
    probes |= {f"ok{n}": Probe(lambda n=n: n, 5) for n in range(5)}
    started = time.monotonic()
    outcomes = runner.run(probes, workers=2)
    assert time.monotonic() - started < 3
    assert [outcomes[f"ok{n}"].value for n in range(5)] == list(range(5))
    assert all(outcomes[f"stuck{n}"].timed_out for n in range(3))


def test_slow_probes_overlap_instead_of_queueing(monkeypatch, release):
    monkeypatch.setattr(probe_runner, "SLOW_AFTER_SECONDS", 0.1, raising=False)
    runner = ProbeRunner("test")
    probes = {n: Probe(release.wait, 1.0) for n in range(4)} | {"ok": Probe(lambda: "ok", 1.0)}
    started = time.monotonic()
    outcomes = runner.run(probes, workers=1)
    assert outcomes["ok"].value == "ok"
    assert time.monotonic() - started < 2.5


def test_a_probe_still_stuck_is_not_started_again_until_it_ends(release):
    runner, calls = ProbeRunner("test"), []

    def probe():
        calls.append(1)
        release.wait()
        return "done"

    assert runner.run({"a": Probe(probe, 0.1)}, workers=1)["a"].timed_out
    assert runner.run({"a": Probe(probe, 0.1)}, workers=1)["a"].timed_out
    assert len(calls) == 1
    release.set()
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline and runner.stuck_count:
        time.sleep(0.01)
    assert runner.run({"a": Probe(probe, 1)}, workers=1)["a"].value == "done"


def test_an_exception_is_returned_and_waiting_time_is_not_counted():
    runner = ProbeRunner("test")
    probes = {"bad": Probe(lambda: 1 / 0, 1)} | {n: Probe(lambda: time.sleep(0.15) or "ok", 0.4) for n in range(5)}
    outcomes = runner.run(probes, workers=1)
    assert isinstance(outcomes["bad"].error, ZeroDivisionError)
    assert all(outcomes[n].value == "ok" for n in range(5))


def test_a_stuck_port_check_leaves_other_devices_monitored(factory, monkeypatch, release):
    with factory() as db:
        db.add_all([Device(id=n, ip_address=f"10.0.0.{n}", status="online", lifecycle="active", monitoring_paused=False) for n in (1, 2)])
        db.add(DevicePortTarget(id=1, device_id=1, port=9001, label="Camera", check_type="http", enabled=True))
        db.add(DevicePortTarget(id=2, device_id=2, port=443, label="Web", enabled=True))
        db.commit()
    monkeypatch.setattr(alerting, "port_check_limit", lambda timeout: 0.2)
    monkeypatch.setattr(alerting, "check_port", lambda ip, port, *a, **k: release.wait() if port == 9001 else CheckResult(open=True))
    worker = alerting.AlertMonitorService()
    monkeypatch.setattr(worker, "_probe_device_status", lambda d: ("online", 1.0))
    monkeypatch.setattr(worker, "_prune_history", lambda: None)
    assert worker._check()
    with factory() as db:
        assert [db.get(Device, n).monitor_status for n in (1, 2)] == ["online", "online"]
    assert worker._known_ports == {(1, 1): False, (2, 2): True}


def test_a_stuck_device_probe_is_unknown_and_the_rest_carry_on(factory, monkeypatch, release):
    with factory() as db:
        db.add_all([Device(id=n, ip_address=f"10.0.0.{n}", status="online", lifecycle="active", monitoring_paused=False) for n in (1, 2)])
        db.commit()
    monkeypatch.setattr(alerting, "DEVICE_PROBE_LIMIT_SECONDS", 0.2)
    worker = alerting.AlertMonitorService()
    monkeypatch.setattr(worker, "_probe_device_status", lambda d: release.wait() if d.id == 1 else ("online", 1.0))
    monkeypatch.setattr(worker, "_prune_history", lambda: None)
    assert worker._check()
    with factory() as db:
        assert [db.get(Device, n).monitor_status for n in (1, 2)] == ["unknown", "online"]


def test_a_stuck_endpoint_fails_and_the_rest_carry_on(factory, monkeypatch, release):
    with factory() as db:
        db.add_all([Monitor(id=1, name="stuck", url="http://stuck/"), Monitor(id=2, name="ok", url="http://ok/"),
                    Monitor(id=3, name="inverted", url="http://stuck/inverted", upside_down=True)])
        db.commit()
    monkeypatch.setattr(endpoints, "endpoint_check_limit", lambda monitor: 0.2)
    monkeypatch.setattr(endpoints, "check_url", lambda url, *a, **k: release.wait() if "stuck" in url else CheckResult(open=True))
    endpoints.StandaloneMonitorService()._tick()
    with factory() as db:
        assert [db.get(Monitor, n).last_status for n in (1, 2, 3)] == ["offline", "online", "online"]
