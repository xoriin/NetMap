from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.api.deps import get_current_user
from app.api.v1 import lldp as lldp_api
from app.api.v1 import topology as topology_api
from app.db.session import get_db
from app.models.audit_log import AuditLog
from app.models.device import Device
from app.models.lldp import LldpNeighbour
from app.models.relationship import DeviceRelationship
from app.models.snmp_profile import SnmpProfile
from app.models.user import User
from app.services import lldp
from app.services.snmp import SnmpClient, SnmpError
from tests.test_exports_uptime import db, factory  # noqa: F401

MAC = bytes.fromhex("3c22fb104ea7")


def _agent(neighbours, ports):
    """The rows a switch returns for the LLDP tables, one remote entry per neighbour."""
    rem, addr, loc = [], [], []
    for index, n in enumerate(neighbours, 1):
        at = (0, n["port"], index)
        for col, value in ((4, n.get("chassis_type", 4)), (5, n["chassis"]), (6, 5), (7, n.get("their_port", b"eth0")), (9, n.get("name", b""))):
            rem.append((lldp._REM_TABLE + (col, *at), value))
        if "ip" in n:
            addr.append((lldp._REM_MAN_ADDR_TABLE + (4, *at, 1, 4, *map(int, n["ip"].split("."))), 1))
    for number, name in ports.items():
        loc.append((lldp._LOC_PORT_TABLE + (3, number), name))
    return {lldp._REM_TABLE: rem, lldp._REM_MAN_ADDR_TABLE: addr, lldp._LOC_PORT_TABLE: loc}


@pytest.fixture
def switch(factory, db, monkeypatch):  # noqa: F811
    db.add(User(id=1, username="rhys", password_hash="x", role="SuperAdmin"))
    db.add(SnmpProfile(id=1, name="lab", community_encrypted="x"))
    db.flush()
    db.add_all([
        Device(id=1, hostname="sw-core", ip_address="10.0.0.2", snmp_profile_id=1),
        Device(id=2, hostname="ap-01", ip_address="10.0.0.4"),
        Device(id=3, hostname="backup-01", ip_address="10.0.0.20", mac_address="3c-22-fb-10-4e-a7"),
    ])
    db.commit()
    state = SimpleNamespace(tables=_agent([
        {"port": 5, "chassis": bytes(6), "name": b"AP-01", "ip": "10.0.0.4"},
        {"port": 8, "chassis": MAC, "name": b"", "their_port": b"eno1"},
        {"port": 12, "chassis": b"\x02\x00\x00\x00\x00\x09", "name": b"cam-garage", "ip": "10.0.0.41"},
    ], {5: b"Port 5", 8: b"Port 8", 12: b"Port 12"}), error=None, host=None)

    class Client:
        def __init__(self, host, community, **_kwargs):
            state.host = host
            if state.error:
                raise state.error

        def walk(self, base, **_kwargs):
            return state.tables[base]

    monkeypatch.setattr(lldp, "SnmpClient", Client)
    monkeypatch.setattr(lldp_api, "_get_snmp_creds", lambda device, db: ("public", 161))
    app = FastAPI()
    for router in (lldp_api.router, topology_api.router):
        app.include_router(router)

    def session():
        with factory() as s:
            yield s

    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=1, role="SuperAdmin", username="rhys")
    state.http = TestClient(app)
    state.scan = lambda: {n["local_port_index"]: n for n in state.http.post("/lldp/scan/1").json()["neighbours"]}
    return state


def test_a_scan_reads_ports_and_matches_devices(switch):
    found = switch.scan()
    assert {p: (n["local_port_id"], n["remote_port_id"], n["matched_device_id"], n["linked"]) for p, n in found.items()} == {
        5: ("Port 5", "eth0", 2, False), 8: ("Port 8", "eno1", 3, False), 12: ("Port 12", "eth0", None, False),
    }
    assert found[8]["remote_chassis_id"] == "3C:22:FB:10:4E:A7"
    assert found[12]["remote_mgmt_addr"] == "10.0.0.41"


def test_a_neighbour_that_was_unplugged_goes_but_a_hidden_one_is_remembered(switch):
    found = switch.scan()
    switch.http.patch(f"/lldp/neighbours/{found[12]['id']}", json={"dismissed": True})
    switch.tables = _agent([{"port": 8, "chassis": MAC}], {8: b"Port 8"})
    assert set(switch.scan()) == {8, 12}
    listed = switch.http.get("/lldp/neighbours?source_device_id=1").json()
    assert {(n["local_port_index"], n["dismissed"]) for n in listed} == {(8, False), (12, True)}


def test_a_failed_scan_keeps_the_last_results(switch):
    switch.scan()
    for error in (TimeoutError("no answer"), ValueError("Unable to resolve SNMP host")):
        switch.error = error
        assert switch.http.post("/lldp/scan/1").json()["error"]
    assert len(switch.http.get("/lldp/neighbours?source_device_id=1").json()) == 3


def test_a_device_chosen_by_hand_survives_the_next_scan(switch):
    camera = switch.scan()[12]
    switch.http.patch(f"/lldp/neighbours/{camera['id']}", json={"matched_device_id": 2})
    assert switch.scan()[12]["matched_device_id"] == 2


def test_a_device_monitored_by_hostname_is_scanned_by_hostname(switch, db):  # noqa: F811
    device = db.get(Device, 1)
    device.monitor_target, device.monitor_hostname = "hostname", "sw-core.home"
    db.commit()
    switch.scan()
    assert switch.host == "sw-core.home"


def test_adding_a_link_is_audited_and_shows_as_linked(switch, db):  # noqa: F811
    neighbour = switch.scan()[8]
    assert switch.http.post(f"/lldp/neighbours/{neighbour['id']}/create-link").json()["created"] is True
    assert switch.http.post(f"/lldp/neighbours/{neighbour['id']}/create-link").json()["created"] is False
    link = db.scalars(select(DeviceRelationship)).one()
    assert (link.source_device_id, link.target_device_id) == (1, 3)
    assert db.scalars(select(AuditLog.action)).all() == ["topology.relationship_created"]
    assert switch.scan()[8]["linked"] is True
    assert {n["local_port_index"]: n["linked"] for n in switch.http.get("/lldp/neighbours").json()} == {5: False, 8: True, 12: False}


def test_deleting_devices_clears_their_neighbours(switch, db):  # noqa: F811
    switch.scan()
    assert switch.http.delete("/topology/devices/3").status_code == 204
    assert {n["local_port_index"]: n["matched_device_id"] for n in switch.http.get("/lldp/neighbours").json()} == {5: 2, 8: None, 12: None}
    assert switch.http.delete("/topology/devices/1").status_code == 204
    assert db.scalars(select(LldpNeighbour)).all() == []


def test_a_neighbour_listed_twice_on_a_port_is_kept_once(switch):
    twice = {"port": 8, "chassis": MAC, "name": b"backup-01"}
    switch.tables = _agent([twice, {**twice, "their_port": b"eno2"}], {8: b"Port 8"})
    response = switch.http.post("/lldp/scan/1")
    assert [n["remote_port_id"] for n in response.json()["neighbours"]] == ["eno2"]


def test_a_device_never_matches_itself(switch):
    switch.tables = _agent([{"port": 1, "chassis": b"\x02\x00\x00\x00\x00\x01", "name": b"sw-core"}], {})
    assert switch.scan()[1]["matched_device_id"] is None


def test_a_walk_that_is_cut_short_is_an_error_not_a_short_list(monkeypatch):
    client = SnmpClient("127.0.0.1", "public")
    monkeypatch.setattr(client, "_request", lambda _kind, oid: SimpleNamespace(oid=(*oid[:2], oid[2] + 1 if len(oid) > 2 else 1), value=1, value_type=2))
    assert len(client.walk((1, 3), max_rows=5)) == 5
    with pytest.raises(SnmpError):
        client.walk((1, 3), max_rows=5, complete=True)
