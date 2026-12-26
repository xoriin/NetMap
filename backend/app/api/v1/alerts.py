import json
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_alert_write
from app.db.session import get_db
from app.models.alert_event import AlertEvent
from app.models.alert_rule import AlertRule
from app.models.device import Device
from app.models.monitor import Monitor
from app.models.notification_delivery import NotificationDelivery
from app.models.port_target import DevicePortTarget
from app.models.status_page import OPEN_INCIDENT_DEFAULT_EVENTS, StatusBreachStreak, StatusPage
from app.schemas.alert import (
    INCIDENT_NEVER_EVENTS,
    AlertEventRead,
    AlertRuleCreate,
    AlertRuleRead,
    AlertRuleUpdate,
    NotificationDeliveryRead,
)
from app.models.user import User
from app.services.alerting.service import AlertMonitorService
from app.services.monitors.service import StandaloneMonitorService
from app.services.status_pages import events as status_page_events
from app.services.notifications import (
    list_notification_profiles,
    load_notification_settings,
    send_notification_target,
)

router = APIRouter(prefix="/alerts", tags=["alerts"])


def _open_incident(event_type: str, wanted: bool) -> bool:
    return bool(wanted) and event_type not in INCIDENT_NEVER_EVENTS


def _to_read(rule: AlertRule) -> AlertRuleRead:
    return AlertRuleRead.model_validate(rule)


@router.get("/rules", response_model=list[AlertRuleRead])
def list_rules(
    _current_user: Annotated[User, Depends(require_alert_write)],
    db: Annotated[Session, Depends(get_db)],
) -> list[AlertRuleRead]:
    rules = db.scalars(select(AlertRule).order_by(AlertRule.created_at)).all()
    return [_to_read(r) for r in rules]


def _refresh_status_pages(db: Session) -> None:
    status_page_events.notify_pages_changed(db.scalars(select(StatusPage.id).order_by(StatusPage.id)).all())


@router.post("/rules", response_model=AlertRuleRead, status_code=status.HTTP_201_CREATED)
def create_rule(
    payload: AlertRuleCreate,
    _current_user: Annotated[User, Depends(require_alert_write)],
    db: Annotated[Session, Depends(get_db)],
) -> AlertRuleRead:
    if payload.device_id is not None:
        if not db.get(Device, payload.device_id):
            raise HTTPException(status_code=404, detail="Device not found")
    if payload.port_target_id is not None:
        if not db.get(DevicePortTarget, payload.port_target_id):
            raise HTTPException(status_code=404, detail="Service check not found")
    if payload.monitor_id is not None:
        if not db.get(Monitor, payload.monitor_id):
            raise HTTPException(status_code=404, detail="Monitor not found")
    rule = AlertRule(
        name=payload.name,
        enabled=payload.enabled,
        event_type=payload.event_type,
        device_id=payload.device_id,
        port_target_id=payload.port_target_id,
        monitor_id=payload.monitor_id,
        channels=json.dumps(payload.channels),
        cooldown_minutes=payload.cooldown_minutes,
        threshold_ms=payload.threshold_ms,
        loss_pct_threshold=payload.loss_pct_threshold,
        loss_window_minutes=payload.loss_window_minutes,
        open_incident=_open_incident(
            payload.event_type,
            payload.event_type in OPEN_INCIDENT_DEFAULT_EVENTS if payload.open_incident is None else payload.open_incident,
        ),
        incident_min_failures=payload.incident_min_failures,
    )
    db.add(rule)
    db.commit()
    db.refresh(rule)
    _refresh_status_pages(db)
    return _to_read(rule)


@router.patch("/rules/{rule_id}", response_model=AlertRuleRead)
def update_rule(
    rule_id: int,
    payload: AlertRuleUpdate,
    _current_user: Annotated[User, Depends(require_alert_write)],
    db: Annotated[Session, Depends(get_db)],
) -> AlertRuleRead:
    rule = db.get(AlertRule, rule_id)
    if not rule:
        raise HTTPException(status_code=404, detail="Alert rule not found")
    updates = payload.model_dump(exclude_unset=True)
    if "channels" in updates:
        updates["channels"] = json.dumps(updates["channels"])
    for key in ("open_incident", "incident_min_failures"):
        if key in updates and updates[key] is None:
            del updates[key]
    if "device_id" in updates and updates["device_id"] is not None:
        if not db.get(Device, updates["device_id"]):
            raise HTTPException(status_code=404, detail="Device not found")
    if "port_target_id" in updates and updates["port_target_id"] is not None:
        if not db.get(DevicePortTarget, updates["port_target_id"]):
            raise HTTPException(status_code=404, detail="Service check not found")
    if "monitor_id" in updates and updates["monitor_id"] is not None:
        if not db.get(Monitor, updates["monitor_id"]):
            raise HTTPException(status_code=404, detail="Monitor not found")
    for key, value in updates.items():
        setattr(rule, key, value)
    rule.open_incident = _open_incident(rule.event_type, rule.open_incident)
    if rule.event_type == "rtt_above" and rule.threshold_ms is None:
        raise HTTPException(status_code=422, detail="threshold_ms is required for rtt_above rules")
    if rule.event_type == "ping_loss_above" and rule.loss_pct_threshold is None:
        raise HTTPException(status_code=422, detail="loss_pct_threshold is required for ping_loss_above rules")
    if rule.event_type == "service_slow" and rule.threshold_ms is None:
        raise HTTPException(status_code=422, detail="threshold_ms is required for service_slow rules")
    if rule.event_type == "monitor_slow" and rule.threshold_ms is None:
        raise HTTPException(status_code=422, detail="threshold_ms is required for monitor_slow rules")
    db.commit()
    db.refresh(rule)
    _refresh_status_pages(db)
    return _to_read(rule)


@router.delete("/rules/{rule_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_rule(
    rule_id: int,
    _current_user: Annotated[User, Depends(require_alert_write)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    rule = db.get(AlertRule, rule_id)
    if not rule:
        raise HTTPException(status_code=404, detail="Alert rule not found")
    db.execute(delete(StatusBreachStreak).where(StatusBreachStreak.rule_id == rule.id))
    db.delete(rule)
    db.commit()
    _refresh_status_pages(db)


@router.post("/rules/{rule_id}/test", response_model=dict[str, str])
def test_rule(
    rule_id: int,
    _current_user: Annotated[User, Depends(require_alert_write)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, str]:
    rule = db.get(AlertRule, rule_id)
    if not rule:
        raise HTTPException(status_code=404, detail="Alert rule not found")

    channels = json.loads(rule.channels) if isinstance(rule.channels, str) else rule.channels
    if not channels:
        raise HTTPException(status_code=400, detail="Rule has no notification channels configured")

    notif_settings = load_notification_settings(db)
    profiles = {
        int(profile["id"]): profile
        for profile in list_notification_profiles(db, redacted=False)
    }
    app_name = AlertMonitorService._get_app_name(db)

    # Use the specific device if the rule targets one, otherwise use a placeholder
    if rule.device_id is not None:
        device = db.get(Device, rule.device_id)
        if device:
            label = device.display_name or device.hostname or device.ip_address
            ip = device.ip_address
        else:
            label = f"Device #{rule.device_id}"
            ip = "unknown"
    else:
        label = "Example Device"
        ip = "192.0.2.1"

    if rule.port_target_id is not None:
        port_target = db.get(DevicePortTarget, rule.port_target_id)
        service_label = port_target.label if port_target else f"Service check #{rule.port_target_id}"
    else:
        service_label = "Example Service"

    # Build using the same format as a real alert, but prefixed with [TEST]
    event_status_map = {
        "device_offline": "offline",
        "device_online": "online",
        "device_warning": "warning",
        "any_status_change": "offline",
        "device_unexpected_state": "offline",
        "device_expected_state_restored": "online",
        "device_lookup_failed": "unknown",
        "device_lookup_restored": "online",
        "rtt_above": "online",
        "device_flapping": "online",
        "ping_loss_above": "online",
        "service_down": "offline",
        "service_slow": "online",
        "monitor_down": "offline",
        "monitor_slow": "online",
        "monitor_certificate_expiry": "online",
    }
    status = event_status_map.get(rule.event_type, "unknown")
    threshold = rule.threshold_ms or 100
    loss_threshold = rule.loss_pct_threshold or 50.0

    if rule.event_type in ("monitor_down", "monitor_slow", "monitor_certificate_expiry"):
        if rule.monitor_id is not None:
            monitor = db.get(Monitor, rule.monitor_id)
            monitor_name = monitor.name if monitor else f"Monitor #{rule.monitor_id}"
            monitor_url = monitor.url if monitor else "https://example.com"
        else:
            monitor_name, monitor_url = "Example Monitor", "https://example.com"
        body = StandaloneMonitorService._build_message(
            rule.event_type, monitor_name, monitor_url, status, app_name,
            response_time_ms=float(threshold) + 25, threshold_ms=threshold,
            certificate_days_remaining=7,
        )
    else:
        body = AlertMonitorService._build_message(
            rule.event_type, label, ip, status, app_name,
            rtt_ms=float(threshold) + 25, threshold_ms=threshold, flap_count=5,
            loss_pct=loss_threshold + 10, loss_pct_threshold=loss_threshold,
            service_label=service_label,
            expected_status=device.expected_status if rule.device_id is not None and device else "online",
        )
    message = f"[TEST] {body}"

    results: dict[str, str] = {}
    for channel in channels:
        results[channel] = send_notification_target(channel, message, notif_settings, profiles)

    return results


@router.get("/deliveries", response_model=list[NotificationDeliveryRead])
def list_deliveries(
    _current_user: Annotated[User, Depends(require_alert_write)],
    db: Annotated[Session, Depends(get_db)],
    limit: int = 100,
) -> list[NotificationDeliveryRead]:
    q = select(NotificationDelivery).order_by(NotificationDelivery.sent_at.desc(), NotificationDelivery.id.desc()).limit(min(limit, 500))
    return list(db.scalars(q))


@router.get("/events", response_model=list[AlertEventRead])
def list_events(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    device_id: int | None = None,
    limit: int = 100,
) -> list[AlertEventRead]:
    q = select(AlertEvent).order_by(AlertEvent.fired_at.desc()).limit(min(limit, 500))
    if device_id is not None:
        q = q.where(AlertEvent.device_id == device_id)
    return list(db.scalars(q))
