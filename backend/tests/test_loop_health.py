"""SuperAdmins are told when the device or endpoint checks stop finishing (#74)."""

import logging
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.main import app  # noqa: F401 - register all model relationships
from app.db.session import Base
from app.models.device import Device
from app.models.status_page import StatusPage, StatusPageGroup, StatusPageItem
from app.models.system_setting import SystemSetting
from app.services import notifications
from app.services.alerting import service as alerting
from app.services.monitoring import loop_health
from app.services.monitoring.loop_health import LateItem, LoopHealth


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


@pytest.fixture
def watch(monkeypatch):
    """A watchdog on a fake clock; `late` holds the overdue items and `sent` the emails."""
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)
    env = SimpleNamespace(now=0.0, late={}, sent=[], result=True, session=session, watcher=loop_health.MonitoringWatchdog())
    monkeypatch.setattr(loop_health, "SessionLocal", session)
    monkeypatch.setattr(loop_health, "watchdog", env.watcher)
    monkeypatch.setattr(loop_health, "_loops", [])
    monkeypatch.setattr(loop_health, "_clock", lambda: env.now)
    monkeypatch.setattr(loop_health, "_late_items", lambda now: dict(env.late))

    def send(stopped, items):
        env.sent.append((stopped, [item.name for item in items]))
        return env.result

    def run(seconds):
        end = env.now + seconds
        while env.now < end:
            env.now += loop_health.WATCH_SECONDS
            env.watcher.check()
            if env.watcher._delivery:
                env.watcher._delivery.join(2)

    def setting(key, value):
        with session() as db:
            db.merge(SystemSetting(key=key, value=value))
            db.commit()

    monkeypatch.setattr(loop_health, "_email_operators", send)
    env.run, env.set = run, setting
    env.set(loop_health.EMAIL_SETTING_KEY, "true")
    return env


NAS = LateItem("NAS", "Home", None)
WEB = LateItem("Web", "Home", None)


def test_delay_emails_are_off_until_turned_on(watch):
    with watch.session() as db:
        db.delete(db.get(SystemSetting, loop_health.EMAIL_SETTING_KEY))
        db.commit()
    watch.late = {"nas": NAS}
    watch.run(3600)
    assert watch.sent == [] and "NAS" in loop_health.warnings()[0]
    watch.set(loop_health.EMAIL_SETTING_KEY, "true")
    watch.run(10)
    assert watch.sent == [([], ["NAS"])]


def test_a_restart_or_a_short_delay_warns_nobody(watch, caplog):
    watch.late = {"nas": NAS}
    watch.run(loop_health.GRACE_SECONDS - 5)
    assert loop_health.warnings() == [] and caplog.records == []
    for _ in range(30):
        watch.late = {}
        watch.run(60)
        watch.late = {"nas": NAS}
        watch.run(300)
    assert watch.sent == []


def test_a_long_delay_sends_one_email_only(watch):
    watch.late = {"nas": NAS}
    watch.run(595)
    assert watch.sent == []
    watch.run(86400)
    assert watch.sent == [([], ["NAS"])]


def test_repeat_delays_wait_six_hours_even_after_a_restart(watch):
    watch.late = {"nas": NAS}
    watch.run(700)
    watch.late = {}
    watch.run(60)
    watch.watcher.__init__()
    watch.late = {"nas": NAS}
    watch.run(3600)
    assert len(watch.sent) == 1
    watch.set(loop_health.EMAIL_SENT_KEY, (datetime.now(timezone.utc) - timedelta(hours=7)).isoformat())
    watch.run(10)
    assert len(watch.sent) == 2


def test_a_new_problem_is_still_emailed_while_an_old_one_lasts(watch):
    watch.late = {"nas": NAS}
    watch.run(700)
    watch.set(loop_health.EMAIL_SENT_KEY, "")
    watch.late = {"nas": NAS, "web": WEB}
    watch.run(700)
    assert [names for _, names in watch.sent] == [["NAS"], ["NAS", "Web"]]


def test_stopped_checks_are_emailed_once_for_everything(watch, monkeypatch):
    health = SimpleNamespace(what="Device checks", warning=lambda: "Device checks have not finished", log_if_stalled=lambda: None)
    monkeypatch.setattr(loop_health, "_loops", [health])
    watch.late = {"nas": NAS}
    watch.run(700)
    watch.set(loop_health.EMAIL_SENT_KEY, "")
    watch.late = {"nas": NAS, "web": WEB}
    watch.run(3600)
    assert watch.sent == [(["Device checks"], ["NAS"])]


def test_a_failed_email_is_tried_again_after_five_minutes(watch):
    watch.result = False
    watch.late = {"nas": NAS}
    watch.run(605)
    assert len(watch.sent) == 1
    watch.run(290)
    assert len(watch.sent) == 1
    watch.result = True
    watch.run(3600)
    assert len(watch.sent) == 2


def test_late_items_name_the_item_and_its_page(monkeypatch):
    engine = create_engine("sqlite://", poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)
    now = datetime.now(timezone.utc)
    with session() as db:
        page = StatusPage(slug="home", name="Home")
        db.add_all([page, Device(id=1, hostname="nas", ip_address="10.0.0.2", device_type="nas", last_monitored_at=now - timedelta(hours=1)),
                    Device(id=2, hostname="web", ip_address="10.0.0.3", device_type="server", last_monitored_at=now)])
        db.flush()
        group = StatusPageGroup(page_id=page.id, name="All")
        db.add(group)
        db.flush()
        db.add_all([StatusPageItem(page_id=page.id, group_id=group.id, kind="device", device_id=i, display_name=name)
                    for i, name in ((1, "Storage"), (2, "Website"))])
        db.commit()
    monkeypatch.setattr(loop_health, "SessionLocal", session)
    assert [(item.name, item.page) for item in loop_health._late_items(now).values()] == [("Storage", "Home")]


def _emails(monkeypatch, **kwargs):
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    sent = []
    monkeypatch.setattr(notifications, "_send_smtp", lambda body, s, *, subject, content: sent.append((s["smtp_to"], subject, body, content)) or "ok")
    with sessionmaker(bind=engine)() as db:
        for name, enabled in (("Mail", True), ("Old", False)):
            notifications.create_notification_profile(
                db, name=name, provider="smtp", enabled=enabled, config={"smtp_host": "mail.test", "smtp_to": f"{name}@test"})
        for _name, send in notifications.monitoring_delay_emails(db, **kwargs):
            assert send() == "ok"
    return sent


def test_the_email_says_what_is_affected_in_plain_english(monkeypatch):
    checked = datetime(2026, 12, 31, 1, 9, tzinfo=timezone.utc)
    items = [("Web\nserver", "Home", checked), *((f"Item {i}", "Home", None) for i in range(12))]
    [(to, subject, body, content)] = _emails(monkeypatch, stopped=[], items=items)
    assert to == "Mail@test" and subject == "NetMap — Checks have stopped for Web server and 12 others"
    assert "Web server: Last checked 31 Dec 2026, 01:09 UTC · Home" in body
    assert "does not mean anything is down" in body and "Admin → Notifications" in body
    assert len(content.detail_rows) == 11 and content.detail_rows[-1] == ("And more", "3 other items")


def test_the_email_says_when_all_checks_stopped(monkeypatch):
    [(_to, subject, _body, _content)] = _emails(monkeypatch, stopped=["Device checks", "Endpoint checks"], items=[])
    assert subject == "NetMap — Device checks and endpoint checks have stopped"
