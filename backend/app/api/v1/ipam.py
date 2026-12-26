from __future__ import annotations

import ipaddress
import json
from bisect import bisect_left, bisect_right
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_ipam_write
from app.api.references import require_reference
from app.db.limits import fit
from app.db.session import get_db
from app.models.device import Device
from app.models.dhcp_lease import DhcpLease
from app.models.cloud import (
    BUILT_IN_CLOUD_ASSET_TYPE_VALUES,
    BUILT_IN_CLOUD_ASSET_TYPES,
    CloudAsset,
    CloudAssetType,
    CloudProvider,
    normalize_cloud_asset_type_value,
)
from app.models.external_ip import ExternalIpAddress, ExternalProviderAccount, ExternalLocation
from app.models.site import Site
from app.models.system_setting import SystemSetting
from app.schemas.ipam import CloudAssetTypeCreate, CloudAssetTypeOut, ExternalAccountCreate, ExternalAccountOut, ExternalLocationCreate, ExternalLocationOut
from app.models.ip_reservation import IpReservation
from app.models.subnet import Subnet
from app.models.user import User
from app.models.topology_group import TopologyGroup
from app.schemas.ipam import (
    ConflictEntry,
    DhcpImportRequest,
    DhcpLeaseOut,
    IpAddressEntry,
    IpamSummary,
    IpReservationCreate,
    IpReservationOut,
    IpReservationUpdate,
    SubnetCreate,
    SubnetOut,
    SubnetUpdate,
    VlanImportRequest,
    VlanSuggestion,
    ExternalIpAddressCreate,
    ExternalIpAddressOut,
    ExternalIpAddressUpdate,
    ExternalIpSummary,
    ExternalMigrationReport,
    CloudProviderOut,
    SavedCloudAssetOut,
    SavedCloudAssetCreate,
    SavedCloudAssetUpdate,
    ExternalIpDeviceOut,
)
from app.services.external_addresses import (
    AddressInputError,
    parse_address_input,
)
from app.services.ipam.dhcp_parser import auto_parse
from app.services.discovery.scheduled import normalize_mac
from app.services.ipam.subnet_utils import detect_conflicts, enumerate_addresses

router = APIRouter(prefix="/ipam", tags=["ipam"])

@dataclass(frozen=True)
class _IpIndex:
    ips: frozenset
    v4: tuple[int, ...]
    v6: tuple[int, ...]


@dataclass(frozen=True)
class _IpamIndexes:
    devices: _IpIndex
    dhcp: _IpIndex
    reservations: _IpIndex
    used: _IpIndex


@dataclass(frozen=True)
class _SubnetStats:
    total_hosts: int
    used: int
    free: int
    utilization: float
    device_count: int
    dhcp_count: int
    reservation_count: int


# ── helpers ──────────────────────────────────────────────────────────────────

def _device_ips(db: Session) -> set[str]:
    return set(db.scalars(select(Device.ip_address)).all())


def _dhcp_ips(db: Session) -> set[str]:
    return set(db.scalars(select(DhcpLease.ip_address).where(DhcpLease.is_active == True)).all())  # noqa: E712


def _reserved_ips(db: Session) -> set[str]:
    return set(db.scalars(select(IpReservation.ip_address)).all())


def _external_ips(db: Session) -> set[str]:
    return set(db.scalars(select(ExternalIpAddress.ip_address)).all())


def _parse_ip_set(ips: set[str]) -> frozenset:
    result = set()
    for ip in ips:
        try:
            result.add(ipaddress.ip_address(ip))
        except (TypeError, ValueError):
            pass
    return frozenset(result)


def _build_ip_index(ips: set[str] | frozenset) -> _IpIndex:
    parsed = ips if isinstance(ips, frozenset) else _parse_ip_set(ips)
    return _IpIndex(
        ips=parsed,
        v4=tuple(sorted(int(ip) for ip in parsed if ip.version == 4)),
        v6=tuple(sorted(int(ip) for ip in parsed if ip.version == 6)),
    )


def _build_ipam_indexes(device_ips: set[str], dhcp_ips: set[str], reserved_ips: set[str]) -> _IpamIndexes:
    device_index = _build_ip_index(device_ips)
    dhcp_index = _build_ip_index(dhcp_ips)
    reservation_index = _build_ip_index(reserved_ips)
    return _IpamIndexes(
        devices=device_index,
        dhcp=dhcp_index,
        reservations=reservation_index,
        used=_build_ip_index(device_index.ips | dhcp_index.ips | reservation_index.ips),
    )


def _count_index_in_usable_range(index: _IpIndex, net: ipaddress.IPv4Network | ipaddress.IPv6Network) -> int:
    start = int(net.network_address) + 1
    end = int(net.broadcast_address) - 1
    if end < start:
        return 0
    values = index.v4 if net.version == 4 else index.v6
    return bisect_right(values, end) - bisect_left(values, start)


def _subnet_stats_from_indexes(subnet: Subnet, indexes: _IpamIndexes) -> _SubnetStats:
    try:
        net = ipaddress.ip_network(subnet.cidr, strict=False)
    except ValueError:
        return _SubnetStats(0, 0, 0, 0.0, 0, 0, 0)

    total = max(net.num_addresses - 2, 0)
    used = _count_index_in_usable_range(indexes.used, net)
    if subnet.gateway:
        try:
            gateway = ipaddress.ip_address(subnet.gateway)
        except ValueError:
            gateway = None
        if (
            gateway is not None
            and gateway.version == net.version
            and gateway in net
            and gateway not in (net.network_address, net.broadcast_address)
            and gateway not in indexes.used.ips
        ):
            used += 1

    return _SubnetStats(
        total_hosts=total,
        used=used,
        free=total - used,
        utilization=used / total if total > 0 else 0.0,
        device_count=_count_index_in_usable_range(indexes.devices, net),
        dhcp_count=_count_index_in_usable_range(indexes.dhcp, net),
        reservation_count=_count_index_in_usable_range(indexes.reservations, net),
    )


def _enrich_subnet(
    subnet: Subnet,
    device_ips: set[str],
    dhcp_ips: set[str],
    reserved_ips: set[str] | None = None,
    _parsed_device: frozenset | None = None,
    _parsed_dhcp: frozenset | None = None,
    _parsed_res: frozenset | None = None,
    _indexes: _IpamIndexes | None = None,
) -> SubnetOut:
    out = SubnetOut.model_validate(subnet)
    if _indexes is None:
        _indexes = _build_ipam_indexes(device_ips, dhcp_ips, reserved_ips or set())
    stats = _subnet_stats_from_indexes(subnet, _indexes)
    out.total_hosts = stats.total_hosts
    out.used = stats.used
    out.free = stats.free
    out.utilization = stats.utilization
    out.device_count = stats.device_count
    out.dhcp_count = stats.dhcp_count
    out.reservation_count = stats.reservation_count
    return out


def _is_valid_cidr(cidr: str) -> bool:
    try:
        ipaddress.ip_network(cidr, strict=False)
        return True
    except ValueError:
        return False


def _validate_dhcp_range(cidr: str, start: str | None, end: str | None) -> None:
    if not start and not end:
        return
    if not start or not end:
        raise HTTPException(status_code=422, detail="DHCP range requires both start and end IPs")
    try:
        net = ipaddress.ip_network(cidr, strict=False)
        start_ip = ipaddress.ip_address(start)
        end_ip = ipaddress.ip_address(end)
    except ValueError:
        raise HTTPException(status_code=422, detail="Invalid DHCP range")
    if start_ip.version != net.version or end_ip.version != net.version:
        raise HTTPException(status_code=422, detail="DHCP range IP version must match subnet")
    if start_ip not in net or end_ip not in net:
        raise HTTPException(status_code=422, detail="DHCP range must be inside the subnet")
    if int(start_ip) > int(end_ip):
        raise HTTPException(status_code=422, detail="DHCP range start must be before the end")


def _in_dhcp_range(ip: str, start: str | None, end: str | None) -> bool:
    if not start or not end:
        return False
    try:
        value = ipaddress.ip_address(ip)
        return int(ipaddress.ip_address(start)) <= int(value) <= int(ipaddress.ip_address(end))
    except ValueError:
        return False


def _as_utc(value: datetime | None) -> datetime | None:
    """SQLite drops tzinfo on read; re-stamp UTC before serialization (GitHub #33)."""
    if value is None:
        return None
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def _cloud_provider_out(provider: CloudProvider | None) -> CloudProviderOut | None:
    if provider is None:
        return None
    try:
        aliases = json.loads(provider.aliases) if provider.aliases else []
    except (TypeError, ValueError):
        aliases = []
    return CloudProviderOut(
        id=provider.id, key=provider.key, name=provider.name,
        aliases=aliases if isinstance(aliases, list) else [],
        icon=provider.icon or "cloud", icon_data=provider.icon_data, builtin=bool(provider.builtin),
    )


def _devices_by_id(db: Session, rows: list[ExternalIpAddress]) -> dict[int, Device]:
    """One `IN` query for every row's device, instead of one `db.get()` per row."""
    device_ids = {row.device_id for row in rows if row.device_id is not None}
    if not device_ids:
        return {}
    return {
        device.id: device
        for device in db.scalars(select(Device).where(Device.id.in_(device_ids))).all()
    }


def _address_out(row: ExternalIpAddress, device: Device | None = None) -> ExternalIpAddressOut:
    return ExternalIpAddressOut(
        id=row.id, ip_address=row.ip_address,
        location_id=row.location_id, device_id=row.device_id,
        device=ExternalIpDeviceOut.model_validate(device) if device is not None else None,
        status=row.status, label=row.label, url=row.url, owner=row.owner,
        tags=row.tags, notes=row.notes,
        created_at=_as_utc(row.created_at), updated_at=_as_utc(row.updated_at),
    )


def _resolve_provider(db: Session, provider_id: int | None) -> CloudProvider | None:
    if provider_id is None:
        return None
    provider = db.get(CloudProvider, provider_id)
    if provider is None:
        raise HTTPException(status_code=404, detail="Cloud provider not found")
    return provider


# ── summary ──────────────────────────────────────────────────────────────────

@router.get("/summary", response_model=IpamSummary)
def ipam_summary(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> IpamSummary:
    subnets = db.scalars(select(Subnet)).all()
    devices = db.execute(select(Device.id, Device.ip_address, Device.display_name, Device.hostname)).all()
    device_ips = {row.ip_address for row in devices}
    dhcp_ips = _dhcp_ips(db)
    res_ips = _reserved_ips(db)
    indexes = _build_ipam_indexes(device_ips, dhcp_ips, res_ips)

    total_hosts = used = free = 0
    for s in subnets:
        stats = _subnet_stats_from_indexes(s, indexes)
        total_hosts += stats.total_hosts
        used += stats.used
        free += stats.free

    subnet_rows = [(s.id, s.cidr, s.name) for s in subnets]
    device_rows = [(row.id, row.ip_address, row.display_name or row.hostname or row.ip_address) for row in devices]
    res_rows = db.execute(select(IpReservation.ip_address, IpReservation.label)).all()
    reservation_list = [(row.ip_address, row.label) for row in res_rows]
    conflicts = detect_conflicts(
        subnet_rows, device_rows, dhcp_ips=dhcp_ips, reservations=reservation_list, external_ips=_external_ips(db)
    )

    dhcp_count = db.scalar(select(func.count()).select_from(DhcpLease)) or 0
    reservation_count = db.scalar(select(func.count()).select_from(IpReservation)) or 0

    return IpamSummary(
        subnet_count=len(subnets),
        total_hosts=total_hosts,
        used=used,
        free=free,
        utilization=used / total_hosts if total_hosts > 0 else 0.0,
        conflict_count=len(conflicts),
        dhcp_lease_count=dhcp_count,
        reservation_count=reservation_count,
    )


# ── subnets ──────────────────────────────────────────────────────────────────

@router.get("/subnets", response_model=list[SubnetOut])
def list_subnets(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[SubnetOut]:
    subnets = db.scalars(select(Subnet).order_by(Subnet.name)).all()
    device_ips = _device_ips(db)
    dhcp_ips = _dhcp_ips(db)
    res_ips = _reserved_ips(db)
    indexes = _build_ipam_indexes(device_ips, dhcp_ips, res_ips)
    return [_enrich_subnet(s, device_ips, dhcp_ips, res_ips, _indexes=indexes) for s in subnets]


@router.post("/subnets", response_model=SubnetOut, status_code=201)
def create_subnet(
    payload: SubnetCreate,
    current_user: Annotated[User, Depends(require_ipam_write)],
    db: Annotated[Session, Depends(get_db)],
) -> SubnetOut:
    try:
        ipaddress.ip_network(payload.cidr, strict=False)
    except ValueError:
        raise HTTPException(status_code=422, detail=f"Invalid CIDR: {payload.cidr}")
    _validate_dhcp_range(payload.cidr, payload.dhcp_start, payload.dhcp_end)
    existing = db.scalar(select(Subnet).where(Subnet.cidr == payload.cidr))
    if existing:
        raise HTTPException(status_code=409, detail="A subnet with this CIDR already exists")
    require_reference(db, Site, payload.site_id, "Site")
    subnet = Subnet(**payload.model_dump())
    db.add(subnet)
    db.commit()
    db.refresh(subnet)
    return _enrich_subnet(subnet, _device_ips(db), _dhcp_ips(db), _reserved_ips(db))


@router.patch("/subnets/{subnet_id}", response_model=SubnetOut)
def update_subnet(
    subnet_id: int,
    payload: SubnetUpdate,
    current_user: Annotated[User, Depends(require_ipam_write)],
    db: Annotated[Session, Depends(get_db)],
) -> SubnetOut:
    subnet = db.get(Subnet, subnet_id)
    if not subnet:
        raise HTTPException(status_code=404, detail="Subnet not found")
    proposed = payload.model_dump(exclude_unset=True)
    require_reference(db, Site, proposed.get("site_id"), "Site", current=subnet.site_id)
    next_cidr = proposed.get("cidr", subnet.cidr)
    next_dhcp_start = proposed.get("dhcp_start", subnet.dhcp_start)
    next_dhcp_end = proposed.get("dhcp_end", subnet.dhcp_end)
    if next_cidr is not None:
        try:
            ipaddress.ip_network(next_cidr, strict=False)
        except ValueError:
            raise HTTPException(status_code=422, detail=f"Invalid CIDR: {next_cidr}")
        _validate_dhcp_range(next_cidr, next_dhcp_start, next_dhcp_end)
    for field, val in proposed.items():
        setattr(subnet, field, val)
    subnet.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(subnet)
    return _enrich_subnet(subnet, _device_ips(db), _dhcp_ips(db), _reserved_ips(db))


@router.delete("/subnets/{subnet_id}", status_code=204, response_model=None)
def delete_subnet(
    subnet_id: int,
    current_user: Annotated[User, Depends(require_ipam_write)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    subnet = db.get(Subnet, subnet_id)
    if not subnet:
        raise HTTPException(status_code=404, detail="Subnet not found")
    db.execute(update(IpReservation).where(IpReservation.subnet_id == subnet_id).values(subnet_id=None))
    db.delete(subnet)
    db.commit()


@router.get("/subnets/{subnet_id}/addresses", response_model=list[IpAddressEntry])
def subnet_addresses(
    subnet_id: int,
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[IpAddressEntry]:
    subnet = db.get(Subnet, subnet_id)
    if not subnet:
        raise HTTPException(status_code=404, detail="Subnet not found")

    devices = db.execute(select(Device.ip_address, Device.display_name, Device.hostname, Device.mac_address, Device.vendor)).all()
    device_map = {row.ip_address: row.display_name or row.hostname or row.ip_address for row in devices}
    device_display: dict[str, str | None] = {row.ip_address: row.display_name for row in devices}
    device_hostname: dict[str, str | None] = {row.ip_address: row.hostname for row in devices}
    device_by_mac: dict[str, str | None] = {}
    for row in devices:
        norm = normalize_mac(row.mac_address)
        if norm:
            device_by_mac[norm] = row.display_name or row.hostname
    device_mac: dict[str, str | None] = {row.ip_address: row.mac_address for row in devices}
    device_vendor: dict[str, str | None] = {row.ip_address: row.vendor for row in devices}
    leases = db.execute(select(DhcpLease.ip_address, DhcpLease.hostname, DhcpLease.mac_address).where(DhcpLease.is_active == True)).all()  # noqa: E712
    dhcp_map = {row.ip_address: row.hostname or "" for row in leases}
    dhcp_mac: dict[str, str | None] = {row.ip_address: row.mac_address for row in leases}
    reservations = db.execute(select(IpReservation.ip_address, IpReservation.label, IpReservation.mac_address)).all()
    reservation_map = {row.ip_address: row.label for row in reservations}
    reservation_mac: dict[str, str | None] = {row.ip_address: row.mac_address for row in reservations}

    entries = enumerate_addresses(subnet.cidr, device_map, dhcp_map, subnet.gateway, reservation_map=reservation_map)

    def _entry_display_name(entry) -> str | None:
        if entry.kind == "device":
            return device_display.get(entry.ip) or device_hostname.get(entry.ip)
        if entry.kind == "dhcp":
            lease_mac = dhcp_mac.get(entry.ip)
            if lease_mac:
                matched = device_by_mac.get(normalize_mac(lease_mac) or "")
                if matched:
                    return matched
            return entry.label or None
        if entry.kind in {"reserved", "gateway"}:
            return entry.label
        return None

    return [
        IpAddressEntry(
            ip=e.ip,
            kind=e.kind,
            label=e.label,
            display_name=_entry_display_name(e),
            dhcp_range=_in_dhcp_range(e.ip, subnet.dhcp_start, subnet.dhcp_end),
            mac_address=(
                device_mac.get(e.ip) if e.kind == "device"
                else dhcp_mac.get(e.ip) if e.kind == "dhcp"
                else reservation_mac.get(e.ip) if e.kind == "reserved"
                else None
            ),
            vendor=device_vendor.get(e.ip) if e.kind == "device" else None,
        )
        for e in entries
    ]


@router.get("/subnets/{subnet_id}/next-available", response_model=dict)
def next_available_ip(
    subnet_id: int,
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict:
    subnet = db.get(Subnet, subnet_id)
    if not subnet:
        raise HTTPException(status_code=404, detail="Subnet not found")
    try:
        net = ipaddress.ip_network(subnet.cidr, strict=False)
    except ValueError:
        raise HTTPException(status_code=422, detail=f"Invalid subnet CIDR: {subnet.cidr}")

    used = _parse_ip_set(_device_ips(db) | _dhcp_ips(db) | _reserved_ips(db))
    gateway = None
    if subnet.gateway:
        try:
            gateway = ipaddress.ip_address(subnet.gateway)
        except ValueError:
            gateway = None
    dhcp_bounds: tuple[int, int] | None = None
    if subnet.dhcp_start and subnet.dhcp_end:
        try:
            dhcp_bounds = (int(ipaddress.ip_address(subnet.dhcp_start)), int(ipaddress.ip_address(subnet.dhcp_end)))
        except ValueError:
            dhcp_bounds = None

    # ponytail: linear scan capped at 65536 hosts — the first free IP is almost
    # always near the start; a full bitmap only matters for pathological /8s.
    for index, candidate in enumerate(net.hosts()):
        if index >= 65536:
            break
        if candidate in used or candidate == gateway:
            continue
        if dhcp_bounds and dhcp_bounds[0] <= int(candidate) <= dhcp_bounds[1]:
            continue
        return {"ip": str(candidate)}
    raise HTTPException(status_code=409, detail="No free IP available in this subnet (outside the DHCP pool)")


# ── VLAN import ──────────────────────────────────────────────────────────────

@router.get("/vlan-suggestions", response_model=list[VlanSuggestion])
def vlan_suggestions(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[VlanSuggestion]:
    import ipaddress
    groups = db.scalars(
        select(TopologyGroup).where(
            TopologyGroup.kind != "cloud",
            TopologyGroup.ip_range.isnot(None),
            TopologyGroup.ip_range != "",
        )
    ).all()

    existing_cidrs = {
        str(ipaddress.ip_network(s.cidr, strict=False))
        for s in db.scalars(select(Subnet)).all()
        if _is_valid_cidr(s.cidr)
    }

    result = []
    for g in groups:
        if not g.ip_range or not g.ip_range.strip():
            continue
        try:
            normalized = str(ipaddress.ip_network(g.ip_range.strip(), strict=False))
        except ValueError:
            continue
        result.append(VlanSuggestion(
            id=g.id,
            name=g.name,
            display_name=g.display_name,
            vlan_id=g.vlan_id,
            ip_range=g.ip_range,
            gateway=g.gateway,
            dns_servers=g.dns_servers,
            already_imported=normalized in existing_cidrs,
        ))
    return result


@router.post("/subnets/import-from-vlans", response_model=dict)
def import_subnets_from_vlans(
    payload: VlanImportRequest,
    current_user: Annotated[User, Depends(require_ipam_write)],
    db: Annotated[Session, Depends(get_db)],
) -> dict:
    import ipaddress

    existing_cidrs = {
        str(ipaddress.ip_network(s.cidr, strict=False))
        for s in db.scalars(select(Subnet)).all()
        if _is_valid_cidr(s.cidr)
    }

    now = datetime.now(timezone.utc)
    imported = 0
    for group_id in payload.group_ids:
        group = db.get(TopologyGroup, group_id)
        if not group or group.kind == "cloud" or not group.ip_range:
            continue
        try:
            normalized = str(ipaddress.ip_network(group.ip_range.strip(), strict=False))
        except ValueError:
            continue
        if normalized in existing_cidrs:
            continue
        db.add(Subnet(
            name=group.display_name or group.name,
	            cidr=normalized,
	            vlan_id=group.vlan_id,
	            gateway=group.gateway,
	            dhcp_start=group.dhcp_start,
	            dhcp_end=group.dhcp_end,
	            dns_servers=group.dns_servers,
            created_at=now,
            updated_at=now,
        ))
        existing_cidrs.add(normalized)
        imported += 1
    db.commit()
    return {"imported": imported}


# ── IP reservations ───────────────────────────────────────────────────────────

@router.get("/reservations", response_model=list[IpReservationOut])
def list_reservations(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[IpReservationOut]:
    return list(db.scalars(select(IpReservation).order_by(IpReservation.ip_address)).all())


@router.delete("/reservations/expired", response_model=dict)
def delete_expired_reservations(
    current_user: Annotated[User, Depends(require_ipam_write)],
    db: Annotated[Session, Depends(get_db)],
) -> dict:
    now = datetime.now(timezone.utc)
    expired = db.scalars(
        select(IpReservation).where(IpReservation.expires_at.isnot(None), IpReservation.expires_at < now)
    ).all()
    for reservation in expired:
        db.delete(reservation)
    db.commit()
    return {"deleted": len(expired)}


@router.post("/reservations", response_model=IpReservationOut, status_code=201)
def create_reservation(
    payload: IpReservationCreate,
    current_user: Annotated[User, Depends(require_ipam_write)],
    db: Annotated[Session, Depends(get_db)],
) -> IpReservationOut:
    import ipaddress
    try:
        ipaddress.ip_address(payload.ip_address)
    except ValueError:
        raise HTTPException(status_code=422, detail=f"Invalid IP address: {payload.ip_address}")
    existing = db.scalar(select(IpReservation).where(IpReservation.ip_address == payload.ip_address))
    if existing:
        raise HTTPException(status_code=409, detail="This IP address is already reserved")
    require_reference(db, Subnet, payload.subnet_id, "Subnet")
    now = datetime.now(timezone.utc)
    reservation = IpReservation(
        **payload.model_dump(),
        reserved_by=current_user.username,
        created_at=now,
        updated_at=now,
    )
    db.add(reservation)
    db.commit()
    db.refresh(reservation)
    return IpReservationOut.model_validate(reservation)


@router.patch("/reservations/{reservation_id}", response_model=IpReservationOut)
def update_reservation(
    reservation_id: int,
    payload: IpReservationUpdate,
    current_user: Annotated[User, Depends(require_ipam_write)],
    db: Annotated[Session, Depends(get_db)],
) -> IpReservationOut:
    reservation = db.get(IpReservation, reservation_id)
    if not reservation:
        raise HTTPException(status_code=404, detail="Reservation not found")
    updates = payload.model_dump(exclude_unset=True)
    require_reference(db, Subnet, updates.get("subnet_id"), "Subnet", current=reservation.subnet_id)
    if "expires_at" in updates and updates["expires_at"] != reservation.expires_at:
        reservation.reminder_sent_at = None
    for field, val in updates.items():
        setattr(reservation, field, val)
    reservation.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(reservation)
    return IpReservationOut.model_validate(reservation)


@router.delete("/reservations/{reservation_id}", status_code=204, response_model=None)
def delete_reservation(
    reservation_id: int,
    current_user: Annotated[User, Depends(require_ipam_write)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    reservation = db.get(IpReservation, reservation_id)
    if not reservation:
        raise HTTPException(status_code=404, detail="Reservation not found")
    db.delete(reservation)
    db.commit()


# ── conflicts ─────────────────────────────────────────────────────────────────

@router.get("/conflicts", response_model=list[ConflictEntry])
def list_conflicts(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[ConflictEntry]:
    subnets = db.scalars(select(Subnet)).all()
    devices = db.execute(select(Device.id, Device.ip_address, Device.display_name, Device.hostname)).all()
    dhcp_ips_set = _dhcp_ips(db)
    res_rows = db.execute(select(IpReservation.ip_address, IpReservation.label)).all()
    subnet_rows = [(s.id, s.cidr, s.name) for s in subnets]
    device_rows = [(row.id, row.ip_address, row.display_name or row.hostname or row.ip_address) for row in devices]
    reservation_list = [(row.ip_address, row.label) for row in res_rows]
    conflicts = detect_conflicts(
        subnet_rows, device_rows, dhcp_ips=dhcp_ips_set, reservations=reservation_list, external_ips=_external_ips(db)
    )
    return [ConflictEntry(**c) for c in conflicts]


# ── DHCP leases ───────────────────────────────────────────────────────────────

@router.get("/dhcp-leases", response_model=list[DhcpLeaseOut])
def list_dhcp_leases(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[DhcpLeaseOut]:
    return list(db.scalars(select(DhcpLease).order_by(DhcpLease.ip_address)).all())


@router.post("/dhcp-leases/import", response_model=dict)
def import_dhcp_leases(
    payload: DhcpImportRequest,
    current_user: Annotated[User, Depends(require_ipam_write)],
    db: Annotated[Session, Depends(get_db)],
) -> dict:
    parsed = auto_parse(payload.content)
    if not parsed:
        raise HTTPException(status_code=422, detail="Could not parse lease file. Supported formats: ISC dhcpd, dnsmasq.")

    now = datetime.now(timezone.utc)
    existing_map = {row.ip_address: row for row in db.scalars(select(DhcpLease)).all()}
    imported = 0
    for entry in parsed:
        entry = {name: fit(DhcpLease, name, value) for name, value in entry.items()}
        existing = existing_map.get(entry["ip_address"])
        if existing:
            for k, v in entry.items():
                setattr(existing, k, v)
            existing.imported_at = now
        else:
            db.add(DhcpLease(**entry, source="import", imported_at=now))
            imported += 1
    db.commit()
    return {"imported": imported, "total": len(parsed)}


@router.delete("/dhcp-leases", status_code=204, response_model=None)
def clear_dhcp_leases(
    current_user: Annotated[User, Depends(require_ipam_write)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    db.execute(delete(DhcpLease))
    db.commit()


# ── cloud providers ─────────────────────────────────────────────────────────

@router.get("/external/providers", response_model=list[CloudProviderOut])
def list_cloud_providers_for_ipam(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[CloudProviderOut]:
    rows = db.scalars(select(CloudProvider).order_by(CloudProvider.name)).all()
    return [_cloud_provider_out(row) for row in rows]


# ── external IP summary ─────────────────────────────────────────────────────

@router.get("/external/summary", response_model=ExternalIpSummary)
def external_ip_summary(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> ExternalIpSummary:
    """Counts against the flat address register (`ExternalIpAddress`)."""
    addresses = list(db.scalars(select(ExternalIpAddress)).all())
    return ExternalIpSummary(
        total=len(addresses),
        in_use=sum(1 for row in addresses if row.status == "in_use"),
        reserved=sum(1 for row in addresses if row.status == "reserved"),
        free=sum(1 for row in addresses if row.status == "available"),
    )


# ── external IP addresses (flat register) ──────────────────────────────────

@router.get("/external/addresses", response_model=list[ExternalIpAddressOut])
def list_external_addresses(
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    status: str | None = Query(default=None),
    location_id: int | None = Query(default=None),
):
    query = db.query(ExternalIpAddress)
    if status:
        query = query.filter(ExternalIpAddress.status == status)
    if location_id is not None:
        query = query.filter(ExternalIpAddress.location_id == location_id)
    rows = query.all()
    devices = _devices_by_id(db, rows)
    return [_address_out(row, devices.get(row.device_id)) for row in rows]


@router.post("/external/addresses", response_model=list[ExternalIpAddressOut], status_code=201)
def create_external_addresses(
    payload: ExternalIpAddressCreate,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(require_ipam_write)],
):
    try:
        addresses = parse_address_input(payload.ip_address)
    except AddressInputError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    _require_location(db, payload.location_id)
    if len(addresses) == 1:
        require_reference(db, Device, payload.device_id, "Device")

    existing = set(db.scalars(
        select(ExternalIpAddress.ip_address).where(ExternalIpAddress.ip_address.in_(addresses))
    ).all())
    if existing and not payload.skip_existing:
        clash = next(address for address in addresses if address in existing)
        raise HTTPException(status_code=409, detail=f"{clash} is already tracked")

    # Decide single-address metadata from the requested shape, not the number
    # remaining after overlap removal. Existing rows are never updated/recreated.
    single = len(addresses) == 1
    addresses = [address for address in addresses if address not in existing]
    if not addresses:
        return []
    rows = [
        ExternalIpAddress(
            ip_address=address,
            location_id=payload.location_id,
            device_id=payload.device_id if single else None,
            status=payload.status,
            label=payload.label if single else None,
            url=payload.url if single else None,
            owner=payload.owner if single else None,
            tags=payload.tags,
            notes=payload.notes,
        )
        for address in addresses
    ]
    db.add_all(rows)
    try:
        db.commit()
    except IntegrityError as exc:
        # A concurrent request may have claimed an address after the read.
        # Roll back the entire batch and let the operator retry safely.
        db.rollback()
        raise HTTPException(status_code=409, detail="An address was added by another request. Retry to refresh the range.") from exc
    for row in rows:
        db.refresh(row)
    devices = _devices_by_id(db, rows)
    return [_address_out(row, devices.get(row.device_id)) for row in rows]


@router.patch("/external/addresses/{address_id}", response_model=ExternalIpAddressOut)
def update_external_address(
    address_id: int,
    payload: ExternalIpAddressUpdate,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(require_ipam_write)],
):
    row = db.get(ExternalIpAddress, address_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Address not found")
    new_ip_address: str | None = None
    fields = payload.model_dump(exclude_unset=True)
    if "location_id" in fields:
        _require_location(db, fields["location_id"])
    require_reference(db, Device, fields.get("device_id"), "Device", current=row.device_id)
    for field, value in fields.items():
        if field == "ip_address":
            if not value:
                raise HTTPException(status_code=422, detail="Enter a single address")
            try:
                expanded = parse_address_input(value)
            except AddressInputError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
            if len(expanded) != 1:
                raise HTTPException(status_code=422, detail="Enter a single address")
            value = expanded[0]
            new_ip_address = value
        setattr(row, field, value)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail=f"{new_ip_address} is already tracked")
    db.refresh(row)
    return _address_out(row, db.get(Device, row.device_id) if row.device_id else None)


@router.delete("/external/addresses/{address_id}", status_code=204, response_model=None)
def delete_external_address(
    address_id: int,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(require_ipam_write)],
):
    row = db.get(ExternalIpAddress, address_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Address not found")
    db.delete(row)
    db.commit()


# ── external IP migration report ────────────────────────────────────────────

@router.get("/external/migration-report", response_model=ExternalMigrationReport | None)
def external_migration_report(
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
):
    row = db.query(SystemSetting).filter(SystemSetting.key == "external_ip_migration_report").first()
    if row is None or not row.value:
        return None
    try:
        report = json.loads(row.value)
    except (TypeError, ValueError):
        return None
    if not isinstance(report, dict) or not (report.get("declined") or report.get("skipped")):
        return None
    try:
        return ExternalMigrationReport(**report)
    except (TypeError, ValidationError):
        return None


@router.delete("/external/migration-report", status_code=204, response_model=None)
def dismiss_external_migration_report(
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(require_ipam_write)],
):
    db.query(SystemSetting).filter(SystemSetting.key == "external_ip_migration_report").delete()
    db.commit()


# Explicit provider accounts and locations; legacy pool metadata remains preserved.
def _account_matches(account_id: int | None):
    """`account_id == NULL` is never true in SQL, so an accountless location would
    always look unique and could be created twice. Compare with IS NULL instead."""
    if account_id is None:
        return ExternalLocation.account_id.is_(None)
    return ExternalLocation.account_id == account_id


def _require_location(db: Session, location_id: int | None) -> None:
    """A nonexistent location id must not be persisted — that produces exactly the
    dangling state the delete guard exists to prevent."""
    if location_id is not None and db.get(ExternalLocation, location_id) is None:
        raise HTTPException(status_code=422, detail="External location not found")


def _location_fields(db: Session, location_id: int | None) -> dict:
    if location_id is None:
        return {}
    location = db.get(ExternalLocation, location_id)
    if location is None:
        raise HTTPException(status_code=404, detail="External location not found")
    account = db.get(ExternalProviderAccount, location.account_id)
    return {"provider_id": account.provider_id, "account": account.name or None, "region": location.region}


@router.get("/external/accounts", response_model=list[ExternalAccountOut])
def list_external_accounts(_user: Annotated[User, Depends(get_current_user)], db: Annotated[Session, Depends(get_db)]):
    return db.scalars(select(ExternalProviderAccount).order_by(ExternalProviderAccount.name)).all()


@router.post("/external/accounts", response_model=ExternalAccountOut, status_code=201)
def create_external_account(payload: ExternalAccountCreate, _user: Annotated[User, Depends(require_ipam_write)], db: Annotated[Session, Depends(get_db)]):
    _resolve_provider(db, payload.provider_id)
    name = payload.name.strip()
    existing = db.scalar(select(ExternalProviderAccount).where(ExternalProviderAccount.provider_id == payload.provider_id, ExternalProviderAccount.name == name))
    if existing:
        raise HTTPException(status_code=409, detail="This provider account already exists")
    row = ExternalProviderAccount(provider_id=payload.provider_id, name=name)
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


@router.put("/external/accounts/{account_id}", response_model=ExternalAccountOut)
def update_external_account(account_id: int, payload: ExternalAccountCreate, _user: Annotated[User, Depends(require_ipam_write)], db: Annotated[Session, Depends(get_db)]):
    row = db.get(ExternalProviderAccount, account_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Provider account not found")
    _resolve_provider(db, payload.provider_id)
    if db.scalar(select(ExternalProviderAccount.id).where(ExternalProviderAccount.id != account_id, ExternalProviderAccount.provider_id == payload.provider_id, ExternalProviderAccount.name == payload.name.strip())):
        raise HTTPException(status_code=409, detail="This provider account already exists")
    # The legacy pool/range/assignment tables are frozen as this release's rollback
    # path — present, untouched and unread. Renaming an account must not write to them.
    row.name, row.provider_id = payload.name.strip(), payload.provider_id
    db.commit()
    db.refresh(row)
    return row


@router.get("/external/locations", response_model=list[ExternalLocationOut])
def list_external_locations(_user: Annotated[User, Depends(get_current_user)], db: Annotated[Session, Depends(get_db)]):
    return db.scalars(select(ExternalLocation).order_by(ExternalLocation.name)).all()


@router.post("/external/locations", response_model=ExternalLocationOut, status_code=201)
def create_external_location(payload: ExternalLocationCreate, _user: Annotated[User, Depends(require_ipam_write)], db: Annotated[Session, Depends(get_db)]):
    if payload.account_id is not None and db.get(ExternalProviderAccount, payload.account_id) is None:
        raise HTTPException(status_code=404, detail="Provider account not found")
    if db.scalar(select(ExternalLocation.id).where(_account_matches(payload.account_id), ExternalLocation.name == payload.name)):
        raise HTTPException(status_code=409, detail="This location already exists in the account")
    row = ExternalLocation(**payload.model_dump())
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


@router.put("/external/locations/{location_id}", response_model=ExternalLocationOut)
def update_external_location(location_id: int, payload: ExternalLocationCreate, _user: Annotated[User, Depends(require_ipam_write)], db: Annotated[Session, Depends(get_db)]):
    row = db.get(ExternalLocation, location_id)
    account = db.get(ExternalProviderAccount, payload.account_id) if payload.account_id is not None else None
    if row is None or (payload.account_id is not None and account is None):
        raise HTTPException(status_code=404, detail="Location or provider account not found")
    if db.scalar(select(ExternalLocation.id).where(ExternalLocation.id != location_id, _account_matches(payload.account_id), ExternalLocation.name == payload.name)):
        raise HTTPException(status_code=409, detail="This location already exists in the account")
    row.account_id, row.name, row.region = payload.account_id, payload.name, payload.region
    # No pool sync: the legacy tables are frozen as the rollback snapshot (see
    # `update_external_account`).
    db.commit()
    db.refresh(row)
    return row


@router.delete("/external/locations/{location_id}", status_code=204)
def delete_external_location(location_id: int, _user: Annotated[User, Depends(require_ipam_write)], db: Annotated[Session, Depends(get_db)]):
    row = db.get(ExternalLocation, location_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Location not found")
    # Guard the live register, not the frozen legacy pool table: there is no
    # `PRAGMA foreign_keys=ON` in this app, so the model's ON DELETE SET NULL never
    # fires and a deleted location would leave its addresses pointing at nothing.
    if db.scalar(select(ExternalIpAddress.id).where(ExternalIpAddress.location_id == location_id)):
        raise HTTPException(status_code=409, detail="Move or remove this location's addresses first")
    db.delete(row)
    db.commit()


@router.delete("/external/accounts/{account_id}", status_code=204)
def delete_external_account(account_id: int, _user: Annotated[User, Depends(require_ipam_write)], db: Annotated[Session, Depends(get_db)]):
    row = db.get(ExternalProviderAccount, account_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Provider account not found")
    if db.scalar(select(ExternalLocation.id).where(ExternalLocation.account_id == account_id)):
        raise HTTPException(status_code=409, detail="Move or remove this account's locations first")
    # Guard the live register, not the frozen legacy pool table (see
    # `delete_external_location`): addresses reachable through this account's locations.
    if db.scalar(
        select(ExternalIpAddress.id)
        .join(ExternalLocation, ExternalIpAddress.location_id == ExternalLocation.id)
        .where(ExternalLocation.account_id == account_id)
    ):
        raise HTTPException(status_code=409, detail="Move or remove this account's addresses first")
    db.delete(row)
    db.commit()


@router.get("/external/assets", response_model=list[SavedCloudAssetOut])
def list_saved_cloud_assets(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[SavedCloudAssetOut]:
    """Keep pre-register resources visible without reactivating obsolete assignments.

    Reads do not create devices, enable monitoring or reinterpret current addresses.
    All authenticated Inventory readers can inspect this non-secret metadata.
    """
    rows = db.scalars(select(CloudAsset).order_by(CloudAsset.name, CloudAsset.id)).all()
    return [SavedCloudAssetOut.model_validate(row) for row in rows]


def _cloud_asset_types(db: Session) -> list[CloudAssetTypeOut]:
    custom = db.scalars(select(CloudAssetType).order_by(func.lower(CloudAssetType.label), CloudAssetType.id)).all()
    return [
        *(CloudAssetTypeOut(value=value, label=label, is_builtin=True) for value, label in BUILT_IN_CLOUD_ASSET_TYPES),
        *(CloudAssetTypeOut(id=row.id, value=row.value, label=row.label) for row in custom if row.value not in BUILT_IN_CLOUD_ASSET_TYPE_VALUES),
    ]


def _matching_cloud_asset_type(db: Session, label: str) -> CloudAssetTypeOut | None:
    value = normalize_cloud_asset_type_value(label)
    key = label.casefold()
    return next((row for row in _cloud_asset_types(db) if row.value == value or row.label.casefold() == key), None)


@router.get("/external/asset-types", response_model=list[CloudAssetTypeOut])
def list_cloud_asset_types(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[CloudAssetTypeOut]:
    return _cloud_asset_types(db)


@router.post("/external/asset-types", response_model=CloudAssetTypeOut, status_code=201)
def create_cloud_asset_type(
    payload: CloudAssetTypeCreate,
    response: Response,
    user: Annotated[User, Depends(require_ipam_write)],
    db: Annotated[Session, Depends(get_db)],
) -> CloudAssetTypeOut:
    """Add a custom type; a name matching an existing type returns that type instead."""
    existing = _matching_cloud_asset_type(db, payload.label)
    if existing is not None:
        response.status_code = 200
        return existing
    row = CloudAssetType(value=normalize_cloud_asset_type_value(payload.label), label=payload.label)
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        existing = _matching_cloud_asset_type(db, payload.label)
        if existing is None:
            raise
        response.status_code = 200
        return existing
    db.refresh(row)
    return CloudAssetTypeOut(id=row.id, value=row.value, label=row.label)


def _validate_cloud_asset_references(db: Session, fields: dict[str, object]) -> None:
    kind = fields.get("kind")
    if kind is not None and kind not in BUILT_IN_CLOUD_ASSET_TYPE_VALUES and db.scalar(
        select(CloudAssetType.id).where(CloudAssetType.value == kind)
    ) is None:
        raise HTTPException(status_code=422, detail="Choose a supported asset type")
    if fields.get("provider_id") is not None and db.get(CloudProvider, fields["provider_id"]) is None:
        raise HTTPException(status_code=404, detail="Provider not found")
    if fields.get("device_id") is not None and db.get(Device, fields["device_id"]) is None:
        raise HTTPException(status_code=404, detail="Device not found")


@router.post("/external/assets", response_model=SavedCloudAssetOut, status_code=201)
def create_saved_cloud_asset(
    payload: SavedCloudAssetCreate,
    user: Annotated[User, Depends(require_ipam_write)],
    db: Annotated[Session, Depends(get_db)],
) -> SavedCloudAssetOut:
    """Record a cloud resource with an optional link to an existing Inventory device."""
    fields = payload.model_dump()
    _validate_cloud_asset_references(db, fields)
    row = CloudAsset(**fields)
    db.add(row)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="An asset with this name already exists in this provider account") from exc
    db.refresh(row)
    return SavedCloudAssetOut.model_validate(row)


@router.patch("/external/assets/{asset_id}", response_model=SavedCloudAssetOut)
def update_saved_cloud_asset(
    asset_id: int,
    payload: SavedCloudAssetUpdate,
    user: Annotated[User, Depends(require_ipam_write)],
    db: Annotated[Session, Depends(get_db)],
) -> SavedCloudAssetOut:
    """Update retained resource metadata and its optional Inventory bridge only."""
    row = db.get(CloudAsset, asset_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Cloud asset not found")
    fields = payload.model_dump(exclude_unset=True)
    # Sparse updates preserve untouched legacy/dangling references.
    _validate_cloud_asset_references(db, fields)
    for field, value in fields.items():
        setattr(row, field, value)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="An asset with this name already exists in this provider account") from exc
    db.refresh(row)
    return SavedCloudAssetOut.model_validate(row)
