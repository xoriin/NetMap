from typing import Annotated, Literal

from pydantic import BaseModel, Field, field_validator

from app.schemas.datetimes import UtcDatetime

_SAVED_SEARCH_FILTERS = {
    "q", "src_ip", "dst_ip", "src_port", "dst_port", "action",
    "protocol", "interface", "start_time", "end_time",
}


class FirewallEventRead(BaseModel):
    id: int
    received_at: UtcDatetime
    event_time: UtcDatetime | None = None
    source_host: str | None = None
    src_ip: str | None = None
    dst_ip: str | None = None
    src_port: int | None = None
    dst_port: int | None = None
    protocol: str | None = None
    action: str | None = None
    interface: str | None = None
    direction: str | None = None
    rule_id: str | None = None
    tracker_id: str | None = None
    reason: str | None = None
    raw_log: str


class FirewallEventList(BaseModel):
    retention_days: int
    total: int
    offset: int = 0
    limit: int = 100
    events: list[FirewallEventRead] = Field(default_factory=list)


class AddressLookup(BaseModel):
    ips: list[Annotated[str, Field(max_length=64)]] = Field(max_length=500)


class AddressNetwork(BaseModel):
    name: str
    key: str
    color: str | None = None
    group_id: int | None = None


class AddressInfo(BaseModel):
    ip: str
    kind: Literal["named", "unknown", "internet", "broadcast", "multicast", "unspecified", "loopback", "link_local"]
    name: str | None = None
    source: Literal["dhcp", "reservation", "public"] | None = None
    mac_address: str | None = None
    network: AddressNetwork | None = None
    country: str | None = None


class SyslogStatus(BaseModel):
    enabled: bool
    udp_enabled: bool
    tcp_enabled: bool
    tls_enabled: bool
    udp_port: int
    tcp_port: int
    tls_port: int
    retention_days: int
    allowlist_enabled: bool
    total_events: int
    retention_last_run_at: UtcDatetime | None = None
    retention_last_deleted: int = 0
    retention_last_error: str | None = None
    last_event_received_at: UtcDatetime | None = None
    received_packets: int = 0
    stored_events: int = 0
    dropped_unparsed: int = 0
    denied_senders: int = 0
    last_packet_at: UtcDatetime | None = None
    last_packet_sender: str | None = None
    last_stored_at: UtcDatetime | None = None
    last_stored_sender: str | None = None
    last_drop_at: UtcDatetime | None = None
    last_drop_sender: str | None = None
    last_drop_raw: str | None = None
    last_denied_at: UtcDatetime | None = None
    last_denied_sender: str | None = None


class SavedSearchCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    filters: dict = Field(default_factory=dict)

    @field_validator("filters")
    @classmethod
    def validate_filters(cls, value: dict) -> dict:
        unknown = set(value) - _SAVED_SEARCH_FILTERS
        if unknown:
            raise ValueError(f"Unsupported saved-search filters: {sorted(unknown)}")
        for key, item in value.items():
            if not isinstance(item, str) or len(item) > 120:
                raise ValueError(f"Saved-search filter '{key}' must be a string of 120 characters or fewer")
        return value


class SavedSearchRead(BaseModel):
    id: int
    name: str
    filters: dict
    created_at: UtcDatetime
