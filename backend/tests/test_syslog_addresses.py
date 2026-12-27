"""What the Security page says about an address in a firewall log that is not a NetMap device."""
import pytest

from app.models.device import Device
from app.models.dhcp_lease import DhcpLease
from app.models.external_ip import ExternalIpAddress
from app.models.ip_reservation import IpReservation
from app.models.subnet import Subnet
from app.models.topology_group import TopologyGroup
from app.models.user import UserRole
from tests.app_helpers import add_user, memory_factory, real_app_client

URL = "/api/v1/syslog/addresses"


@pytest.fixture()
def factory():
    return memory_factory()


@pytest.fixture()
def lookup(factory):
    with factory() as db:
        user = add_user(db, "rhys", UserRole.SUPER_ADMIN)
        db.add_all([
            TopologyGroup(id=4, name="IoT", display_name="VLAN 40 - IoT", ip_range="10.30.40.0/24", color="#f97316"),
            TopologyGroup(name="Broken", ip_range="not a range"),
            TopologyGroup(name="Cloud", kind="cloud", ip_range="10.30.50.0/24"),
            Subnet(name="Everything", cidr="10.30.0.0/16"),
            Subnet(name="Servers v6", cidr="2a01:4f8:20::/64"),
        ])
        db.commit()
    with real_app_client(factory, user) as client:
        def ask(*ips):
            response = client.post(URL, json={"ips": list(ips)})
            assert response.status_code == 200, response.text
            return {row["ip"]: row for row in response.json()}
        yield ask


def _add(factory, *rows):
    with factory() as db:
        db.add_all(rows)
        db.commit()


def test_unknown_local_address_names_the_smallest_network_it_is_in(lookup):
    found = lookup("10.30.40.73", "10.30.50.9", "192.168.77.4")
    assert found["10.30.40.73"]["kind"] == "unknown"
    assert found["10.30.40.73"]["network"] == {"name": "VLAN 40 - IoT", "key": "IoT", "color": "#f97316", "group_id": 4}
    assert found["10.30.50.9"]["network"]["name"] == "Everything"
    assert found["10.30.50.9"]["network"]["group_id"] is None
    assert (found["192.168.77.4"]["kind"], found["192.168.77.4"]["network"]) == ("unknown", None)


def test_internet_address_gets_its_country_and_own_public_range_does_not(lookup):
    found = lookup("88.198.0.1", "8.8.8.8", "2a01:4f8:20::6")
    assert (found["88.198.0.1"]["kind"], found["88.198.0.1"]["country"]) == ("internet", "Germany")
    assert found["8.8.8.8"]["country"] == "United States"
    assert (found["2a01:4f8:20::6"]["kind"], found["2a01:4f8:20::6"]["country"]) == ("unknown", None)
    assert found["2a01:4f8:20::6"]["network"]["name"] == "Servers v6"


@pytest.mark.parametrize(("ip", "kind"), [
    ("255.255.255.255", "broadcast"), ("10.30.40.255", "broadcast"), ("224.0.0.251", "multicast"), ("ff02::fb", "multicast"),
    ("0.0.0.0", "unspecified"), ("::", "unspecified"), ("127.0.0.1", "loopback"), ("169.254.3.4", "link_local"), ("fe80::1", "link_local"),
])
def test_addresses_that_are_not_one_device_are_not_called_unknown(lookup, ip, kind):
    assert lookup(ip)[ip]["kind"] == kind


def test_names_come_from_leases_reservations_and_public_addresses(factory, lookup):
    _add(
        factory,
        DhcpLease(ip_address="10.30.40.57", hostname="Pixel-9", mac_address="aa:bb:cc:00:11:22"),
        DhcpLease(ip_address="10.30.40.58", hostname="old-phone", is_active=False),
        DhcpLease(ip_address="10.30.40.59", hostname=None),
        IpReservation(ip_address="10.30.40.60", label="Door bell", mac_address="aa:bb:cc:00:11:33"),
        IpReservation(ip_address="10.30.40.57", label="Rhys phone"),
        ExternalIpAddress(ip_address="88.198.0.1", label="Office WAN"),
    )
    found = lookup("10.30.40.57", "10.30.40.58", "10.30.40.59", "10.30.40.60", "88.198.0.1")
    assert (found["10.30.40.57"]["kind"], found["10.30.40.57"]["name"], found["10.30.40.57"]["source"]) == ("named", "Pixel-9", "dhcp")
    assert found["10.30.40.57"]["mac_address"] == "aa:bb:cc:00:11:22"
    assert found["10.30.40.57"]["network"]["name"] == "VLAN 40 - IoT"
    assert [found[f"10.30.40.{n}"]["kind"] for n in (58, 59)] == ["unknown", "unknown"]
    assert (found["10.30.40.60"]["name"], found["10.30.40.60"]["source"]) == ("Door bell", "reservation")
    assert (found["88.198.0.1"]["name"], found["88.198.0.1"]["source"]) == ("Office WAN", "public")


def test_public_address_without_a_label_uses_its_device_name(factory, lookup):
    _add(factory, Device(id=9, hostname="edge", ip_address="10.30.1.1"), ExternalIpAddress(ip_address="88.198.0.2", device_id=9))
    assert lookup("88.198.0.2")["88.198.0.2"]["name"] == "edge"


def test_unreadable_values_are_skipped_and_repeats_answered_once(lookup):
    assert list(lookup("10.30.40.73", "10.30.40.73", "nonsense", "")) == ["10.30.40.73"]


def test_lookup_is_limited_and_needs_security_access(factory, lookup):
    with factory() as db:
        viewer = add_user(db, "viewer", UserRole.VIEWER)
        admin = add_user(db, "admin2", UserRole.SUPER_ADMIN)
    with real_app_client(factory, admin) as client:
        assert client.post(URL, json={"ips": ["10.0.0.1"] * 501}).status_code == 422
        assert client.post(URL, json={"ips": ["1" * 65]}).status_code == 422
    with real_app_client(factory, viewer) as client:
        assert client.post(URL, json={"ips": ["10.0.0.1"]}).status_code == 403
