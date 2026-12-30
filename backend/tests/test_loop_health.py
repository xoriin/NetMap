"""SuperAdmins are told when the device or endpoint checks stop finishing (#74)."""

import logging
from types import SimpleNamespace

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.main import app  # noqa: F401 - register all model relationships
from app.db.session import Base
from app.services.alerting import service as alerting
from app.services.monitoring import loop_health
from app.services.monitoring.loop_health import LoopHealth


def test_loop_health_warns_once_overdue_and_clears(monkeypatch, caplog):
    now = [1000.0]
    monkeypatch.setattr(loop_health, "_clock", lambda: now[0])
    active = [True]
    health = LoopHealth("Device checks", active=lambda: active[0])
    assert health.warning() is None
    health.finished(next_within=60)
    now[0] += 60 + loop_health.GRACE_SECONDS - 1
    assert health.warning() is None
    now[0] += 2
    assert "Device checks" in health.warning() and "3 minutes" in health.warning()
    active[0] = False
    assert health.warning() is None
    active[0] = True
    with caplog.at_level(logging.INFO):
        health.log_if_stalled()
        health.log_if_stalled()
        health.finished(next_within=60)
    assert [r.levelname for r in caplog.records] == ["ERROR", "INFO"]
    assert health.warning() is None


def test_device_loop_reports_only_rounds_that_finish(monkeypatch):
    worker = alerting.AlertMonitorService()
    monkeypatch.setattr(worker, "_get_interval", lambda: 30)
    monkeypatch.setattr(worker, "_live_ping_enabled", lambda: True)
    finished, waits = [], iter([False, False, False, True])
    worker._stop = SimpleNamespace(wait=lambda seconds: next(waits))
    worker.health = SimpleNamespace(finished=lambda next_within: finished.append(next_within), log_if_stalled=lambda: None)
    rounds = iter([True, False, RuntimeError("broken")])

    def check():
        outcome = next(rounds)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    monkeypatch.setattr(worker, "_check", check)
    worker._run()
    assert finished == [60, 60]  # starting up, then the one round that finished


def test_super_admin_status_includes_monitoring_warnings(monkeypatch):
    from app.api.v1 import admin

    monkeypatch.setattr(loop_health, "warnings", lambda: ["Device checks have stopped."])
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with sessionmaker(bind=engine)() as db:
        assert admin.get_runtime_security(None, db).monitoring == ["Device checks have stopped."]


def test_independent_watchdog_delivers_once_and_rearms_after_recovery(monkeypatch, caplog):
    watcher = loop_health.MonitoringWatchdog()
    message = ["Monitoring updates are about to expire"]
    delivered = []
    monkeypatch.setattr(loop_health, "watchdog", watcher)
    monkeypatch.setattr(loop_health, "_loops", [])
    monkeypatch.setattr(loop_health, "_page_warning", lambda now: message[0])

    def send(text):
        delivered.append(text)
        return True

    monkeypatch.setattr(loop_health, "_email_operators", send)
    watcher.check()
    watcher._delivery.join(2)
    watcher.check()
    assert delivered == message
    assert loop_health.warnings() == message
    assert len([r for r in caplog.records if r.levelno == logging.ERROR]) == 1

    message[0] = None
    watcher.check()
    assert loop_health.warnings() == []
    message[0] = "Monitoring updates are delayed again"
    watcher.check()
    watcher._delivery.join(2)
    assert delivered[-1] == message[0]
    assert len(delivered) == 2
