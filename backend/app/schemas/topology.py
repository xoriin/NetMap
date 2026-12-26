import re
from math import isfinite
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator, model_validator

from app.core.validation import normalize_cidr, normalize_ip, validate_hostname, validate_mac
from app.models.device import DeviceStatus
from app.schemas.datetimes import UtcDatetime

_ICON_RE = re.compile(r'^[a-z0-9][a-z0-9_-]*$')
LIFECYCLE_STATES = ("planned", "active", "retired", "ignored")
EXPECTED_MONITOR_STATUSES = ("online", "offline")


def _clean_hostname(value: str | None) -> str | None:
    if value is None or not value.strip():
        return None
    return validate_hostname(value)


# These end up in a link, a shell command and an .rdp file, so only plain characters are allowed.
_SSH_USERNAME_RE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._-]{0,63}")
_RDP_USERNAME_RE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._@\\-]{0,127}")


class RemoteAccess(BaseModel):
    """How a device's SSH and RDP buttons connect. Unknown fields, such as a password, are refused."""

    model_config = ConfigDict(extra="forbid")

    ssh: bool = False
    ssh_username: str | None = None
    ssh_port: int = Field(default=22, ge=1, le=65535)
    rdp: bool = False
    rdp_username: str | None = None
    rdp_port: int = Field(default=3389, ge=1, le=65535)

    @field_validator("ssh_username", "rdp_username")
    @classmethod
    def validate_username(cls, value: str | None, info: ValidationInfo) -> str | None:
        if value is None or not value.strip(" "):
            return None
        value = value.strip(" ")
        ssh = info.field_name == "ssh_username"
        if not (_SSH_USERNAME_RE if ssh else _RDP_USERNAME_RE).fullmatch(value):
            raise ValueError(
                "SSH username can use letters, numbers, dots, dashes and underscores" if ssh
                else "RDP username can use letters, numbers, dots, dashes, underscores, @ and \\"
            )
        return value


class DeviceBase(BaseModel):
    display_name: str | None = Field(default=None, max_length=255)
    hostname: str | None = Field(default=None, max_length=255)
    ip_address: str | None = Field(default=None, max_length=64)
    mac_address: str | None = Field(default=None, max_length=64)
    vendor: str | None = Field(default=None, max_length=120)
    os: str | None = Field(default=None, max_length=255)
    device_type: str | None = Field(default=None, max_length=80)
    status: DeviceStatus = DeviceStatus.UNKNOWN
    lifecycle: str = "active"
    monitoring_paused: bool = False
    expected_status: str = "online"
    monitor_target: Literal["ip", "hostname"] = "ip"
    monitor_hostname: str | None = Field(default=None, max_length=255)
    remote_access: RemoteAccess | None = None
    icon: str = Field(default="device", max_length=120)
    color: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")
    vlan_id: str | None = Field(default=None, max_length=32)
    subnet: str | None = Field(default=None, max_length=64)
    topology_group_id: int | None = None
    topology_group: str | None = Field(default=None, max_length=120)
    site_id: int | None = None
    snmp_profile_id: int | None = None
    tags: list[str] = Field(default_factory=list, max_length=20)
    notes: str | None = Field(default=None, max_length=4000)

    @field_validator("tags")
    @classmethod
    def normalize_tags(cls, tags: list[str]) -> list[str]:
        normalized: list[str] = []
        for tag in tags:
            value = tag.strip()
            if not value:
                continue
            if len(value) > 40:
                raise ValueError("Tags must be 40 characters or fewer")
            if value not in normalized:
                normalized.append(value)
        return normalized

    @field_validator("icon")
    @classmethod
    def validate_icon(cls, icon: str) -> str:
        value = icon.strip().lower()
        if not value:
            return "device"
        if not _ICON_RE.match(value):
            raise ValueError("Icon must start with a letter or digit and contain only letters, digits, hyphens, and underscores")
        return "device" if value == "unknown" else value

    @field_validator("lifecycle")
    @classmethod
    def validate_lifecycle(cls, lifecycle: str) -> str:
        value = lifecycle.strip().lower()
        if value not in LIFECYCLE_STATES:
            raise ValueError(f"lifecycle must be one of {LIFECYCLE_STATES}")
        return value

    @field_validator("expected_status")
    @classmethod
    def validate_expected_status(cls, expected_status: str) -> str:
        value = expected_status.strip().lower()
        if value not in EXPECTED_MONITOR_STATUSES:
            raise ValueError(f"expected_status must be one of {EXPECTED_MONITOR_STATUSES}")
        return value

class DeviceCreate(DeviceBase):
    icon: str = Field(default="device", max_length=40)
    claim_reservation: bool = False

    _clean_monitor_hostname = field_validator("monitor_hostname")(_clean_hostname)

    @model_validator(mode="after")
    def require_monitor_hostname(self) -> "DeviceCreate":
        if self.monitor_target == "hostname" and not self.monitor_hostname:
            raise ValueError("Enter the hostname to monitor")
        return self

    @field_validator("ip_address")
    @classmethod
    def validate_ip_address(cls, ip_address: str | None) -> str | None:
        if ip_address is None:
            return None
        value = ip_address.strip()
        if not value:
            return None
        return normalize_ip(value)

    @field_validator("display_name")
    @classmethod
    def validate_display_name(cls, display_name: str | None) -> str | None:
        if display_name is None:
            return None
        normalized = display_name.strip()
        return normalized or None

    @field_validator("hostname")
    @classmethod
    def validate_hostname_value(cls, hostname: str | None) -> str | None:
        if hostname is None:
            return None
        normalized = hostname.strip()
        return normalized or None

    @field_validator("mac_address")
    @classmethod
    def validate_mac_address(cls, mac_address: str | None) -> str | None:
        if mac_address is None:
            return None
        return validate_mac(mac_address)

    @field_validator("subnet")
    @classmethod
    def validate_subnet(cls, subnet: str | None) -> str | None:
        if subnet is None:
            return None
        return normalize_cidr(subnet)

    @field_validator("topology_group")
    @classmethod
    def validate_topology_group(cls, topology_group: str | None) -> str | None:
        if topology_group is None:
            return None
        value = topology_group.strip()
        if not value:
            return None
        return value


class DeviceUpdate(BaseModel):
    display_name: str | None = Field(default=None, max_length=255)
    hostname: str | None = Field(default=None, max_length=255)
    ip_address: str | None = Field(default=None, max_length=64)
    mac_address: str | None = Field(default=None, max_length=64)
    vendor: str | None = Field(default=None, max_length=120)
    os: str | None = Field(default=None, max_length=255)
    device_type: str | None = Field(default=None, max_length=80)
    status: DeviceStatus | None = None
    lifecycle: str | None = None
    monitoring_paused: bool | None = None
    expected_status: str | None = None
    monitor_target: Literal["ip", "hostname"] | None = None
    monitor_hostname: str | None = Field(default=None, max_length=255)
    remote_access: RemoteAccess | None = None
    icon: str | None = Field(default=None, max_length=40)
    color: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")
    vlan_id: str | None = Field(default=None, max_length=32)
    subnet: str | None = Field(default=None, max_length=64)
    topology_group_id: int | None = None
    topology_group: str | None = Field(default=None, max_length=120)
    site_id: int | None = None
    snmp_profile_id: int | None = None
    tags: list[str] | None = Field(default=None, max_length=20)
    notes: str | None = Field(default=None, max_length=4000)

    _clean_monitor_hostname = field_validator("monitor_hostname")(_clean_hostname)

    @field_validator("tags")
    @classmethod
    def normalize_tags(cls, tags: list[str] | None) -> list[str] | None:
        if tags is None:
            return None
        return DeviceBase.normalize_tags(tags)

    @field_validator("icon")
    @classmethod
    def validate_icon(cls, icon: str | None) -> str | None:
        if icon is None:
            return None
        return DeviceBase.validate_icon(icon)

    @field_validator("expected_status")
    @classmethod
    def validate_expected_status(cls, expected_status: str | None) -> str | None:
        if expected_status is None:
            return None
        return DeviceBase.validate_expected_status(expected_status)

    @field_validator("lifecycle")
    @classmethod
    def validate_lifecycle(cls, lifecycle: str | None) -> str | None:
        if lifecycle is None:
            return None
        return DeviceBase.validate_lifecycle(lifecycle)

    @field_validator("ip_address")
    @classmethod
    def validate_ip_address(cls, ip_address: str | None) -> str | None:
        if ip_address is None:
            return None
        value = ip_address.strip()
        if not value:
            return None
        return normalize_ip(value)

    @field_validator("display_name")
    @classmethod
    def validate_display_name(cls, display_name: str | None) -> str | None:
        if display_name is None:
            return None
        normalized = display_name.strip()
        return normalized or None

    @field_validator("hostname")
    @classmethod
    def validate_hostname_value(cls, hostname: str | None) -> str | None:
        if hostname is None:
            return None
        return validate_hostname(hostname)

    @field_validator("mac_address")
    @classmethod
    def validate_mac_address(cls, mac_address: str | None) -> str | None:
        if mac_address is None:
            return None
        return validate_mac(mac_address)

    @field_validator("subnet")
    @classmethod
    def validate_subnet(cls, subnet: str | None) -> str | None:
        if subnet is None:
            return None
        return normalize_cidr(subnet)

    @field_validator("topology_group")
    @classmethod
    def validate_topology_group(cls, topology_group: str | None) -> str | None:
        if topology_group is None:
            return None
        value = topology_group.strip()
        if not value:
            return None
        return value


class DeviceRead(DeviceBase):
    id: int
    topology_group: str
    monitor_status: str | None = None
    monitor_resolved_ip: str | None = None
    monitor_resolved_at: UtcDatetime | None = None
    monitor_resolution_error: str | None = None
    last_monitored_at: UtcDatetime | None = None
    is_favourite: bool = False
    created_at: UtcDatetime
    updated_at: UtcDatetime


class HostnameLookupRequest(BaseModel):
    hostname: str = Field(max_length=255)

    @field_validator("hostname")
    @classmethod
    def validate_hostname_value(cls, value: str) -> str:
        return validate_hostname(value)


class DeviceRemotePorts(BaseModel):
    ssh: bool
    rdp: bool


class HostnameLookupResult(BaseModel):
    hostname: str
    addresses: list[str]
    error: str | None = None


class DeviceSnmpEnrichmentChange(BaseModel):
    device_id: int
    ip_address: str
    field: str
    current: str | None = None
    suggested: str
    source: str


class DeviceSnmpEnrichmentPreview(BaseModel):
    source_device_id: int
    source_profile_id: int
    changes: list[DeviceSnmpEnrichmentChange] = Field(default_factory=list)


class DeviceSnmpEnrichmentApply(BaseModel):
    apply_all: bool = True
    device_ids: list[int] = Field(default_factory=list)


class DeviceSnmpEnrichmentApplyResult(BaseModel):
    updated: int


class RelationshipBase(BaseModel):
    source_device_id: int
    target_device_id: int
    relationship_type: str = Field(default="link", min_length=1, max_length=80)
    allow_outbound: bool = True
    allow_inbound: bool = True
    notes: str | None = Field(default=None, max_length=2000)
    link_speed_mbps: int | None = Field(default=None, ge=1, le=1_000_000)

    @model_validator(mode="after")
    def different_devices(self) -> "RelationshipBase":
        if self.source_device_id == self.target_device_id:
            raise ValueError("Relationship must connect two different devices")
        return self


class RelationshipCreate(RelationshipBase):
    pass


class RelationshipUpdate(BaseModel):
    source_device_id: int | None = None
    target_device_id: int | None = None
    relationship_type: str | None = Field(default=None, min_length=1, max_length=80)
    allow_outbound: bool | None = None
    allow_inbound: bool | None = None
    notes: str | None = Field(default=None, max_length=2000)
    link_speed_mbps: int | None = Field(default=None, ge=1, le=1_000_000)


class RelationshipRead(RelationshipBase):
    id: int
    created_at: UtcDatetime
    updated_at: UtcDatetime

    model_config = ConfigDict(from_attributes=True)


class RelationshipBulkDeleteRequest(BaseModel):
    relationship_ids: list[int] = Field(min_length=1, max_length=1000)

    @field_validator("relationship_ids")
    @classmethod
    def dedupe_ids(cls, value: list[int]) -> list[int]:
        return list(dict.fromkeys(value))


class RelationshipBulkDeleteResult(BaseModel):
    deleted: list[RelationshipRead]


class TopologyGraph(BaseModel):
    devices: list[DeviceRead]
    relationships: list[RelationshipRead]


class LayoutPosition(BaseModel):
    x: float
    y: float

    @model_validator(mode="after")
    def finite_coordinates(self) -> "LayoutPosition":
        if not isfinite(self.x) or not isfinite(self.y):
            raise ValueError("Layout coordinates must be finite numbers")
        return self


class TopologyLayoutBase(BaseModel):
    name: str = Field(min_length=1, max_length=80)

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Layout name is required")
        return normalized


class TopologyLayoutCreate(TopologyLayoutBase):
    positions: dict[str, LayoutPosition] = Field(default_factory=dict)
    display_prefs: dict | None = None

    @field_validator("positions")
    @classmethod
    def validate_positions(cls, positions: dict[str, LayoutPosition]) -> dict[str, LayoutPosition]:
        return normalize_layout_positions(positions)

    @field_validator("display_prefs")
    @classmethod
    def validate_display_prefs(cls, value: dict | None) -> dict | None:
        if value is None:
            return None
        if not isinstance(value, dict):
            raise ValueError("display_prefs must be an object")
        return value


class TopologyLayoutRead(TopologyLayoutBase):
    id: int
    owner_user_id: int
    positions: dict[str, LayoutPosition] = Field(default_factory=dict)
    display_prefs: dict | None = None
    created_at: UtcDatetime
    updated_at: UtcDatetime
    share_code: str | None = None


class TopologyLayoutShareRead(BaseModel):
    id: int
    name: str
    share_code: str


class TopologyLayoutImportRequest(BaseModel):
    code: str = Field(min_length=1, max_length=24)
    name: str | None = Field(default=None, max_length=80)

    @field_validator("code")
    @classmethod
    def normalize_code(cls, value: str) -> str:
        normalized = value.strip().upper()
        if not normalized:
            raise ValueError("Share code is required")
        return normalized


def normalize_layout_positions(
    positions: dict[str, LayoutPosition],
) -> dict[str, LayoutPosition]:
    normalized: dict[str, LayoutPosition] = {}
    for key, value in positions.items():
        node_id = key.strip()
        if not (node_id.startswith("device-") or node_id.startswith("group-")):
            raise ValueError("Layout positions must only reference topology nodes")
        normalized[node_id] = value
    return normalized


class CorrelatedFirewallEvent(BaseModel):
    id: int
    received_at: UtcDatetime
    event_time: UtcDatetime | None = None
    src_ip: str | None = None
    dst_ip: str | None = None
    src_port: int | None = None
    dst_port: int | None = None
    protocol: str | None = None
    action: str | None = None
    interface: str | None = None
    direction: str | None = None
    rule_id: str | None = None
    reason: str | None = None
    relation: str = "unknown"


class DeviceSecurityEventSummary(BaseModel):
    device_id: int
    window_hours: int
    blocked_count: int
    passed_count: int
    total_count: int
    last_seen_event_time: UtcDatetime | None = None
    events: list[CorrelatedFirewallEvent] = Field(default_factory=list)


class DeviceEventCount(BaseModel):
    device_id: int
    ip_address: str
    hostname: str | None = None
    event_count: int
    blocked_count: int
    passed_count: int
    last_seen_event_time: UtcDatetime | None = None


class DeviceEventCountList(BaseModel):
    window_hours: int
    devices: list[DeviceEventCount] = Field(default_factory=list)


class DeviceLiveStatusRequest(BaseModel):
    device_ids: list[int] = Field(default_factory=list, max_length=128)
    timeout_seconds: int = Field(default=1, ge=1, le=5)


class DeviceLiveStatus(BaseModel):
    device_id: int
    status: DeviceStatus
    latency_ms: float | None = None
    last_checked_at: UtcDatetime
    error: str | None = None


class DeviceLiveStatusList(BaseModel):
    statuses: list[DeviceLiveStatus] = Field(default_factory=list)


class DeviceBulkImportRequest(BaseModel):
    devices: list[DeviceCreate] = Field(min_length=1, max_length=5000)

class DeviceBulkImportResult(BaseModel):
    created: int
    updated: int
    errors: list[str]
