import asyncio
import time
from typing import Annotated

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import Select, asc, desc, func, or_, select
from sqlalchemy.orm import Session

from app.api.deps import require_security_view, user_has_permission
from app.core.config import settings
from app.core.security import decode_token, token_version_matches
from app.services.auth.tokens import session_claim_active
from app.core.validation import normalize_ip, validate_port, validate_syslog_field
from app.db.firewall_search import raw_log_matches
from app.db.firewall_session import get_firewall_db
from app.db.session import SessionLocal, get_db
from app.models.firewall_event import FirewallEvent
from app.models.saved_search import SavedSecuritySearch
from app.models.user import User
from app.schemas.firewall_event import (
    AddressInfo,
    AddressLookup,
    FirewallEventList,
    FirewallEventRead,
    SavedSearchCreate,
    SavedSearchRead,
    SyslogStatus,
)
from app.services.syslog.addresses import describe_addresses
from app.services.syslog.storage import count_events, get_ingestion_status, get_retention_status
from app.websocket.firewall_events import firewall_event_broadcaster

router = APIRouter(prefix="/syslog", tags=["syslog"])

_active_ws_connections = 0

SORT_COLUMNS = {
    "received_at": FirewallEvent.received_at,
    "event_time": FirewallEvent.event_time,
    "src_ip": FirewallEvent.src_ip,
    "dst_ip": FirewallEvent.dst_ip,
    "src_port": FirewallEvent.src_port,
    "dst_port": FirewallEvent.dst_port,
    "action": FirewallEvent.action,
    "protocol": FirewallEvent.protocol,
    "interface": FirewallEvent.interface,
}


@router.get("/status", response_model=SyslogStatus)
def syslog_status(_current_user: Annotated[User, Depends(require_security_view)]) -> SyslogStatus:
    retention_status = get_retention_status()
    ingestion_status = get_ingestion_status()
    return SyslogStatus(
        enabled=settings.syslog_enabled,
        udp_enabled=settings.syslog_udp_enabled,
        tcp_enabled=settings.syslog_tcp_enabled,
        tls_enabled=settings.syslog_tls_enabled,
        udp_port=settings.syslog_udp_port,
        tcp_port=settings.syslog_tcp_port,
        tls_port=settings.syslog_tls_port,
        retention_days=settings.firewall_log_retention_days,
        allowlist_enabled=bool(settings.syslog_sender_allowlist),
        total_events=count_events(),
        retention_last_run_at=retention_status.last_run_at,
        retention_last_deleted=retention_status.last_deleted,
        retention_last_error=retention_status.last_error,
        last_event_received_at=retention_status.last_event_received_at,
        received_packets=ingestion_status.received_packets,
        stored_events=ingestion_status.stored_events,
        dropped_unparsed=ingestion_status.dropped_unparsed,
        denied_senders=ingestion_status.denied_senders,
        last_packet_at=ingestion_status.last_packet_at,
        last_packet_sender=ingestion_status.last_packet_sender,
        last_stored_at=ingestion_status.last_stored_at,
        last_stored_sender=ingestion_status.last_stored_sender,
        last_drop_at=ingestion_status.last_drop_at,
        last_drop_sender=ingestion_status.last_drop_sender,
        last_drop_raw=ingestion_status.last_drop_raw,
        last_denied_at=ingestion_status.last_denied_at,
        last_denied_sender=ingestion_status.last_denied_sender,
    )


@router.get("/events", response_model=FirewallEventList)
def list_firewall_events(
    _current_user: Annotated[User, Depends(require_security_view)],
    db: Annotated[Session, Depends(get_firewall_db)],
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
    q: Annotated[str | None, Query(max_length=120)] = None,
    src_ip: Annotated[str | None, Query(max_length=64)] = None,
    dst_ip: Annotated[str | None, Query(max_length=64)] = None,
    src_port: Annotated[int | None, Query(ge=0, le=65535)] = None,
    dst_port: Annotated[int | None, Query(ge=0, le=65535)] = None,
    action: Annotated[str | None, Query(max_length=40)] = None,
    protocol: Annotated[str | None, Query(max_length=40)] = None,
    interface: Annotated[str | None, Query(max_length=80)] = None,
    start_time: datetime | None = None,
    end_time: datetime | None = None,
    sort_by: Annotated[str, Query(pattern="^(received_at|event_time|src_ip|dst_ip|src_port|dst_port|action|protocol|interface)$")] = "received_at",
    sort_dir: Annotated[str, Query(pattern="^(asc|desc)$")] = "desc",
) -> FirewallEventList:
    try:
        if src_ip:
            src_ip = normalize_ip(src_ip)
        if dst_ip:
            dst_ip = normalize_ip(dst_ip)
        if src_port is not None:
            src_port = validate_port(src_port)
        if dst_port is not None:
            dst_port = validate_port(dst_port)
        if action:
            action = validate_syslog_field(action, max_length=40).lower()
        if protocol:
            protocol = validate_syslog_field(protocol, max_length=40).lower()
        if interface:
            interface = validate_syslog_field(interface, max_length=80)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    query = apply_event_filters(
        select(FirewallEvent),
        q=q,
        src_ip=src_ip,
        dst_ip=dst_ip,
        src_port=src_port,
        dst_port=dst_port,
        action=action,
        protocol=protocol,
        interface=interface,
        start_time=start_time,
        end_time=end_time,
        dialect_name=db.get_bind().dialect.name,
    )
    count_query = apply_event_filters(
        select(func.count()).select_from(FirewallEvent),
        q=q,
        src_ip=src_ip,
        dst_ip=dst_ip,
        src_port=src_port,
        dst_port=dst_port,
        action=action,
        protocol=protocol,
        interface=interface,
        start_time=start_time,
        end_time=end_time,
        dialect_name=db.get_bind().dialect.name,
    )
    sort_column = SORT_COLUMNS[sort_by]
    sort_clause = asc(sort_column) if sort_dir == "asc" else desc(sort_column)
    events = db.scalars(query.order_by(sort_clause, FirewallEvent.id.desc()).offset(offset).limit(limit)).all()
    return FirewallEventList(
        retention_days=settings.firewall_log_retention_days,
        total=int(db.scalar(count_query) or 0),
        offset=offset,
        limit=limit,
        events=[event_to_read(event) for event in events],
    )


def _saved_search_to_read(row: SavedSecuritySearch) -> SavedSearchRead:
    import json as _json
    try:
        filters = _json.loads(row.filters_json or "{}")
    except ValueError:
        filters = {}
    return SavedSearchRead(id=row.id, name=row.name, filters=filters if isinstance(filters, dict) else {}, created_at=row.created_at)


@router.get("/searches", response_model=list[SavedSearchRead])
def list_saved_searches(
    current_user: Annotated[User, Depends(require_security_view)],
    db: Annotated[Session, Depends(get_db)],
) -> list[SavedSearchRead]:
    rows = db.scalars(
        select(SavedSecuritySearch)
        .where(SavedSecuritySearch.owner_user_id == current_user.id)
        .order_by(SavedSecuritySearch.name)
    ).all()
    return [_saved_search_to_read(row) for row in rows]


@router.post("/searches", response_model=SavedSearchRead, status_code=status.HTTP_201_CREATED)
def create_saved_search(
    payload: SavedSearchCreate,
    current_user: Annotated[User, Depends(require_security_view)],
    db: Annotated[Session, Depends(get_db)],
) -> SavedSearchRead:
    import json as _json
    name = payload.name.strip()
    existing = db.scalar(select(SavedSecuritySearch).where(
        SavedSecuritySearch.owner_user_id == current_user.id,
        SavedSecuritySearch.name == name,
    ))
    filters_json = _json.dumps(payload.filters, separators=(",", ":"))
    if existing:
        existing.filters_json = filters_json  # same name overwrites — save is idempotent
        db.commit()
        db.refresh(existing)
        return _saved_search_to_read(existing)
    row = SavedSecuritySearch(owner_user_id=current_user.id, name=name, filters_json=filters_json)
    db.add(row)
    db.commit()
    db.refresh(row)
    return _saved_search_to_read(row)


@router.delete("/searches/{search_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_saved_search(
    search_id: int,
    current_user: Annotated[User, Depends(require_security_view)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    row = db.get(SavedSecuritySearch, search_id)
    if not row or row.owner_user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Saved search not found")
    db.delete(row)
    db.commit()


@router.post("/addresses", response_model=list[AddressInfo])
def look_up_addresses(
    payload: AddressLookup,
    _current_user: Annotated[User, Depends(require_security_view)],
    db: Annotated[Session, Depends(get_db)],
) -> list[AddressInfo]:
    return describe_addresses(db, payload.ips)


@router.websocket("/events/live")
async def live_firewall_events(websocket: WebSocket) -> None:
    global _active_ws_connections
    # Accept first so we can read the auth token; do NOT reserve a slot yet.
    await websocket.accept()
    try:
        raw = await asyncio.wait_for(websocket.receive_text(), timeout=5.0)
    except asyncio.TimeoutError:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    # The user lookup is blocking SQLite I/O; keep it off the event loop.
    user = await run_in_threadpool(get_websocket_user, raw.strip())
    if user is None or not user_has_permission(user, "security_view"):
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    # Authenticated — now check the shared quota.
    if _active_ws_connections >= settings.syslog_ws_max_connections:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    token_payload = decode_token(raw.strip(), "access")
    expires_at = _token_expires_at(token_payload)
    last_checked = time.monotonic()
    _active_ws_connections += 1
    try:
        await firewall_event_broadcaster.register(websocket)
        try:
            await websocket.send_json({"type": "ready"})
            while True:
                # The stream ends when its access token expires; the client
                # reconnects with its refreshed token.
                remaining = None if expires_at is None else expires_at - _wall_clock()
                if remaining is not None and remaining <= 0:
                    await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason=WS_TOKEN_EXPIRED_REASON)
                    return
                # Wake at least every re-check interval, so signing out
                # everywhere (or a disabled account) ends a quiet stream too.
                wait = WS_SESSION_RECHECK_SECONDS if remaining is None else min(remaining, WS_SESSION_RECHECK_SECONDS)
                # Never a zero timeout: it would cancel every receive and spin.
                wait = max(wait, WS_MIN_WAIT_SECONDS)
                try:
                    message = await asyncio.wait_for(websocket.receive_text(), timeout=wait)
                except asyncio.TimeoutError:
                    message = None
                if expires_at is not None and _wall_clock() >= expires_at:
                    await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason=WS_TOKEN_EXPIRED_REASON)
                    return
                if message is None or time.monotonic() - last_checked >= WS_SESSION_RECHECK_SECONDS:
                    last_checked = time.monotonic()
                    if not await run_in_threadpool(websocket_session_still_valid, token_payload):
                        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
                        return
                if message == "ping":
                    await websocket.send_json({"type": "heartbeat"})
        except WebSocketDisconnect:
            pass
        finally:
            await firewall_event_broadcaster.disconnect(websocket)
    finally:
        _active_ws_connections -= 1


WS_SESSION_RECHECK_SECONDS = 15.0
WS_MIN_WAIT_SECONDS = 0.05
WS_TOKEN_EXPIRED_REASON = "Access token expired"


def _wall_clock() -> float:
    return time.time()


def _token_expires_at(payload: dict | None) -> float | None:
    """The access token's expiry as a Unix time, or None when it carries none."""
    if not payload:
        return None
    exp = payload.get("exp")
    if isinstance(exp, bool) or not isinstance(exp, (int, float)):
        return None
    return float(exp)


def get_websocket_user(token: str | None) -> User | None:
    if not token:
        return None
    payload = decode_token(token, "access")
    if payload is None or payload.get("sub") is None:
        return None
    with SessionLocal() as db:
        return _websocket_user_for(db, payload)


def _websocket_user_for(db, payload: dict) -> User | None:
    user = db.get(User, int(payload["sub"]))
    if user is None or not user.is_active or not token_version_matches(payload, user.token_version):
        return None
    if not session_claim_active(db, payload, user.id):
        return None
    return user


def websocket_session_still_valid(payload: dict | None) -> bool:
    """Whether the session a live stream was opened with is still current. The
    stream loop checks this at least every WS_SESSION_RECHECK_SECONDS, with or
    without client pings; the token's own expiry is enforced separately."""
    if payload is None or payload.get("sub") is None:
        return False
    with SessionLocal() as db:
        user = _websocket_user_for(db, payload)
        return user is not None and user_has_permission(user, "security_view")


def apply_event_filters(
    query: Select[tuple[FirewallEvent]] | Select[tuple[int]],
    *,
    q: str | None,
    src_ip: str | None,
    dst_ip: str | None,
    src_port: int | None,
    dst_port: int | None,
    action: str | None,
    protocol: str | None,
    interface: str | None,
    start_time: datetime | None,
    end_time: datetime | None,
    dialect_name: str = "sqlite",
) -> Select:
    if q:
        search_value = q.strip()
        if not search_value:
            return query
        like = f"%{q.strip()}%"
        conditions = [
            FirewallEvent.src_ip.ilike(like),
            FirewallEvent.dst_ip.ilike(like),
            FirewallEvent.source_host.ilike(like),
            FirewallEvent.rule_id.ilike(like),
            FirewallEvent.reason.ilike(like),
        ]
        raw_log_condition = raw_log_matches(search_value, dialect_name)
        if raw_log_condition is not None:
            conditions.insert(0, raw_log_condition)
        query = query.where(or_(*conditions))
    if src_ip:
        query = query.where(FirewallEvent.src_ip == src_ip.strip())
    if dst_ip:
        query = query.where(FirewallEvent.dst_ip == dst_ip.strip())
    if src_port is not None:
        query = query.where(FirewallEvent.src_port == src_port)
    if dst_port is not None:
        query = query.where(FirewallEvent.dst_port == dst_port)
    if action:
        query = query.where(FirewallEvent.action == action.strip().lower())
    if protocol:
        query = query.where(FirewallEvent.protocol == protocol.strip().lower())
    if interface:
        query = query.where(FirewallEvent.interface == interface.strip())
    if start_time:
        query = query.where(FirewallEvent.received_at >= start_time)
    if end_time:
        query = query.where(FirewallEvent.received_at <= end_time)
    return query


def event_to_read(event: FirewallEvent) -> FirewallEventRead:
    return FirewallEventRead(
        id=event.id,
        received_at=event.received_at,
        event_time=event.event_time,
        source_host=event.source_host,
        src_ip=event.src_ip,
        dst_ip=event.dst_ip,
        src_port=event.src_port,
        dst_port=event.dst_port,
        protocol=event.protocol,
        action=event.action,
        interface=event.interface,
        direction=event.direction,
        rule_id=event.rule_id,
        tracker_id=event.tracker_id,
        reason=event.reason,
        raw_log=event.raw_log,
    )
