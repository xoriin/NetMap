"""Manual discovery scans are queued and run on a background worker; the dialog polls them."""
from __future__ import annotations

from datetime import datetime, timezone

import pytest
from sqlalchemy import create_engine, text

from app.api.v1 import discovery as discovery_api
from app.db import session as db_session
from app.models.discovery import DiscoveryScan
from app.models.user import UserRole
from app.schemas.discovery import DiscoveryHost
from app.services.discovery import manual, scheduled
from tests.app_helpers import add_user, memory_factory, real_app_client


@pytest.fixture
def factory(monkeypatch):
    factory = memory_factory()
    monkeypatch.setattr(manual, "SessionLocal", factory)
    discovery_api.last_scan_by_user.clear()
    yield factory
    discovery_api.last_scan_by_user.clear()


@pytest.fixture
def submitted(monkeypatch):
    jobs: list = []
    monkeypatch.setattr(manual, "submit", jobs.append)
    return jobs


def _admin(factory):
    with factory() as db:
        return add_user(db, "scanner", UserRole.SUPER_ADMIN)


def test_start_scan_queues_and_returns_immediately(factory, submitted) -> None:
    user = _admin(factory)
    with real_app_client(factory, user) as client:
        response = client.post("/api/v1/discovery/scans", json={"target": "192.168.1.0/28", "scan_type": "ping"})
    assert response.status_code == 202
    body = response.json()
    assert body["status"] == "queued"
    assert body["results"] == []
    assert body["started_at"] is None
    assert body["progress"] == {"done": 0, "total": 16}
    assert [job.scan_id for job in submitted] == [body["id"]]


def test_start_scan_while_one_is_active_returns_409_with_scan_id(factory, submitted) -> None:
    user = _admin(factory)
    with real_app_client(factory, user) as client:
        first = client.post("/api/v1/discovery/scans", json={"target": "192.168.1.0/28"}).json()
        discovery_api.last_scan_by_user.clear()
        second = client.post("/api/v1/discovery/scans", json={"target": "192.168.2.0/28"})
    assert second.status_code == 409
    assert second.json()["scan_id"] == first["id"]
    assert "already running" in second.json()["detail"]
    assert len(submitted) == 1


def test_scheduled_scan_does_not_block_a_manual_one(factory, submitted) -> None:
    user = _admin(factory)
    with factory() as db:
        db.add(DiscoveryScan(actor_user_id=user.id, schedule_id=None, target="10.0.0.0/24", scan_type="ping", status="completed", host_count=256))
        db.commit()
    with real_app_client(factory, user) as client:
        response = client.post("/api/v1/discovery/scans", json={"target": "192.168.1.0/28"})
    assert response.status_code == 202


def test_invalid_target_is_refused_before_queueing(factory, submitted) -> None:
    user = _admin(factory)
    with real_app_client(factory, user) as client:
        response = client.post("/api/v1/discovery/scans", json={"target": "8.8.8.8"})
    assert response.status_code == 400
    assert submitted == []
    with factory() as db:
        assert db.query(DiscoveryScan).count() == 0


def test_get_scan_reports_progress_and_404(factory, submitted) -> None:
    user = _admin(factory)
    with real_app_client(factory, user) as client:
        scan_id = client.post("/api/v1/discovery/scans", json={"target": "192.168.1.0/28"}).json()["id"]
        with factory() as db:
            scan = db.get(DiscoveryScan, scan_id)
            scan.status = "running"
            scan.started_at = datetime.now(timezone.utc)
            scan.progress_done = 5
            db.commit()
        running = client.get(f"/api/v1/discovery/scans/{scan_id}")
        missing = client.get("/api/v1/discovery/scans/999")
    assert running.status_code == 200
    assert running.json()["status"] == "running"
    assert running.json()["started_at"].endswith("Z")
    assert running.json()["progress"] == {"done": 5, "total": 16}
    assert missing.status_code == 404


def test_worker_runs_the_queued_scan_and_records_progress(factory, submitted, monkeypatch) -> None:
    user = _admin(factory)

    def fake_nmap(target, scan_type, on_progress=None, **_options):
        on_progress(8)
        on_progress(16)
        return [DiscoveryHost(ip_address="192.168.1.5", hostname="printer.lan")]

    monkeypatch.setattr(scheduled, "run_nmap_scan", fake_nmap)
    monkeypatch.setattr(manual, "PROGRESS_WRITE_INTERVAL_SECONDS", 0)
    with real_app_client(factory, user) as client:
        scan_id = client.post("/api/v1/discovery/scans", json={"target": "192.168.1.0/28"}).json()["id"]
        manual.run_manual_scan(submitted[0])
        finished = client.get(f"/api/v1/discovery/scans/{scan_id}").json()
    assert finished["status"] == "completed"
    assert finished["started_at"] is not None
    assert finished["completed_at"] is not None
    assert finished["progress"] == {"done": 16, "total": 16}
    assert [host["hostname"] for host in finished["results"]] == ["printer.lan"]


def test_worker_marks_the_scan_failed_on_an_unexpected_error(factory, submitted, monkeypatch) -> None:
    user = _admin(factory)
    monkeypatch.setattr(manual, "run_discovery_scan", lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("boom")))
    with real_app_client(factory, user) as client:
        scan_id = client.post("/api/v1/discovery/scans", json={"target": "192.168.1.0/28"}).json()["id"]
        manual.run_manual_scan(submitted[0])
        finished = client.get(f"/api/v1/discovery/scans/{scan_id}").json()
    assert finished["status"] == "failed"
    assert finished["error"] == "boom"


def test_startup_cleanup_fails_queued_and_running_scans(factory, monkeypatch) -> None:
    from app import main

    user = _admin(factory)
    with factory() as db:
        for state in ("queued", "running", "completed"):
            db.add(DiscoveryScan(actor_user_id=user.id, target="10.0.0.0/24", scan_type="ping", status=state, host_count=256))
        db.commit()
    monkeypatch.setattr(main, "SessionLocal", factory)
    main._cleanup_stuck_scans()
    with factory() as db:
        assert sorted(scan.status for scan in db.query(DiscoveryScan).all()) == ["completed", "failed", "failed"]


@pytest.mark.sqlite_only
def test_migration_0090_adds_progress_columns() -> None:
    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE discovery_scans (id INTEGER PRIMARY KEY, status VARCHAR(40))"))
        db_session._migrate_discovery_scan_progress(conn, None)
        db_session._migrate_discovery_scan_progress(conn, None)
        columns = db_session._live_columns(conn, "discovery_scans")
    assert {"started_at", "progress_done"} <= columns


def _audit_actions(factory) -> list[str]:
    from app.models.audit_log import AuditLog

    with factory() as db:
        return [row.action for row in db.query(AuditLog).order_by(AuditLog.id).all()]


def test_cancel_a_queued_scan_stops_it_before_it_starts(factory, submitted, monkeypatch) -> None:
    user = _admin(factory)
    monkeypatch.setattr(scheduled, "run_nmap_scan", lambda *args, **kwargs: pytest.fail("nmap must not run"))
    with real_app_client(factory, user) as client:
        scan_id = client.post("/api/v1/discovery/scans", json={"target": "192.168.1.0/28"}).json()["id"]
        response = client.post(f"/api/v1/discovery/scans/{scan_id}/cancel")
        manual.run_manual_scan(submitted[0])
        finished = client.get(f"/api/v1/discovery/scans/{scan_id}").json()
        discovery_api.last_scan_by_user.clear()
        next_scan = client.post("/api/v1/discovery/scans", json={"target": "192.168.2.0/28"})
    assert response.status_code == 202
    assert response.json()["status"] == "cancelled"
    assert finished["status"] == "cancelled"
    assert finished["error"] == "Scan cancelled"
    assert finished["started_at"] is None
    assert finished["completed_at"] is not None
    assert next_scan.status_code == 202
    assert "discovery.scan_cancelled" in _audit_actions(factory)


def test_cancel_a_running_scan_stops_nmap_and_records_cancelled(factory, submitted, monkeypatch) -> None:
    import threading

    from app.services.discovery.scanner import ScanCancelled

    user = _admin(factory)
    nmap_started = threading.Event()
    cancel_returned = threading.Event()

    def fake_nmap(target, scan_type, on_progress=None, cancel_event=None):
        nmap_started.set()
        assert cancel_event.wait(5), "cancel was never requested"
        # The in-memory test DB shares one connection across threads; let the request finish first.
        assert cancel_returned.wait(5)
        raise ScanCancelled()

    monkeypatch.setattr(scheduled, "run_nmap_scan", fake_nmap)
    with real_app_client(factory, user) as client:
        scan_id = client.post("/api/v1/discovery/scans", json={"target": "192.168.1.0/28"}).json()["id"]
        worker = threading.Thread(target=manual.run_manual_scan, args=(submitted[0],))
        worker.start()
        assert nmap_started.wait(5)
        response = client.post(f"/api/v1/discovery/scans/{scan_id}/cancel")
        cancel_returned.set()
        worker.join(5)
        finished = client.get(f"/api/v1/discovery/scans/{scan_id}").json()
    assert not worker.is_alive()
    assert response.status_code == 202
    assert finished["status"] == "cancelled"
    assert finished["error"] == "Scan cancelled"
    assert finished["results"] == []
    assert manual._cancel_events == {}
    assert _audit_actions(factory).count("discovery.scan_cancelled") == 1


def test_cancel_after_nmap_finished_discards_the_results(factory, submitted, monkeypatch) -> None:
    def fake_nmap(target, scan_type, on_progress=None, cancel_event=None):
        cancel_event.set()
        return [DiscoveryHost(ip_address="192.168.1.5")]

    user = _admin(factory)
    monkeypatch.setattr(scheduled, "run_nmap_scan", fake_nmap)
    with real_app_client(factory, user) as client:
        scan_id = client.post("/api/v1/discovery/scans", json={"target": "192.168.1.0/28"}).json()["id"]
        manual.run_manual_scan(submitted[0])
        finished = client.get(f"/api/v1/discovery/scans/{scan_id}").json()
    assert finished["status"] == "cancelled"
    assert finished["results"] == []


def test_cancel_a_running_scan_no_worker_owns_marks_it_cancelled(factory) -> None:
    user = _admin(factory)
    with factory() as db:
        scan = DiscoveryScan(actor_user_id=user.id, target="10.0.0.0/24", scan_type="ping", status="running", host_count=256)
        db.add(scan)
        db.commit()
        scan_id = scan.id
    with real_app_client(factory, user) as client:
        response = client.post(f"/api/v1/discovery/scans/{scan_id}/cancel")
    assert response.status_code == 202
    assert response.json()["status"] == "cancelled"


@pytest.mark.parametrize(
    ("schedule", "state", "expected"),
    [(False, "completed", "Scan has already finished"), (False, "failed", "Scan has already finished"), (True, "running", "Scheduled scans cannot be cancelled")],
)
def test_cancel_refuses_finished_and_scheduled_scans(factory, schedule, state, expected) -> None:
    from app.models.discovery import DiscoverySchedule

    user = _admin(factory)
    with factory() as db:
        schedule_id = None
        if schedule:
            row = DiscoverySchedule(name="Nightly", target="10.0.0.0/24", scan_type="ping", interval_minutes=60, owner_user_id=user.id)
            db.add(row)
            db.commit()
            schedule_id = row.id
        scan = DiscoveryScan(actor_user_id=user.id, schedule_id=schedule_id, target="10.0.0.0/24", scan_type="ping", status=state, host_count=256)
        db.add(scan)
        db.commit()
        scan_id = scan.id
    with real_app_client(factory, user) as client:
        response = client.post(f"/api/v1/discovery/scans/{scan_id}/cancel")
        missing = client.post("/api/v1/discovery/scans/99999/cancel")
    assert response.status_code == 409
    assert response.json()["detail"] == expected
    assert missing.status_code == 404
    with factory() as db:
        assert db.get(DiscoveryScan, scan_id).status == state


def test_cancel_needs_discovery_permission(factory, submitted) -> None:
    admin = _admin(factory)
    with factory() as db:
        viewer = add_user(db, "watcher", UserRole.VIEWER)
    with real_app_client(factory, admin) as client:
        scan_id = client.post("/api/v1/discovery/scans", json={"target": "192.168.1.0/28"}).json()["id"]
    with real_app_client(factory, viewer) as client:
        response = client.post(f"/api/v1/discovery/scans/{scan_id}/cancel")
    assert response.status_code == 403
    with factory() as db:
        assert db.get(DiscoveryScan, scan_id).status == "queued"


def test_nmap_process_is_terminated_when_cancelled() -> None:
    import subprocess
    import sys
    import threading
    import time

    from app.services.discovery import scanner

    cancel_event = threading.Event()
    threading.Timer(0.3, cancel_event.set).start()
    command = [sys.executable, "-c", "import time; time.sleep(30)"]
    started = time.monotonic()
    spawned: list[subprocess.Popen] = []
    real_popen = subprocess.Popen

    def tracking_popen(*args, **kwargs):
        process = real_popen(*args, **kwargs)
        spawned.append(process)
        return process

    scanner.subprocess.Popen = tracking_popen
    try:
        with pytest.raises(scanner.ScanCancelled):
            scanner._run_nmap_process(command, 60, cancel_event=cancel_event)
    finally:
        scanner.subprocess.Popen = real_popen
    assert time.monotonic() - started < 5
    assert spawned[0].returncode is not None and spawned[0].returncode < 0


def test_nmap_process_still_times_out_without_cancel() -> None:
    import subprocess
    import sys

    from app.services.discovery import scanner

    with pytest.raises(subprocess.TimeoutExpired):
        scanner._run_nmap_process([sys.executable, "-c", "import time; time.sleep(30)"], 0.5)



def test_unconfirmed_large_scan_does_not_consume_the_rate_limit(factory, submitted) -> None:
    user = _admin(factory)
    body = {"target": "10.0.0.0/23", "scan_type": "ping"}
    with real_app_client(factory, user) as client:
        refused = client.post("/api/v1/discovery/scans", json=body)
        confirmed = client.post("/api/v1/discovery/scans", json={**body, "confirm_large_scan": True})
        # Finish the accepted scan so the next request is judged on the rate
        # limit, not the "already running" 409.
        with factory() as db:
            scan = db.get(DiscoveryScan, confirmed.json()["id"])
            scan.status = "completed"
            db.commit()
        second = client.post("/api/v1/discovery/scans", json={**body, "confirm_large_scan": True})
    assert refused.status_code == 400
    assert refused.json()["detail"] == "Large scan requires explicit confirmation"
    assert confirmed.status_code == 202, confirmed.text
    assert confirmed.json()["status"] == "queued"
    assert second.status_code == 429
    assert "retry in" in second.json()["detail"]
    assert [job.scan_id for job in submitted] == [confirmed.json()["id"]]



def test_discovery_config_is_visible_only_to_users_who_can_scan(factory) -> None:
    admin = _admin(factory)
    with factory() as db:
        viewer = add_user(db, "watcher", UserRole.VIEWER)
    with real_app_client(factory, admin) as client:
        allowed = client.get("/api/v1/discovery/config")
    with real_app_client(factory, viewer) as client:
        denied = client.get("/api/v1/discovery/config")
    assert allowed.status_code == 200
    body = allowed.json()
    assert body == {
        "discovery_max_hosts_without_confirmation": 256,
        "discovery_max_hosts": 4096,
    }
    assert denied.status_code == 403


def test_a_timed_out_scan_stores_its_partial_results_and_can_be_imported(factory, submitted, monkeypatch) -> None:
    from app.services.discovery import scanner

    user = _admin(factory)
    found = DiscoveryHost(ip_address="192.168.1.5", hostname="nas", status="online", open_ports=[22])

    def timed_out(*args, **kwargs):
        raise scanner.ScanTimedOut("Scan timed out after 1m for 16 hosts", [found])

    monkeypatch.setattr(scheduled, "run_nmap_scan", timed_out)
    with real_app_client(factory, user) as client:
        scan_id = client.post("/api/v1/discovery/scans", json={"target": "192.168.1.0/28", "scan_type": "basic_ports"}).json()["id"]
        manual.run_manual_scan(submitted[0])
        body = client.get(f"/api/v1/discovery/scans/{scan_id}").json()
        assert body["status"] == "failed"
        assert body["error"] == "Scan timed out after 1m for 16 hosts"
        assert body["result_count"] == 1
        assert [host["ip_address"] for host in body["results"]] == ["192.168.1.5"]
        imported = client.post("/api/v1/discovery/import", json={"scan_id": scan_id, "ip_addresses": ["192.168.1.5"]})
    assert imported.status_code == 200, imported.text
    assert imported.json()["created"] == 1


def test_a_failed_scan_without_results_cannot_be_imported(factory, submitted, monkeypatch) -> None:
    user = _admin(factory)

    def failed(*args, **kwargs):
        raise RuntimeError("Nmap scan failed")

    monkeypatch.setattr(scheduled, "run_nmap_scan", failed)
    with real_app_client(factory, user) as client:
        scan_id = client.post("/api/v1/discovery/scans", json={"target": "192.168.1.0/28"}).json()["id"]
        manual.run_manual_scan(submitted[0])
        imported = client.post("/api/v1/discovery/import", json={"scan_id": scan_id, "ip_addresses": []})
    assert imported.status_code == 400
