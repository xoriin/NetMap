from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.v1.ipam import ipam_summary, list_conflicts
from app.db.session import Base
from app.models.device import Device
from app.models.dhcp_lease import DhcpLease
from app.models.external_ip import ExternalIpAddress, ExternalLocation, ExternalProviderAccount
from app.models.ip_reservation import IpReservation
from app.models.site import Site  # noqa: F401
from app.models.subnet import Subnet
from app.models.user import User, UserRole
from app.services.ipam.subnet_utils import detect_conflicts


def _outside(conflicts):
    return sorted(c["ip"] for c in conflicts if c["type"] == "ip_outside_subnet")


def test_registered_external_ips_are_not_outside_any_subnet():
    conflicts = detect_conflicts(
        [(1, "10.0.0.0/24", "LAN")],
        [(1, "10.0.0.5", "nas"), (2, "203.0.113.7", "wan-1"), (3, "198.51.100.9", "stray"), (4, "2001:db8::1", "wan-v6")],
        external_ips={"203.0.113.7", "2001:DB8:0::1"},
    )
    assert _outside(conflicts) == ["198.51.100.9"]


def test_external_ips_do_not_hide_duplicate_ip_conflicts():
    conflicts = detect_conflicts(
        [(1, "10.0.0.0/24", "LAN")],
        [(1, "203.0.113.7", "wan-a"), (2, "203.0.113.7", "wan-b")],
        external_ips={"203.0.113.7"},
    )
    assert [c["type"] for c in conflicts] == ["duplicate_ip"]


def _session():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=[
        Site.__table__, Device.__table__, Subnet.__table__, DhcpLease.__table__, IpReservation.__table__,
        ExternalProviderAccount.__table__, ExternalLocation.__table__, ExternalIpAddress.__table__,
    ])
    return sessionmaker(bind=engine, autoflush=False, autocommit=False)()


def test_conflicts_and_summary_skip_devices_recorded_as_external_ips():
    db = _session()
    wan = Device(hostname="wan-1", ip_address="203.0.113.7")
    db.add_all([
        Subnet(cidr="10.0.0.0/24", name="LAN"),
        Device(hostname="nas", ip_address="10.0.0.5"),
        wan,
        Device(hostname="stray", ip_address="198.51.100.9"),
    ])
    db.commit()
    db.add(ExternalIpAddress(ip_address="203.0.113.7", device_id=wan.id))
    db.commit()
    user = User(username="reader", password_hash="x", role=UserRole.VIEWER, is_active=True)

    listed = [c for c in list_conflicts(_current_user=user, db=db) if c.type == "ip_outside_subnet"]
    assert [c.ip for c in listed] == ["198.51.100.9"]

    summary = ipam_summary(_current_user=user, db=db)
    assert summary.conflict_count == 1
