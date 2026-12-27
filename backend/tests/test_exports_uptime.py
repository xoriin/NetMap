import csv
import io
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.deps import get_current_user
from app.api.v1 import exports as exports_api
from app.db.session import Base, get_db, import_all_models
from app.models.audit_log import AuditLog
from app.models.device import Device
from app.models.monitor_history import DeviceMonitorHistory
from app.models.site import Site
from app.models.status_page import StatusMaintenance, StatusMaintenanceItem
from app.models.system_setting import SystemSetting
from app.models.topology_group import TopologyGroup
from app.models.user import User
from app.services.exports.uptime import build_uptime_report

END = datetime.now(timezone.utc).replace(microsecond=0)
START = END - timedelta(hours=10)
STEP = timedelta(minutes=5)


@pytest.fixture
def factory():
    import_all_models()
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    yield sessionmaker(bind=engine, autoflush=False)
    engine.dispose()


@pytest.fixture
def db(factory):
    with factory() as session:
        yield session


@pytest.fixture
def fleet(db):
    """Two servers and a camera, checked every five minutes for ten hours."""
    db.add_all([
        SystemSetting(key="monitor_interval_seconds", value="300"),
        TopologyGroup(id=1, name="Servers", vlan_id="20"), TopologyGroup(id=2, name="Cameras", vlan_id="40"),
        Site(id=1, name="rack", display_name="Server room"), User(id=1, username="rhys", password_hash="x", role="SuperAdmin"),
    ])
    db.flush()
    db.add_all([
        Device(id=1, display_name="Backup server", ip_address="10.0.0.20", topology_group="Servers", topology_group_id=1, site_id=1),
        Device(id=2, display_name="Media server", ip_address="10.0.0.21", topology_group="Servers", topology_group_id=1, site_id=1),
        Device(id=3, hostname="cam-door", ip_address="10.0.0.40", topology_group="Cameras", topology_group_id=2, vlan_id="41"),
    ])
    db.flush()
    return db


def _checks(db, device_id, down=(), start=START, end=END, skip=()):
    """down and skip are (from hour, to hour) pairs counted from START."""
    at = start
    while at < end:
        hour = (at - START) / timedelta(hours=1)
        if not any(a <= hour < b for a, b in skip):
            up = not any(a <= hour < b for a, b in down)
            db.add(DeviceMonitorHistory(device_id=device_id, checked_at=at, status="online" if up else "offline", is_healthy=up))
        at += STEP
    db.commit()


def _rows(db, by="device", start=START, end=END, **filters):
    return {row.name: row for row in build_uptime_report(db, start=start, end=end, by=by, **filters).rows}


def test_uptime_downtime_and_outages(fleet):
    _checks(fleet, 1, down=[(2, 3), (5, 5.5)])
    row = _rows(fleet)["Backup server"]
    assert row.uptime == pytest.approx(0.85)
    assert (row.down_seconds, row.outages, row.longest_seconds) == (5400, 2, 3600)
    assert row.coverage == pytest.approx(1.0)


def test_time_netmap_was_not_checking_is_not_counted(fleet):
    _checks(fleet, 1, down=[(8, 9)], skip=[(1, 6)])
    row = _rows(fleet)["Backup server"]
    # The last check before the gap holds for ten minutes, the same as on status pages.
    assert row.down_seconds == 3600
    assert row.coverage == pytest.approx(5 / 10, abs=0.02)
    assert row.uptime == pytest.approx(1 - 3600 / (row.coverage * 36000))


def test_an_outage_interrupted_by_missing_checks_is_one_outage(fleet):
    _checks(fleet, 1, down=[(2, 5)], skip=[(3, 4)])
    assert _rows(fleet)["Backup server"].outages == 1


def test_maintenance_is_not_counted(fleet):
    fleet.add(StatusMaintenance(id=1, title="Patching", starts_at=START + timedelta(hours=2), ends_at=START + timedelta(hours=3)))
    fleet.flush()
    fleet.add(StatusMaintenanceItem(maintenance_id=1, kind="device", device_id=1))
    _checks(fleet, 1, down=[(2, 3.5)])
    _checks(fleet, 2, down=[(2, 3)])
    rows = _rows(fleet)
    assert (rows["Backup server"].down_seconds, rows["Backup server"].outages) == (1800, 1)
    assert rows["Backup server"].uptime == pytest.approx(8.5 / 9)
    assert rows["Media server"].down_seconds == 3600


def test_an_outage_that_began_before_the_period_counts_from_its_start(fleet):
    _checks(fleet, 1, down=[(-1, 1)], start=START - timedelta(hours=2))
    row = _rows(fleet)["Backup server"]
    assert (row.down_seconds, row.outages) == (3600, 1)


def test_grouped_rows_add_up_their_devices(fleet):
    _checks(fleet, 1, down=[(2, 3)])
    _checks(fleet, 2, down=[(2, 2.5)])
    _checks(fleet, 3)
    groups = _rows(fleet, "group")
    assert list(groups) == ["Servers", "Cameras"]  # lowest uptime first
    assert (groups["Servers"].devices, groups["Servers"].down_seconds, groups["Servers"].outages, groups["Servers"].longest_seconds) == (2, 5400, 2, 3600)
    assert groups["Servers"].uptime == pytest.approx(0.925)
    assert list(_rows(fleet, "location")) == ["Server room", "No location"]
    # A device's own VLAN wins over its group's.
    assert list(_rows(fleet, "vlan")) == ["VLAN 20", "VLAN 41"]


def test_filters_and_devices_without_data(fleet):
    _checks(fleet, 1)
    rows = _rows(fleet)
    assert rows["Media server"].uptime is None
    assert list(rows)[0] == "Backup server"  # no data goes last
    fleet.get(Device, 2).monitoring_paused = True
    fleet.commit()
    assert "Media server" not in _rows(fleet)
    assert set(_rows(fleet, group="Cameras")) == {"cam-door"}
    assert set(_rows(fleet, site_id=1)) == {"Backup server"}
    assert set(_rows(fleet, vlan="41")) == {"cam-door"}


@pytest.fixture
def client(factory, fleet, monkeypatch):
    monkeypatch.setattr(exports_api, "count_events", lambda: 0)
    app = FastAPI()
    app.include_router(exports_api.router)

    def session():
        with factory() as s:
            yield s

    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=1, role="SuperAdmin", username="rhys")
    http = TestClient(app)
    http.app_ref = app
    return http


def test_preview_shows_the_lowest_rows_and_the_csv_has_them_all(client, fleet):
    fleet.get(Device, 1).display_name = "=cmd()"
    _checks(fleet, 1, down=[(2, 3)])
    _checks(fleet, 2)
    preview = client.get("/exports/uptime?days=1&limit=1").json()
    assert (preview["total"], [r["name"] for r in preview["rows"]]) == (3, ["=cmd()"])
    response = client.get("/exports/uptime.csv?days=1")
    assert "netmap-uptime-device" in response.headers["content-disposition"]
    rows = list(csv.DictReader(io.StringIO(response.text)))
    assert [r["device"] for r in rows] == ["'=cmd()", "Media server", "cam-door"]
    assert (rows[0]["down_minutes"], rows[0]["outages"], rows[0]["group"], rows[0]["location"], rows[0]["vlan"]) == ("60", "1", "Servers", "Server room", "20")
    assert rows[2]["uptime_percent"] == ""
    assert fleet.scalars(select(AuditLog.action)).all() == ["export.uptime"]
    assert client.get("/exports/summary").json()["last_export_type"] == "Uptime report"


def test_dates_are_checked(client):
    def ask(**params):
        return client.get("/exports/uptime", params=params).status_code

    now = datetime.now(timezone.utc)
    iso = lambda days: (now - timedelta(days=days)).isoformat()  # noqa: E731
    assert ask(start=iso(3), end=iso(1)) == 200
    assert ask(start=iso(1), end=iso(3)) == 422
    assert ask(start=iso(3)) == 422
    assert ask(start="2026-01-01T00:00:00", end="2026-01-02T00:00:00") == 422
    assert ask(days=31) == 422
    assert ask(by="colour") == 422
    # Older than the history NetMap keeps: starts where the history does.
    assert client.get("/exports/uptime", params={"start": iso(90), "end": iso(1)}).json()["start"][:10] == iso(30)[:10]


def test_reports_need_the_report_permission(client):
    client.app_ref.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=1, role="Viewer", username="v")
    assert client.get("/exports/uptime").status_code == 403
    assert client.get("/exports/uptime.csv").status_code == 403
