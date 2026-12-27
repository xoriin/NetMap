"""What NetMap can say about an address in a firewall log when it is not one of its devices."""
from ipaddress import IPv4Address, IPv6Address, ip_address, ip_network

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.device import Device
from app.models.dhcp_lease import DhcpLease
from app.models.external_ip import ExternalIpAddress
from app.models.ip_reservation import IpReservation
from app.models.subnet import Subnet
from app.models.topology_group import TopologyGroup
from app.schemas.firewall_event import AddressInfo, AddressNetwork
from app.services import geo

LIMITED_BROADCAST = IPv4Address("255.255.255.255")


def _networks(db: Session) -> list[tuple]:
    """Known ranges, smallest first. A VLAN comes before an IPAM subnet of the same size."""
    found = []
    groups = db.execute(
        select(TopologyGroup.id, TopologyGroup.name, TopologyGroup.display_name, TopologyGroup.color, TopologyGroup.ip_range)
        .where(TopologyGroup.kind != "cloud", TopologyGroup.ip_range.isnot(None))
    )
    for group in groups:
        found.append((group.ip_range, AddressNetwork(name=group.display_name or group.name, key=group.name, color=group.color, group_id=group.id)))
    for name, cidr in db.execute(select(Subnet.name, Subnet.cidr)):
        found.append((cidr, AddressNetwork(name=name, key=name)))
    parsed = []
    for cidr, network in found:
        try:
            parsed.append((ip_network(cidr.strip(), strict=False), network))
        except ValueError:
            continue
    return sorted(parsed, key=lambda item: -item[0].prefixlen)


def _names(db: Session, ips: list[str]) -> dict[str, dict]:
    """The best name for each address: DHCP lease, then IP reservation, then public address."""
    names: dict[str, dict] = {}
    public = select(ExternalIpAddress.ip_address, ExternalIpAddress.label, Device.display_name, Device.hostname).outerjoin(
        Device, Device.id == ExternalIpAddress.device_id
    )
    for ip, label, display_name, hostname in db.execute(public.where(ExternalIpAddress.ip_address.in_(ips))):
        if name := label or display_name or hostname:
            names[ip] = {"name": name, "source": "public"}
    reservations = select(IpReservation.ip_address, IpReservation.label, IpReservation.mac_address)
    for ip, label, mac in db.execute(reservations.where(IpReservation.ip_address.in_(ips))):
        names[ip] = {"name": label, "source": "reservation", "mac_address": mac}
    leases = select(DhcpLease.ip_address, DhcpLease.hostname, DhcpLease.mac_address).where(DhcpLease.is_active.is_(True))
    for ip, hostname, mac in db.execute(leases.where(DhcpLease.ip_address.in_(ips)).order_by(DhcpLease.imported_at, DhcpLease.id)):
        if hostname:
            names[ip] = {"name": hostname, "source": "dhcp", "mac_address": mac}
    return names


def _kind(address: IPv4Address | IPv6Address, network) -> str:
    if address.is_unspecified:
        return "unspecified"
    if address.is_multicast:
        return "multicast"
    if address == LIMITED_BROADCAST:
        return "broadcast"
    if network is not None and address.version == 4 and network.prefixlen < 31 and address == network.broadcast_address:
        return "broadcast"
    if address.is_loopback:
        return "loopback"
    if address.is_link_local:
        return "link_local"
    return "internet" if network is None and address.is_global else "unknown"


def describe_addresses(db: Session, values: list[str]) -> list[AddressInfo]:
    parsed = {}
    for value in values:
        try:
            address = ip_address(value.strip())
        except ValueError:
            continue
        parsed[value] = (address.ipv4_mapped or address) if isinstance(address, IPv6Address) else address
    if not parsed:
        return []
    networks = _networks(db)
    names = _names(db, sorted({str(address) for address in parsed.values()}))
    result = []
    for value, address in parsed.items():
        network, info = next(((net, info) for net, info in networks if address in net), (None, None))
        name = names.get(str(address))
        kind = "named" if name else _kind(address, network)
        country = geo.country(str(address)) if kind == "internet" else None
        result.append(AddressInfo(
            ip=value, kind=kind, network=info, country=country.name.removeprefix("the ") if country else None, **(name or {}),
        ))
    return result
