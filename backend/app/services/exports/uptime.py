from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.device import Device
from app.models.monitor_history import DeviceMonitorHistory
from app.models.site import Site
from app.models.topology_group import TopologyGroup
from app.services.exports.service import encode_csv
from app.services.status_pages.history import Interval, _merge_intervals
from app.services.status_pages.maintenance import load_windows
from app.services.status_pages.sources import _device_interval, _utc, freshness_deadline

ReportBy = Literal["device", "group", "location", "vlan"]
NO_VALUE = {"group": "No group", "location": "No location", "vlan": "No VLAN"}


@dataclass
class UptimeRow:
    name: str
    group: str | None = None
    location: str | None = None
    vlan: str | None = None
    devices: int = 1
    up_seconds: float = 0
    down_seconds: float = 0
    counted_seconds: float = 0
    outages: int = 0
    longest_seconds: float = 0

    @property
    def uptime(self) -> float | None:
        known = self.up_seconds + self.down_seconds
        return self.up_seconds / known if known else None

    @property
    def coverage(self) -> float:
        return min(1.0, (self.up_seconds + self.down_seconds) / self.counted_seconds) if self.counted_seconds else 0.0


@dataclass
class UptimeReport:
    start: datetime
    end: datetime
    by: ReportBy
    rows: list[UptimeRow]
    groups: list[str] = field(default_factory=list)
    sites: list[tuple[int, str]] = field(default_factory=list)
    vlans: list[str] = field(default_factory=list)


class _Meter:
    """Adds up one device's checks, oldest first. A check counts until the next one, or until it is too old to trust."""

    def __init__(self, row: UptimeRow, start: datetime, end: datetime, hold: timedelta, windows: Sequence[Interval]) -> None:
        self.row, self.start, self.end, self.hold, self.windows = row, start, end, hold, windows
        self.last: tuple[datetime, bool | None] | None = None
        self.outage = 0.0

    def check(self, at: datetime, healthy: bool | None) -> None:
        self._count(at)
        self.last = (at, healthy)

    def finish(self) -> None:
        self._count(self.end)
        self._close_outage()
        self.row.counted_seconds = (self.end - self.start - sum((b - a for a, b in self.windows), timedelta())).total_seconds()

    def _close_outage(self) -> None:
        if self.outage:
            self.row.outages += 1
            self.row.longest_seconds = max(self.row.longest_seconds, self.outage)
            self.outage = 0.0

    def _count(self, until: datetime) -> None:
        if self.last is None:
            return
        at, healthy = self.last
        if healthy:
            self._close_outage()
        a, b = max(at, self.start), min(until, at + self.hold, self.end)
        if healthy is None or b <= a:
            return
        seconds = (b - a).total_seconds()
        for w_start, w_end in self.windows:
            if w_start < b and w_end > a:
                seconds -= (min(b, w_end) - max(a, w_start)).total_seconds()
        if healthy:
            self.row.up_seconds += seconds
        else:
            self.row.down_seconds += seconds
            self.outage += seconds


def _read_checks(db: Session, meters: dict[int, _Meter], start: datetime, end: datetime, hold: timedelta) -> None:
    checks = db.execute(
        select(DeviceMonitorHistory.device_id, DeviceMonitorHistory.checked_at, DeviceMonitorHistory.is_healthy)
        .where(DeviceMonitorHistory.checked_at >= start - hold, DeviceMonitorHistory.checked_at < end)
        .order_by(DeviceMonitorHistory.checked_at, DeviceMonitorHistory.id)
        .execution_options(yield_per=5000)
    )
    for device_id, at, healthy in checks:
        if meter := meters.get(device_id):
            meter.check(at if at.tzinfo is not None else at.replace(tzinfo=timezone.utc), healthy)
    for meter in meters.values():
        meter.finish()


def _combine(rows: list[UptimeRow], by: ReportBy) -> list[UptimeRow]:
    combined: dict[str, UptimeRow] = {}
    for row in rows:
        value = getattr(row, by)
        name = NO_VALUE[by] if not value else f"VLAN {value}" if by == "vlan" else value
        total = combined.setdefault(name, UptimeRow(name=name, devices=0))
        total.devices += 1
        for part in ("up_seconds", "down_seconds", "counted_seconds", "outages"):
            setattr(total, part, getattr(total, part) + getattr(row, part))
        total.longest_seconds = max(total.longest_seconds, row.longest_seconds)
    return list(combined.values())


def _vlan_order(value: str) -> tuple[int, int, str]:
    return (0, int(value), "") if value.isdecimal() else (1, 0, value.lower())


def build_uptime_report(
    db: Session, *, start: datetime, end: datetime, by: ReportBy = "device",
    group: str | None = None, site_id: int | None = None, vlan: str | None = None,
) -> UptimeReport:
    start, end = _utc(start), _utc(end)
    sites = {site.id: site.display_name or site.name for site in db.scalars(select(Site))}
    groups = db.execute(select(TopologyGroup.id, TopologyGroup.name, TopologyGroup.vlan_id)).all()
    names = {g.id: g.name for g in groups}
    vlan_by_id = {g.id: (g.vlan_id or "").strip() for g in groups}
    vlan_by_name = {(g.name or "").strip().lower(): (g.vlan_id or "").strip() for g in groups}
    devices = db.execute(
        select(
            Device.id, Device.display_name, Device.hostname, Device.ip_address, Device.site_id,
            Device.topology_group, Device.topology_group_id, Device.vlan_id,
        ).where(Device.lifecycle == "active", Device.monitoring_paused.is_(False))
    ).all()

    found: list[tuple[int, int | None, UptimeRow]] = []
    for d in devices:
        group_name = d.topology_group or names.get(d.topology_group_id) or None
        found.append((d.id, d.site_id, UptimeRow(
            name=d.display_name or d.hostname or d.ip_address,
            group=group_name,
            location=sites.get(d.site_id),
            vlan=(d.vlan_id or "").strip() or vlan_by_id.get(d.topology_group_id)
            or vlan_by_name.get((group_name or "").strip().lower()) or None,
        )))
    report = UptimeReport(
        start=start, end=end, by=by, rows=[],
        groups=sorted({row.group for _, _, row in found if row.group}, key=str.lower),
        sites=sorted({(at, row.location) for _, at, row in found if row.location}, key=lambda site: site[1].lower()),
        vlans=sorted({row.vlan for _, _, row in found if row.vlan}, key=_vlan_order),
    )

    maintenance: dict[str, list[Interval]] = {}
    for loaded in load_windows(db, ending_after=start):
        for key in loaded.keys:
            maintenance.setdefault(key, []).append((loaded.start, loaded.end))
    hold = freshness_deadline(start, _device_interval(db)) - start
    meters = {
        device_id: _Meter(row, start, end, hold, _merge_intervals(maintenance.get(f"device:{device_id}", ()), start, end))
        for device_id, at_site, row in found
        if not ((group and row.group != group) or (site_id is not None and at_site != site_id) or (vlan and row.vlan != vlan))
    }
    _read_checks(db, meters, start, end, hold)
    rows = [meter.row for meter in meters.values()]
    if by != "device":
        rows = _combine(rows, by)
    report.rows = sorted(rows, key=lambda row: (row.uptime is None, row.uptime or 0, row.name.lower()))
    return report


def uptime_csv(report: UptimeReport) -> bytes:
    first = [report.by] if report.by == "device" else [report.by, "devices"]
    last = ["group", "location", "vlan"] if report.by == "device" else []
    columns = [*first, "uptime_percent", "down_minutes", "outages", "longest_outage_minutes", "checked_percent", *last]
    rows = [{
        "devices": row.devices, "group": row.group, "location": row.location, "vlan": row.vlan,
        report.by: row.name,
        "uptime_percent": None if row.uptime is None else f"{row.uptime * 100:.3f}",
        "down_minutes": f"{row.down_seconds / 60:.1f}".removesuffix(".0"),
        "outages": row.outages,
        "longest_outage_minutes": f"{row.longest_seconds / 60:.1f}".removesuffix(".0"),
        "checked_percent": f"{row.coverage * 100:.1f}",
    } for row in report.rows]
    return encode_csv(rows, fieldnames=columns)
