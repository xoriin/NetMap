from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy import delete, or_, select, update
from sqlalchemy.orm import Session

from app.db.limits import fit, fit_columns
from app.models.device import Device
from app.models.lldp import LldpNeighbour
from app.models.relationship import DeviceRelationship
from app.services.discovery.scheduled import normalize_mac
from app.services.snmp import SnmpClient, value_to_text

_WALK = {"max_rows": 8192, "max_wall_seconds": 45.0, "complete": True}

# LLDP-MIB OID bases
_REM_TABLE = (1, 0, 8802, 1, 1, 2, 1, 4, 1, 1)
_REM_MAN_ADDR_TABLE = (1, 0, 8802, 1, 1, 2, 1, 4, 2, 1)
_LOC_PORT_TABLE = (1, 0, 8802, 1, 1, 2, 1, 3, 7, 1)

# lldpRemTable column numbers
_COL_CHASSIS_ID_SUBTYPE = 4
_COL_CHASSIS_ID = 5
_COL_PORT_ID_SUBTYPE = 6
_COL_PORT_ID = 7
_COL_PORT_DESC = 8
_COL_SYS_NAME = 9

# lldpLocPortTable column numbers
_COL_LOC_PORT_ID = 3
_COL_LOC_PORT_DESC = 4

# lldpRemManAddrTable column numbers
_COL_MAN_ADDR_IF_ID = 4

# Chassis/port ID subtypes
_SUBTYPE_MAC = 4
_SUBTYPE_NETWORK_ADDR = 5

# Network address subtypes (within networkAddress value)
_ADDR_TYPE_IPV4 = 1


@dataclass
class _RemEntry:
    chassis_id_subtype: int = 0
    chassis_id_raw: bytes | None = None
    port_id_subtype: int = 0
    port_id_raw: bytes | None = None
    port_desc: str | None = None
    sys_name: str | None = None
    mgmt_addr: str | None = None  # filled from management address table


@dataclass
class LldpNeighbourData:
    local_port_index: int
    local_port_id: str | None
    local_port_desc: str | None
    remote_chassis_id: str
    remote_port_id: str | None
    remote_port_desc: str | None
    remote_sys_name: str | None
    remote_mgmt_addr: str | None


def _decode_chassis_id(subtype: int, raw: bytes | None) -> str | None:
    if raw is None:
        return None
    if subtype == _SUBTYPE_MAC and len(raw) == 6:
        return ":".join(f"{b:02X}" for b in raw)
    if subtype == _SUBTYPE_NETWORK_ADDR and len(raw) >= 5 and raw[0] == _ADDR_TYPE_IPV4:
        return ".".join(str(b) for b in raw[1:5])
    try:
        return raw.decode("utf-8", errors="replace").strip("\x00") or None
    except Exception:
        return raw.hex()


def _decode_port_id(subtype: int, raw: bytes | None) -> str | None:
    if raw is None:
        return None
    if subtype == 3 and len(raw) == 6:  # macAddress port ID
        return ":".join(f"{b:02X}" for b in raw)
    try:
        return raw.decode("utf-8", errors="replace").strip("\x00") or None
    except Exception:
        return raw.hex()


def walk_lldp_neighbours(
    host: str,
    community: str,
    *,
    port: int = 161,
    timeout_seconds: int = 5,
) -> list[LldpNeighbourData]:
    client = SnmpClient(host, community, port=port, timeout_seconds=timeout_seconds)

    # Walk lldpRemTable — indexed by (timeMark, localPortNum, remIndex)
    # OID suffix after base: (col, timeMark, localPortNum, remIndex)
    rem_rows: dict[tuple[int, int, int], _RemEntry] = {}
    for oid, value in client.walk(_REM_TABLE, **_WALK):
        suffix = oid[len(_REM_TABLE):]
        if len(suffix) != 4:
            continue
        col, time_mark, local_port, rem_idx = suffix
        key = (time_mark, local_port, rem_idx)
        entry = rem_rows.setdefault(key, _RemEntry())
        if col == _COL_CHASSIS_ID_SUBTYPE and isinstance(value, int):
            entry.chassis_id_subtype = value
        elif col == _COL_CHASSIS_ID and isinstance(value, bytes):
            entry.chassis_id_raw = value
        elif col == _COL_PORT_ID_SUBTYPE and isinstance(value, int):
            entry.port_id_subtype = value
        elif col == _COL_PORT_ID and isinstance(value, bytes):
            entry.port_id_raw = value
        elif col == _COL_PORT_DESC:
            entry.port_desc = value_to_text(value)
        elif col == _COL_SYS_NAME:
            entry.sys_name = value_to_text(value)

    # Walk lldpRemManAddrTable — address encoded in OID suffix
    # suffix after base: (col, timeMark, localPortNum, remIndex, addrSubtype, addrLen, addr octets…)
    for oid, _value in client.walk(_REM_MAN_ADDR_TABLE, **_WALK):
        suffix = oid[len(_REM_MAN_ADDR_TABLE):]
        if len(suffix) < 7:
            continue
        col = suffix[0]
        if col != _COL_MAN_ADDR_IF_ID:
            continue
        time_mark, local_port, rem_idx = suffix[1], suffix[2], suffix[3]
        addr_subtype, addr_len = suffix[4], suffix[5]
        addr_octets = suffix[6:]
        key = (time_mark, local_port, rem_idx)
        if key not in rem_rows:
            continue
        entry = rem_rows[key]
        if entry.mgmt_addr is not None:
            continue  # already have one
        if addr_subtype == _ADDR_TYPE_IPV4 and addr_len == 4 and len(addr_octets) >= 4:
            entry.mgmt_addr = ".".join(str(b) for b in addr_octets[:4])

    # Walk lldpLocPortTable for local port descriptions
    # OID suffix after base: (col, portNum)
    loc_port_ids: dict[int, str | None] = {}
    loc_port_descs: dict[int, str | None] = {}
    for oid, value in client.walk(_LOC_PORT_TABLE, **_WALK):
        suffix = oid[len(_LOC_PORT_TABLE):]
        if len(suffix) != 2:
            continue
        col, port_num = suffix
        if col == _COL_LOC_PORT_ID:
            loc_port_ids[port_num] = value_to_text(value)
        elif col == _COL_LOC_PORT_DESC:
            loc_port_descs[port_num] = value_to_text(value)

    neighbours: list[LldpNeighbourData] = []
    for (time_mark, local_port, _rem_idx), entry in rem_rows.items():
        chassis_id = _decode_chassis_id(entry.chassis_id_subtype, entry.chassis_id_raw)
        if not chassis_id:
            continue
        neighbours.append(LldpNeighbourData(
            local_port_index=local_port,
            local_port_id=loc_port_ids.get(local_port),
            local_port_desc=loc_port_descs.get(local_port),
            remote_chassis_id=chassis_id,
            remote_port_id=_decode_port_id(entry.port_id_subtype, entry.port_id_raw),
            remote_port_desc=entry.port_desc,
            remote_sys_name=entry.sys_name,
            remote_mgmt_addr=entry.mgmt_addr,
        ))
    return neighbours


class _Matcher:
    """Finds the inventory device a neighbour is, by MAC address, then IP address, then hostname."""

    def __init__(self, db: Session, source_device_id: int) -> None:
        self.ids: set[int] = set()
        self.by_mac: dict[str, int] = {}
        self.by_ip: dict[str, int] = {}
        self.by_name: dict[str, int] = {}
        rows = db.execute(
            select(Device.id, Device.mac_address, Device.ip_address, Device.hostname)
            .where(Device.id != source_device_id).order_by(Device.id)
        )
        for device_id, mac, ip, hostname in rows:
            self.ids.add(device_id)
            if mac and (normal := normalize_mac(mac)):
                self.by_mac.setdefault(normal, device_id)
            if ip:
                self.by_ip.setdefault(ip, device_id)
            if hostname and hostname.strip():
                self.by_name.setdefault(hostname.strip().lower(), device_id)

    def find(self, n: LldpNeighbourData) -> int | None:
        return (
            self.by_mac.get(normalize_mac(n.remote_chassis_id) or "")
            or self.by_ip.get(n.remote_mgmt_addr or "")
            or self.by_name.get((n.remote_sys_name or "").strip().lower())
        )


_COPIED = ("local_port_id", "local_port_desc", "remote_port_id", "remote_port_desc", "remote_sys_name", "remote_mgmt_addr")


def upsert_lldp_neighbours(
    db: Session,
    source_device_id: int,
    neighbours: list[LldpNeighbourData],
) -> list[LldpNeighbour]:
    """Store a finished scan. Neighbours it no longer lists are removed, unless they were hidden."""
    now = datetime.now(timezone.utc)
    matcher = _Matcher(db, source_device_id)
    known = {
        (row.local_port_index, row.remote_chassis_id): row
        for row in db.scalars(select(LldpNeighbour).where(LldpNeighbour.source_device_id == source_device_id))
    }
    found = {(n.local_port_index, fit(LldpNeighbour, "remote_chassis_id", n.remote_chassis_id)): n for n in neighbours}
    results: list[LldpNeighbour] = []
    for key, n in found.items():
        row = known.get(key)
        if row is None:
            row = LldpNeighbour(source_device_id=source_device_id, local_port_index=key[0], remote_chassis_id=key[1],
                                dismissed=False, created_at=now)
            db.add(row)
        for name in _COPIED:
            setattr(row, name, getattr(n, name))
        if row.matched_device_id not in matcher.ids:
            row.matched_device_id = matcher.find(n)
        row.last_seen = now
        fit_columns(row)
        results.append(row)
    for key, row in known.items():
        if key not in found and not row.dismissed:
            db.delete(row)
    db.flush()
    return results


def linked_neighbour_ids(db: Session, rows: list[LldpNeighbour]) -> set[int]:
    """Neighbours whose two devices already have a link on the map, in either direction."""
    sources = {row.source_device_id for row in rows}
    if not sources:
        return set()
    pairs = {
        frozenset(pair) for pair in db.execute(
            select(DeviceRelationship.source_device_id, DeviceRelationship.target_device_id).where(
                or_(DeviceRelationship.source_device_id.in_(sources), DeviceRelationship.target_device_id.in_(sources))
            )
        )
    }
    return {row.id for row in rows if frozenset((row.source_device_id, row.matched_device_id)) in pairs}


def remove_device(db: Session, device_id: int) -> None:
    db.execute(delete(LldpNeighbour).where(LldpNeighbour.source_device_id == device_id))
    db.execute(update(LldpNeighbour).where(LldpNeighbour.matched_device_id == device_id).values(matched_device_id=None))
