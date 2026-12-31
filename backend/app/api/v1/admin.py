from datetime import datetime, timezone
import json
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_device_catalog_manage, require_notification_manage, require_super_admin, require_user_manage
from app.core.config import settings
from app.core.runtime_security import https_security_warnings
from app.schemas.runtime_security import RuntimeSecurityStatusRead
from app.db.session import get_db
from app.models.device import Device
from app.models.device_type import DeviceType
from app.models.system_setting import SystemSetting
from app.models.user import User
from app.services.audit.service import write_audit
from app.api.v1.status_pages import DEFAULT_CSS_KEY, checked_css
from app.schemas.admin import (
    CloudProviderCreate,
    CloudProviderRead,
    CloudProviderUpdate,
    DeviceTypeColorsUpdate,
    DeviceTypeCreate,
    DeviceTypeRead,
    DeviceTypeUpdate,
    EmailBrandingSettings,
    EmailBrandingSettingsUpdate,
    NotificationSettings,
    NotificationSettingsUpdate,
    PermissionMeta,
    RoleCreate,
    RolePermissionsResponse,
    RolePermissionsUpdate,
    PublicSettingsRead,
    StatusPageDefaultCss,
    SystemSettingsRead,
    SystemSettingsUpdate,
    TestNotificationRequest,
    normalize_device_type_value,
)
from app.models.cloud import CloudProvider
from app.models.external_ip import ExternalProviderAccount
from app.services.cloud_providers import provider_key
from app.schemas.notification import (
    NotificationProfileCreate,
    NotificationProfileRead,
    NotificationProfileUpdate,
)
from app.services.notifications import (
    NOTIFICATION_DEFAULTS,
    _REDACTED,
    _SECRET_FIELDS,
    create_notification_profile,
    get_notification_profile,
    list_notification_profiles,
    load_notification_settings,
    load_notification_settings_redacted,
    save_notification_setting,
    send_notification,
    send_notification_profile,
    update_notification_profile,
)
from app.services.email_templates import EMAIL_BRANDING_DEFAULTS, load_email_branding_settings, render_email_preview_html
from app.services.rbac.permissions import (
    BUILT_IN_ROLES,
    PERMISSION_KEYS,
    PERMISSION_META,
    add_role,
    delete_role,
    dump_to_json,
    get_all_permissions,
    set_role_permissions,
)

router = APIRouter(prefix="/admin", tags=["admin"])

DEFAULTS: dict[str, str] = {
    "app_name": "NetMap",
    "login_message": "",
    "announcement": "",
    "support_email": "",
    "support_url": "",
    "live_ping_enabled": "true",
    "monitor_interval_seconds": "300",
    "idle_timeout_minutes": "0",
    "active_network_public_targets_enabled": str(settings.active_network_public_targets_enabled).lower(),
    "ip_reservation_default_expiry_enabled": "true",
    "ip_reservation_reminder_enabled": "false",
    "ip_reservation_reminder_days": "3",
    "ip_reservation_reminder_channels": "[]",
    "backup_schedule_enabled": "false",
    "backup_schedule_interval_hours": "24",
    "backup_retention_count": "7",
    "backup_filename_prefix": "netmap-backup",
    "backup_date_format": "yyyy-MM-dd",
    "totp_required": "off",
    "new_device_alerts_enabled": "true",
    "monitoring_delay_emails_enabled": "false",
    "notice_feed_enabled": "true",
}

BUILT_IN_DEVICE_TYPES: tuple[DeviceTypeRead, ...] = (
    DeviceTypeRead(value="router", label="Router", icon="router", is_builtin=True),
    DeviceTypeRead(value="switch", label="Switch", icon="switch", is_builtin=True),
    DeviceTypeRead(value="firewall", label="Firewall", icon="firewall", is_builtin=True),
    DeviceTypeRead(value="server", label="Server", icon="server", is_builtin=True),
    DeviceTypeRead(value="wireless", label="Wireless", icon="wireless", is_builtin=True),
    DeviceTypeRead(value="workstation", label="Workstation", icon="workstation", is_builtin=True),
    DeviceTypeRead(value="database", label="Database", icon="database", is_builtin=True),
    DeviceTypeRead(value="nas", label="NAS", icon="nas", is_builtin=True),
    DeviceTypeRead(value="camera", label="Camera", icon="camera", is_builtin=True),
    DeviceTypeRead(value="printer", label="Printer", icon="printer", is_builtin=True),
    DeviceTypeRead(value="iot", label="IoT", icon="iot", is_builtin=True),
    DeviceTypeRead(value="hypervisor", label="Hypervisor", icon="hypervisor", is_builtin=True),
    DeviceTypeRead(value="phone", label="Phone", icon="phone", is_builtin=True),
    DeviceTypeRead(value="vpn", label="VPN", icon="vpn", is_builtin=True),
    DeviceTypeRead(value="cloud", label="Cloud", icon="cloud", is_builtin=True),
    DeviceTypeRead(value="other", label="Other", icon="device", is_builtin=True),
    DeviceTypeRead(value="unknown", label="Unknown", icon="unknown", is_builtin=True),
)
BUILT_IN_DEVICE_TYPE_VALUES = {row.value for row in BUILT_IN_DEVICE_TYPES}


def _load(db: Session, defaults: dict[str, str]) -> dict[str, str]:
    rows = db.scalars(select(SystemSetting)).all()
    result = dict(defaults)
    for row in rows:
        if row.key in result:
            result[row.key] = row.value
    return result


def _save(db: Session, defaults: dict[str, str], updates: dict[str, str | None]) -> None:
    now = datetime.now(timezone.utc)
    for key, value in updates.items():
        if key not in defaults:
            continue
        str_value = "" if value is None else str(value)
        existing = db.get(SystemSetting, key)
        if existing:
            existing.value = str_value
            existing.updated_at = now
        else:
            db.add(SystemSetting(key=key, value=str_value, updated_at=now))
    db.commit()


def load_settings(db: Session) -> dict[str, str]:
    return _load(db, DEFAULTS)


DEVICE_TYPE_COLORS_KEY = "device_type_colors"


def _load_device_type_colors(db: Session) -> dict[str, str]:
    """Colour per device type value. Kept in system_settings rather than on
    `device_types` because built-in types are code constants with no DB row."""
    row = db.get(SystemSetting, DEVICE_TYPE_COLORS_KEY)
    if row is None or not row.value:
        return {}
    try:
        parsed = json.loads(row.value)
    except ValueError:
        return {}
    if not isinstance(parsed, dict):
        return {}
    return {str(key): str(value) for key, value in parsed.items() if isinstance(value, str)}


def _device_type_read(row: DeviceType) -> DeviceTypeRead:
    return DeviceTypeRead(
        id=row.id,
        value=row.value,
        label=row.label,
        icon=row.icon or "device",
        is_builtin=row.is_builtin,
    )


def _list_device_types(db: Session) -> list[DeviceTypeRead]:
    colors = _load_device_type_colors(db)
    custom = [_device_type_read(row) for row in db.scalars(select(DeviceType).order_by(DeviceType.label)).all()]
    custom_by_value = {row.value: row for row in custom}
    merged = [
        *BUILT_IN_DEVICE_TYPES,
        *[row for row in custom if row.value not in BUILT_IN_DEVICE_TYPE_VALUES and row.value in custom_by_value],
    ]
    # Copy the built-in constants so stamping a colour never mutates them.
    return [entry.model_copy(update={"color": colors.get(entry.value)}) for entry in merged]


@router.get("/device-types", response_model=list[DeviceTypeRead])
def list_device_types(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[DeviceTypeRead]:
    return _list_device_types(db)


def _cloud_provider_read(row: CloudProvider) -> CloudProviderRead:
    try:
        aliases = json.loads(row.aliases) if row.aliases else []
    except (TypeError, ValueError):
        aliases = []
    return CloudProviderRead(
        id=row.id, key=row.key, name=row.name,
        aliases=aliases if isinstance(aliases, list) else [],
        icon=row.icon or "cloud", icon_data=row.icon_data, builtin=bool(row.builtin),
    )


@router.get("/cloud-providers", response_model=list[CloudProviderRead])
def list_cloud_providers(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[CloudProviderRead]:
    return [_cloud_provider_read(row) for row in db.scalars(select(CloudProvider).order_by(CloudProvider.name)).all()]


@router.post("/cloud-providers", response_model=CloudProviderRead, status_code=status.HTTP_201_CREATED)
def create_cloud_provider(
    payload: CloudProviderCreate,
    _current_user: Annotated[User, Depends(require_device_catalog_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> CloudProviderRead:
    key = provider_key(payload.name)
    if not key:
        raise HTTPException(status_code=422, detail="Provider name must contain a letter or number")
    if db.scalar(select(CloudProvider).where(CloudProvider.key == key)) is not None:
        raise HTTPException(status_code=409, detail="Cloud provider already exists")
    row = CloudProvider(
        key=key, name=payload.name, aliases=json.dumps(payload.aliases),
        icon=payload.icon, icon_data=payload.icon_data, builtin=False,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return _cloud_provider_read(row)


@router.put("/cloud-providers/{key}", response_model=CloudProviderRead)
def update_cloud_provider(
    key: str,
    payload: CloudProviderUpdate,
    _current_user: Annotated[User, Depends(require_device_catalog_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> CloudProviderRead:
    row = db.scalar(select(CloudProvider).where(CloudProvider.key == key))
    if row is None:
        raise HTTPException(status_code=404, detail="Cloud provider not found")
    next_key = provider_key(payload.name)
    clash = db.scalar(select(CloudProvider).where(CloudProvider.key == next_key, CloudProvider.id != row.id))
    if clash is not None:
        raise HTTPException(status_code=409, detail="Cloud provider already exists")
    # A built-in keeps its stable key so existing references survive a rename.
    if not row.builtin:
        row.key = next_key
    row.name = payload.name
    row.aliases = json.dumps(payload.aliases)
    row.icon = payload.icon
    row.icon_data = payload.icon_data
    db.commit()
    db.refresh(row)
    return _cloud_provider_read(row)


@router.delete("/cloud-providers/{key}", status_code=status.HTTP_204_NO_CONTENT)
def delete_cloud_provider(
    key: str,
    _current_user: Annotated[User, Depends(require_device_catalog_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    row = db.scalar(select(CloudProvider).where(CloudProvider.key == key))
    if row is None:
        raise HTTPException(status_code=404, detail="Cloud provider not found")
    # Built-ins are deletable too: they are only a convenience seed from migration 0068,
    # not a fixed set, and an install that uses neither AWS nor Azure should not be stuck
    # with them in every provider picker. The seed runs once (recorded in the migrations
    # table), so a deleted built-in stays deleted across restarts.
    # Accounts remain attached to their locations when a provider is removed.
    for account in db.scalars(select(ExternalProviderAccount).where(ExternalProviderAccount.provider_id == row.id)).all():
        account.provider_id = None
    # `cloud_assets` (like the legacy pool tables) is part of the frozen rollback
    # snapshot and must not be written to (see `delete_external_account`).
    db.delete(row)
    db.commit()


@router.put("/device-type-colors", response_model=list[DeviceTypeRead])
def update_device_type_colors(
    payload: DeviceTypeColorsUpdate,
    _current_user: Annotated[User, Depends(require_device_catalog_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> list[DeviceTypeRead]:
    """Replace the whole colour map. Values not listed fall back to the
    name-derived automatic colour on the client."""
    known = {entry.value for entry in _list_device_types(db)}
    unknown = set(payload.colors) - known
    if unknown:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unknown device type(s): {', '.join(sorted(unknown))}",
        )
    now = datetime.now(timezone.utc)
    serialized = json.dumps(payload.colors)
    existing = db.get(SystemSetting, DEVICE_TYPE_COLORS_KEY)
    if existing:
        existing.value = serialized
        existing.updated_at = now
    else:
        db.add(SystemSetting(key=DEVICE_TYPE_COLORS_KEY, value=serialized, updated_at=now))
    db.commit()
    return _list_device_types(db)


@router.post("/device-types", response_model=DeviceTypeRead, status_code=status.HTTP_201_CREATED)
def create_device_type(
    payload: DeviceTypeCreate,
    _current_user: Annotated[User, Depends(require_device_catalog_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> DeviceTypeRead:
    value = payload.value or normalize_device_type_value(payload.label)
    if value in BUILT_IN_DEVICE_TYPE_VALUES:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Device type already exists")
    existing = db.scalar(select(DeviceType).where(DeviceType.value == value))
    if existing:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Device type already exists")
    row = DeviceType(value=value, label=payload.label, icon=payload.icon or "device", is_builtin=False)
    db.add(row)
    db.commit()
    db.refresh(row)
    return _device_type_read(row)


@router.put("/device-types/{value}", response_model=DeviceTypeRead)
@router.patch("/device-types/{value}", response_model=DeviceTypeRead)
def update_device_type(
    value: str,
    payload: DeviceTypeUpdate,
    _current_user: Annotated[User, Depends(require_device_catalog_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> DeviceTypeRead:
    normalized = normalize_device_type_value(value)
    if normalized in BUILT_IN_DEVICE_TYPE_VALUES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Built-in device types cannot be edited")
    row = db.scalar(select(DeviceType).where(DeviceType.value == normalized))
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Device type not found")

    updates = payload.model_dump(exclude_unset=True)
    next_value = updates.get("value") or row.value
    if next_value in BUILT_IN_DEVICE_TYPE_VALUES:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Device type already exists")
    if next_value != row.value:
        existing = db.scalar(select(DeviceType.id).where(DeviceType.value == next_value).limit(1))
        if existing is not None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Device type already exists")
        db.execute(update(Device).where(Device.device_type == row.value).values(device_type=next_value))
        row.value = next_value

    if "label" in updates and updates["label"] is not None:
        row.label = updates["label"]
    if "icon" in updates and updates["icon"] is not None:
        row.icon = updates["icon"]
    row.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(row)
    return _device_type_read(row)


@router.delete("/device-types/{value}", status_code=status.HTTP_204_NO_CONTENT)
def delete_device_type(
    value: str,
    _current_user: Annotated[User, Depends(require_device_catalog_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    normalized = normalize_device_type_value(value)
    if normalized in BUILT_IN_DEVICE_TYPE_VALUES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Built-in device types cannot be deleted")
    row = db.scalar(select(DeviceType).where(DeviceType.value == normalized))
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Device type not found")
    in_use = db.scalar(select(Device.id).where(Device.device_type == normalized).limit(1))
    if in_use is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Device type is in use")
    db.delete(row)
    db.commit()


@router.get("/runtime-security", response_model=RuntimeSecurityStatusRead)
def get_runtime_security(
    _current_user: Annotated[User, Depends(require_super_admin)],
    db: Annotated[Session, Depends(get_db)],
) -> RuntimeSecurityStatusRead:
    from app.services.monitoring import loop_health
    from app.services.oidc.config import oidc_security_warnings

    return RuntimeSecurityStatusRead(
        warnings=https_security_warnings() + oidc_security_warnings(db), monitoring=loop_health.warnings(),
    )


@router.get("/settings/public", response_model=PublicSettingsRead)
def get_public_settings(db: Annotated[Session, Depends(get_db)]) -> PublicSettingsRead:
    return PublicSettingsRead(**load_settings(db))


@router.get("/settings/app", response_model=SystemSettingsRead)
def get_app_settings(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> SystemSettingsRead:
    return SystemSettingsRead(**load_settings(db))


@router.get("/settings", response_model=SystemSettingsRead)
def get_settings(
    _current_user: Annotated[User, Depends(require_super_admin)],
    db: Annotated[Session, Depends(get_db)],
) -> SystemSettingsRead:
    return SystemSettingsRead(**load_settings(db))


@router.put("/settings", response_model=SystemSettingsRead)
def update_settings(
    payload: SystemSettingsUpdate,
    current_user: Annotated[User, Depends(require_super_admin)],
    db: Annotated[Session, Depends(get_db)],
) -> SystemSettingsRead:
    updates = payload.model_dump(exclude_unset=True)
    if "ip_reservation_reminder_channels" in updates and updates["ip_reservation_reminder_channels"] is not None:
        updates["ip_reservation_reminder_channels"] = json.dumps(updates["ip_reservation_reminder_channels"])
    if updates.get("new_device_alerts_enabled") is not None:
        previous = load_settings(db)["new_device_alerts_enabled"] == "true"
        if updates["new_device_alerts_enabled"] != previous:
            write_audit(
                db,
                action="admin.new_device_alerts_changed",
                actor_user_id=current_user.id,
                detail=f"enabled={str(updates['new_device_alerts_enabled']).lower()}",
            )
        updates["new_device_alerts_enabled"] = str(updates["new_device_alerts_enabled"]).lower()
    if updates.get("monitoring_delay_emails_enabled") is not None:
        if updates["monitoring_delay_emails_enabled"] != (load_settings(db)["monitoring_delay_emails_enabled"] == "true"):
            write_audit(
                db,
                action="admin.monitoring_delay_emails_changed",
                actor_user_id=current_user.id,
                detail=f"enabled={str(updates['monitoring_delay_emails_enabled']).lower()}",
            )
        updates["monitoring_delay_emails_enabled"] = str(updates["monitoring_delay_emails_enabled"]).lower()
    if updates.get("notice_feed_enabled") is not None:
        if updates["notice_feed_enabled"] != (load_settings(db)["notice_feed_enabled"] == "true"):
            write_audit(
                db,
                action="admin.notice_feed_changed",
                actor_user_id=current_user.id,
                detail=f"enabled={str(updates['notice_feed_enabled']).lower()}",
            )
        updates["notice_feed_enabled"] = str(updates["notice_feed_enabled"]).lower()
    if updates.get("totp_required") is not None:
        previous = load_settings(db)["totp_required"]
        if updates["totp_required"] != previous:
            write_audit(
                db,
                action="admin.totp_required_changed",
                actor_user_id=current_user.id,
                detail=f"from={previous} to={updates['totp_required']}",
            )
    _save(db, DEFAULTS, updates)
    return SystemSettingsRead(**load_settings(db))


@router.get("/status-page-default-css", response_model=StatusPageDefaultCss)
def get_status_page_default_css(
    _current_user: Annotated[User, Depends(require_super_admin)],
    db: Annotated[Session, Depends(get_db)],
) -> StatusPageDefaultCss:
    row = db.get(SystemSetting, DEFAULT_CSS_KEY)
    return StatusPageDefaultCss(css=row.value if row and row.value else None)


@router.put("/status-page-default-css", response_model=StatusPageDefaultCss)
def update_status_page_default_css(
    payload: StatusPageDefaultCss,
    current_user: Annotated[User, Depends(require_super_admin)],
    db: Annotated[Session, Depends(get_db)],
) -> StatusPageDefaultCss:
    css = checked_css(payload.css)
    row = db.get(SystemSetting, DEFAULT_CSS_KEY)
    if css is None:
        if row is not None:
            db.delete(row)
    elif row is not None:
        row.value = css
        row.updated_at = datetime.now(timezone.utc)
    else:
        db.add(SystemSetting(key=DEFAULT_CSS_KEY, value=css, updated_at=datetime.now(timezone.utc)))
    write_audit(db, "admin.status_page_default_css_changed", current_user.id, detail=f"bytes={len(css or '')}")
    db.commit()
    return StatusPageDefaultCss(css=css)


@router.get("/notification-settings", response_model=NotificationSettings)
def get_notification_settings(
    _current_user: Annotated[User, Depends(require_notification_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> NotificationSettings:
    return NotificationSettings(**load_notification_settings_redacted(db))


@router.put("/notification-settings", response_model=NotificationSettings)
def update_notification_settings(
    payload: NotificationSettingsUpdate,
    _current_user: Annotated[User, Depends(require_notification_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> NotificationSettings:
    updates = payload.model_dump(exclude_unset=True)
    secret_updates = {k: v for k, v in updates.items() if k in _SECRET_FIELDS and v is not None and v != _REDACTED}
    non_secret_updates = {k: v for k, v in updates.items() if k not in _SECRET_FIELDS}
    _save(db, NOTIFICATION_DEFAULTS, non_secret_updates)
    for key, value in secret_updates.items():
        save_notification_setting(db, key, value)
    db.commit()
    return NotificationSettings(**load_notification_settings_redacted(db))


@router.get("/email-branding", response_model=EmailBrandingSettings)
def get_email_branding(
    _current_user: Annotated[User, Depends(require_super_admin)],
    db: Annotated[Session, Depends(get_db)],
) -> EmailBrandingSettings:
    return EmailBrandingSettings(**load_email_branding_settings(db))


@router.put("/email-branding", response_model=EmailBrandingSettings)
def update_email_branding(
    payload: EmailBrandingSettingsUpdate,
    _current_user: Annotated[User, Depends(require_super_admin)],
    db: Annotated[Session, Depends(get_db)],
) -> EmailBrandingSettings:
    updates = payload.model_dump(exclude_unset=True)
    _save(db, EMAIL_BRANDING_DEFAULTS, updates)
    return EmailBrandingSettings(**load_email_branding_settings(db))


@router.post("/email-branding/preview")
def preview_email_branding(
    payload: EmailBrandingSettingsUpdate,
    _current_user: Annotated[User, Depends(require_super_admin)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, str]:
    """Render unsaved branding through the real email template without persisting it."""
    settings = load_email_branding_settings(db)
    for key, value in payload.model_dump(exclude_unset=True).items():
        if value is not None:
            settings[key] = str(value).lower() if isinstance(value, bool) else str(value)
    return {"html": render_email_preview_html(settings)}


@router.post("/notifications/test")
def test_notification(
    payload: TestNotificationRequest,
    _current_user: Annotated[User, Depends(require_notification_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, str]:
    result = send_notification(payload.channel, payload.message, load_notification_settings(db))
    return {"status": result}


@router.get("/notification-profiles", response_model=list[NotificationProfileRead])
def list_notification_profiles_endpoint(
    _current_user: Annotated[User, Depends(require_notification_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> list[NotificationProfileRead]:
    return [NotificationProfileRead(**profile) for profile in list_notification_profiles(db, redacted=True)]


@router.post("/notification-profiles", response_model=NotificationProfileRead, status_code=status.HTTP_201_CREATED)
def create_notification_profile_endpoint(
    payload: NotificationProfileCreate,
    _current_user: Annotated[User, Depends(require_notification_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> NotificationProfileRead:
    profile = create_notification_profile(
        db,
        name=payload.name,
        provider=payload.provider,
        enabled=payload.enabled,
        config=payload.config,
    )
    return NotificationProfileRead(**get_notification_profile(db, profile.id, redacted=True))


@router.patch("/notification-profiles/{profile_id}", response_model=NotificationProfileRead)
def update_notification_profile_endpoint(
    profile_id: int,
    payload: NotificationProfileUpdate,
    _current_user: Annotated[User, Depends(require_notification_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> NotificationProfileRead:
    from app.models.notification_profile import NotificationProfile

    profile = db.get(NotificationProfile, profile_id)
    if not profile:
        raise HTTPException(status_code=404, detail="Notification profile not found")
    update_notification_profile(db, profile, payload.model_dump(exclude_unset=True))
    return NotificationProfileRead(**get_notification_profile(db, profile_id, redacted=True))


@router.delete("/notification-profiles/{profile_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_notification_profile_endpoint(
    profile_id: int,
    _current_user: Annotated[User, Depends(require_notification_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    from app.models.notification_profile import NotificationProfile

    profile = db.get(NotificationProfile, profile_id)
    if not profile:
        raise HTTPException(status_code=404, detail="Notification profile not found")
    db.delete(profile)
    db.commit()


@router.post("/notification-profiles/{profile_id}/test")
def test_notification_profile_endpoint(
    profile_id: int,
    _current_user: Annotated[User, Depends(require_notification_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, str]:
    profile = get_notification_profile(db, profile_id, redacted=False)
    if not profile:
        raise HTTPException(status_code=404, detail="Notification profile not found")
    result = send_notification_profile(
        profile,
        "NetMap test notification",
        branding=load_email_branding_settings(db),
    )
    return {"status": result}


@router.get("/role-permissions", response_model=RolePermissionsResponse)
def get_role_permissions(
    _current_user: Annotated[User, Depends(require_user_manage)],
) -> RolePermissionsResponse:
    return RolePermissionsResponse(
        permissions=[
            PermissionMeta(key=k, **PERMISSION_META[k])
            for k in PERMISSION_KEYS
        ],
        roles=get_all_permissions(),
    )


@router.put("/role-permissions", response_model=RolePermissionsResponse)
def update_role_permissions(
    payload: RolePermissionsUpdate,
    _current_user: Annotated[User, Depends(require_super_admin)],
    db: Annotated[Session, Depends(get_db)],
) -> RolePermissionsResponse:
    existing_roles = get_all_permissions()
    for role, perms in payload.roles.items():
        if role != "SuperAdmin" and role in existing_roles:
            set_role_permissions(role, perms)
    now = datetime.now(timezone.utc)
    existing = db.get(SystemSetting, "role_permissions")
    if existing:
        existing.value = dump_to_json()
        existing.updated_at = now
    else:
        db.add(SystemSetting(key="role_permissions", value=dump_to_json(), updated_at=now))
    db.commit()
    return RolePermissionsResponse(
        permissions=[
            PermissionMeta(key=k, **PERMISSION_META[k])
            for k in PERMISSION_KEYS
        ],
        roles=get_all_permissions(),
    )


def _persist_roles(db: Session) -> None:
    now = datetime.now(timezone.utc)
    existing = db.get(SystemSetting, "role_permissions")
    if existing:
        existing.value = dump_to_json()
        existing.updated_at = now
    else:
        db.add(SystemSetting(key="role_permissions", value=dump_to_json(), updated_at=now))
    db.commit()


def _role_permissions_response() -> RolePermissionsResponse:
    return RolePermissionsResponse(
        permissions=[PermissionMeta(key=k, **PERMISSION_META[k]) for k in PERMISSION_KEYS],
        roles=get_all_permissions(),
    )


@router.post("/roles", response_model=RolePermissionsResponse, status_code=status.HTTP_201_CREATED)
def create_role(
    payload: RoleCreate,
    _current_user: Annotated[User, Depends(require_super_admin)],
    db: Annotated[Session, Depends(get_db)],
) -> RolePermissionsResponse:
    if payload.name in BUILT_IN_ROLES:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Cannot create a built-in role")
    add_role(payload.name)
    _persist_roles(db)
    return _role_permissions_response()


@router.delete("/roles/{name}", response_model=RolePermissionsResponse)
def delete_role_endpoint(
    name: str,
    _current_user: Annotated[User, Depends(require_super_admin)],
    db: Annotated[Session, Depends(get_db)],
) -> RolePermissionsResponse:
    if name in BUILT_IN_ROLES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot delete a built-in role")
    delete_role(name)
    # Reassign any users with this role to Viewer
    from app.models.user import User as UserModel
    from sqlalchemy import update as sa_update
    db.execute(sa_update(UserModel).where(UserModel.role == name).values(role="Viewer"))
    _persist_roles(db)
    return _role_permissions_response()
