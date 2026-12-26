"""SSH and RDP connect settings on a device."""

import socket

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.main import app  # noqa: F401 - register all model relationships
from app.api.v1 import topology
from app.db import session as db_session
from app.db.session import Base, _live_columns
from app.models.device import Device
from app.models.user import User, UserRole
from app.schemas.topology import DeviceCreate, DeviceUpdate
from app.services.monitoring import remote_ports, resolver

SETTINGS = {"ssh": True, "ssh_username": "admin", "ssh_port": 2222, "rdp": False, "rdp_username": None, "rdp_port": 3389}


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with sessionmaker(bind=engine)() as session:
        session.add(User(id=1, username="admin", password_hash="x", role=UserRole.SUPER_ADMIN.value))
        session.commit()
        yield session


def _user(db):
    return db.get(User, 1)


def _create(db, **values):
    return topology.create_device(DeviceCreate(ip_address="192.168.1.21", **values), _user(db), db)


def _update(db, device_id, **values):
    return topology.update_device(device_id, DeviceUpdate(**values), _user(db), db)


def test_a_new_device_has_no_settings_of_its_own(db):
    created = _create(db)
    assert created.remote_access is None
    assert db.execute(text("SELECT remote_access IS NULL FROM devices")).scalar()


def test_settings_are_saved_kept_by_other_edits_and_cleared(db):
    device = _create(db)
    saved = _update(db, device.id, remote_access=SETTINGS)
    assert saved.remote_access.model_dump() == SETTINGS
    assert _update(db, device.id, notes="rack 2").remote_access.model_dump() == SETTINGS
    db.expire_all()
    assert topology.get_device(device.id, _user(db), db).remote_access.model_dump() == SETTINGS
    assert _update(db, device.id, remote_access=None).remote_access is None


def test_a_device_can_be_created_with_settings(db):
    assert _create(db, remote_access=SETTINGS).remote_access.model_dump() == SETTINGS


def test_defaults_and_blank_usernames():
    access = DeviceUpdate(remote_access={"ssh": True, "ssh_username": "  "}).remote_access
    assert (access.ssh_username, access.ssh_port, access.rdp, access.rdp_port) == (None, 22, False, 3389)


@pytest.mark.parametrize("name", ["root", "deploy-user", "a.b_c", "_svc", "x" * 64])
def test_ordinary_ssh_usernames_are_accepted(name):
    assert DeviceUpdate(remote_access={"ssh_username": name}).remote_access.ssh_username == name


@pytest.mark.parametrize("name", ["administrator", "CORP\\rhys", "rhys@corp.example.com"])
def test_domain_accounts_are_accepted_for_rdp(name):
    assert DeviceUpdate(remote_access={"rdp_username": name}).remote_access.rdp_username == name


UNSAFE = [
    "-oProxyCommand=calc", "a b", "a\nb", "a\r\nfull address:s:evil", "a;id", "$(id)", "`id`", "a'b", 'a"b', "a|b", "a&b",
    "a/b", "a#b", "a?b", "a%0Ab", "a:b", "a\u2028b", "ａdmin", "a\x00b",
]


@pytest.mark.parametrize("name", [*UNSAFE, "a@b", "a\\b", "x" * 65])
def test_unsafe_ssh_usernames_are_refused(name):
    with pytest.raises(ValidationError, match="SSH username"):
        DeviceUpdate(remote_access={"ssh_username": name})


@pytest.mark.parametrize("name", [*UNSAFE, "@corp", "\\rhys", "x" * 129])
def test_unsafe_rdp_usernames_are_refused(name):
    with pytest.raises(ValidationError, match="RDP username"):
        DeviceUpdate(remote_access={"rdp_username": name})


@pytest.mark.parametrize("field", ["ssh_port", "rdp_port"])
@pytest.mark.parametrize("port", [0, -1, 65536, "22;id"])
def test_ports_must_be_real(field, port):
    with pytest.raises(ValidationError):
        DeviceUpdate(remote_access={field: port})


@pytest.mark.parametrize("field", ["password", "ssh_password", "private_key"])
def test_a_password_is_refused_not_ignored(field):
    with pytest.raises(ValidationError):
        DeviceCreate(ip_address="192.168.1.21", remote_access={"ssh": True, field: "secret"})


@pytest.mark.sqlite_only
def test_0097_adds_the_column_keeps_devices_and_is_idempotent():
    engine = create_engine("sqlite://", poolclass=StaticPool)
    with engine.begin() as conn:
        db_session._migrate_device_remote_access(conn, None)  # no table yet
        conn.execute(text("CREATE TABLE devices (id INTEGER PRIMARY KEY, ip_address VARCHAR(64))"))
        conn.execute(text("INSERT INTO devices (ip_address) VALUES ('192.168.1.40')"))
        db_session._migrate_device_remote_access(conn, None)
        db_session._migrate_device_remote_access(conn, None)
        assert "remote_access" in _live_columns(conn, "devices")
        assert conn.execute(text("SELECT ip_address, remote_access FROM devices")).one() == ("192.168.1.40", None)
    engine.dispose()
    assert Device.__table__.c.remote_access.nullable


# --- which ports are open -------------------------------------------------


@pytest.fixture
def network(monkeypatch):
    """Fake network: `open` holds the reachable (address, port) pairs, `tried` every attempt."""
    class Network:
        open: set = set()
        tried: list = []

    state = Network()
    state.open, state.tried = set(), []

    def connect(target, timeout=None):
        state.tried.append(target)
        assert timeout and timeout <= 2
        if target not in state.open:
            raise ConnectionRefusedError
        return socket.socket()

    monkeypatch.setattr(remote_ports.socket, "create_connection", connect)
    return state


def _ports(db, device_id):
    return topology.get_device_remote_ports(device_id, _user(db), db).model_dump()


def test_open_ports_are_reported_and_only_those_two_are_tried(db, network):
    device = _create(db)
    network.open = {("192.168.1.21", 22)}
    assert _ports(db, device.id) == {"ssh": True, "rdp": False}
    assert sorted(network.tried) == [("192.168.1.21", 22), ("192.168.1.21", 3389)]


def test_saved_ports_are_tried_and_a_button_turned_off_is_not(db, network):
    device = _create(db, remote_access=SETTINGS)
    network.open = {("192.168.1.21", 2222), ("192.168.1.21", 3389)}
    assert _ports(db, device.id) == {"ssh": True, "rdp": False}
    assert network.tried == [("192.168.1.21", 2222)]


def test_a_hostname_device_is_checked_by_its_looked_up_address(db, network, monkeypatch):
    device = _create(db, monitor_target="hostname", monitor_hostname="nas.home.arpa")
    monkeypatch.setattr(remote_ports, "resolve_hostname", lambda name: resolver.Lookup(("10.0.0.9",), None, None))
    network.open = {("10.0.0.9", 3389), ("192.168.1.21", 22)}
    assert _ports(db, device.id) == {"ssh": False, "rdp": True}


@pytest.mark.parametrize("address", ["", "not an address", "127.0.0.1", "169.254.169.254"])
def test_nothing_is_tried_without_a_usable_address(db, network, address):
    device = _create(db)
    db.get(Device, device.id).ip_address = address
    db.commit()
    assert _ports(db, device.id) == {"ssh": False, "rdp": False}
    assert network.tried == []


def test_ports_of_a_missing_device_are_not_found(db, network):
    with pytest.raises(HTTPException) as error:
        _ports(db, 99)
    assert error.value.status_code == 404
