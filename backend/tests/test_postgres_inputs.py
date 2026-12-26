"""Inputs PostgreSQL refuses and SQLite accepts: values longer than their column, and ids that point at nothing."""


import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import models, schemas  # noqa: F401
from app.api.v1 import ipam, tools, topology
from app.db.session import Base, import_all_models
from app.models.device import Device
from app.models.discovery import DiscoverySchedule
from app.models.ip_reservation import IpReservation
from app.models.site import Site
from app.models.snmp_profile import SnmpProfile
from app.models.subnet import Subnet
from app.models.topology_group import TopologyGroup
from app.models.user import User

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
