"""Inputs PostgreSQL refuses and SQLite accepts: values longer than their column, and ids that point at nothing."""

from datetime import datetime, timezone

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import models, schemas  # noqa: F401
from app.api.v1 import discovery, ipam, tools, topology
from app.db.session import Base, import_all_models
from app.models.device import Device
from app.models.discovery import DiscoverySchedule
from app.models.external_ip import ExternalIpAddress
from app.models.ip_reservation import IpReservation
from app.models.site import Site
from app.models.snmp_profile import SnmpProfile
from app.models.subnet import Subnet
from app.models.topology_group import TopologyGroup
from app.models.user import User
from app.schemas import discovery as discovery_schemas
from app.schemas import ipam as ipam_schemas

import_all_models()


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine, autoflush=False, autocommit=False)()
    session.add(User(id=1, username="admin", password_hash="x", role="SuperAdmin"))
    session.commit()
    yield session
    session.close()


@pytest.fixture
def user(db):
    return db.get(User, 1)


def _refused(call, *args):
    with pytest.raises(HTTPException) as exc:
        call(*args)
    assert "not found" in exc.value.detail
    assert exc.value.status_code in (404, 422)


def test_ids_that_point_at_nothing_are_refused(db, user):
    _refused(ipam.create_external_addresses, ipam_schemas.ExternalIpAddressCreate(ip_address="203.0.113.1", device_id=99), db, user)
    _refused(ipam.create_subnet, ipam_schemas.SubnetCreate(name="a", cidr="10.0.0.0/24", site_id=99), user, db)
    _refused(ipam.create_reservation, ipam_schemas.IpReservationCreate(ip_address="10.0.0.1", label="a", subnet_id=99), user, db)
    for field in ("topology_group_id", "site_id", "snmp_profile_id"):
        payload = discovery_schemas.DiscoveryScheduleCreate(name="a", target="10.0.0.0/24", **{field: 99})
        _refused(discovery.create_schedule, payload, user, db)


def test_changing_to_an_id_that_points_at_nothing_is_refused(db, user):
    now = datetime.now(timezone.utc)
    db.add_all([
        Subnet(id=1, name="a", cidr="10.0.0.0/24"),
        IpReservation(id=1, ip_address="10.0.0.1", label="a", reserved_by="admin"),
        ExternalIpAddress(id=1, ip_address="203.0.113.1"),
        DiscoverySchedule(id=1, owner_user_id=1, name="a", target="10.0.0.0/24", scan_type="ping", interval_minutes=60,
                          created_at=now, updated_at=now),
    ])
    db.commit()
    _refused(ipam.update_subnet, 1, ipam_schemas.SubnetUpdate(site_id=99), user, db)
    _refused(ipam.update_reservation, 1, ipam_schemas.IpReservationUpdate(subnet_id=99), user, db)
    _refused(ipam.update_external_address, 1, ipam_schemas.ExternalIpAddressUpdate(device_id=99), db, user)
    _refused(discovery.update_schedule, 1, discovery_schemas.DiscoveryScheduleUpdate(site_id=99), user, db)


@pytest.mark.sqlite_only  # PostgreSQL cannot hold the old reference in the first place
def test_an_old_reference_can_be_saved_unchanged(db, user):
    db.add_all([
        ExternalIpAddress(id=1, ip_address="203.0.113.1", device_id=99),
        Subnet(id=1, name="a", cidr="10.0.0.0/24", site_id=99),
        IpReservation(id=1, ip_address="10.0.0.1", label="a", reserved_by="admin", subnet_id=99),
    ])
    db.commit()
    assert ipam.update_external_address(1, ipam_schemas.ExternalIpAddressUpdate(device_id=99, label="b"), db, user).label == "b"
    assert ipam.update_subnet(1, ipam_schemas.SubnetUpdate(site_id=99, name="b"), user, db).name == "b"
    assert ipam.update_reservation(1, ipam_schemas.IpReservationUpdate(subnet_id=99, label="b"), user, db).label == "b"


def test_deleting_a_group_site_or_profile_clears_what_points_at_it(db, user):
    db.add_all([
        TopologyGroup(id=1, name="g"), Site(id=1, name="s"),
        SnmpProfile(id=1, name="p", community_encrypted="x"),
    ])
    db.flush()
    db.add_all([
        Device(id=1, ip_address="10.0.0.1", topology_group_id=1, site_id=1, snmp_profile_id=1),
        Subnet(id=1, name="a", cidr="10.0.0.0/24", site_id=1),
        DiscoverySchedule(id=1, owner_user_id=1, name="a", target="10.0.0.0/24", scan_type="ping", interval_minutes=60,
                          topology_group_id=1, site_id=1, snmp_profile_id=1),
    ])
    db.commit()
    topology.delete_topology_group(1, user, db)
    topology.delete_site(1, user, db)
    tools.delete_snmp_profile(1, user, db)
    db.expire_all()
    device, schedule = db.get(Device, 1), db.get(DiscoverySchedule, 1)
    assert (device.topology_group_id, device.site_id, device.snmp_profile_id) == (None, None, None)
    assert (schedule.topology_group_id, schedule.site_id, schedule.snmp_profile_id) == (None, None, None)
    assert db.get(Subnet, 1).site_id is None


def test_deleting_a_subnet_keeps_its_reservations(db, user):
    db.add(Subnet(id=1, name="a", cidr="10.0.0.0/24"))
    db.flush()
    db.add(IpReservation(id=1, ip_address="10.0.0.1", label="a", reserved_by="admin", subnet_id=1))
    db.commit()
    ipam.delete_subnet(1, user, db)
    db.expire_all()
    assert db.get(IpReservation, 1).subnet_id is None
