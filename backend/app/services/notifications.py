import ipaddress
import json
import logging
import smtplib
import socket
import ssl
import urllib.error
import urllib.request
from datetime import datetime
from functools import partial
from typing import Any, Callable
from urllib.parse import urlparse, urlunparse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.services.email_templates import (
    EmailContent,
    branding_subset,
    build_email_message,
    load_email_branding_settings,
    split_headline,
)

logger = logging.getLogger(__name__)


NOTIFICATION_DEFAULTS: dict[str, str] = {
    "ntfy_url": "",
    "ntfy_token": "",
    "telegram_bot_token": "",
    "telegram_chat_id": "",
    "signal_url": "",
    "signal_number": "",
    "signal_recipient": "",
    "smtp_host": "",
    "smtp_port": "587",
    "smtp_user": "",
    "smtp_password": "",
    "smtp_from": "",
    "smtp_to": "",
    "smtp_tls": "true",
}

# Fields whose values are encrypted at rest and redacted in API responses.
_SECRET_FIELDS = frozenset({"ntfy_token", "telegram_bot_token", "smtp_password"})
_PROFILE_SECRET_KEYS = frozenset({
    "url",
    "ntfy_token",
    "telegram_bot_token",
    "signal_number",
    "signal_recipient",
    "smtp_password",
    "webhook_url",
    "webhook_token",
})
_REDACTED = "__redacted__"
_ENC_PREFIX = "enc:"
LEGACY_CHANNELS = ("smtp", "ntfy", "telegram", "signal")

_PRIVATE_NETWORKS = [
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("fc00::/7"),
    ipaddress.ip_network("fe80::/10"),
]


def _is_private_hostname(hostname: str) -> bool:
    try:
        addr = socket.getaddrinfo(hostname, None)[0][4][0]
        ip = ipaddress.ip_address(addr)
        return any(ip in net for net in _PRIVATE_NETWORKS)
    except (socket.gaierror, ValueError, OSError):
        return True  # fail closed — treat unresolvable as private


def _validate_outbound_url(url: str) -> None:
    from app.core.config import settings as app_settings
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise ValueError(f"Notification URL scheme must be http or https (got {parsed.scheme!r})")
    if not parsed.hostname:
        raise ValueError("Notification URL has no hostname")
    if app_settings.notification_block_private_targets and _is_private_hostname(parsed.hostname):
        raise ValueError(
            "Outbound requests to private/loopback addresses are blocked "
            "(NOTIFICATION_BLOCK_PRIVATE_TARGETS=true)"
        )


def _validate_smtp_host(host: str) -> None:
    from app.core.config import settings as app_settings
    if app_settings.notification_block_private_targets and _is_private_hostname(host):
        raise ValueError(
            "SMTP connections to private/loopback addresses are blocked "
            "(NOTIFICATION_BLOCK_PRIVATE_TARGETS=true)"
        )


def _encrypt(value: str) -> str:
    from app.core.secrets import encrypt_secret
    return _ENC_PREFIX + encrypt_secret(value)


def _decrypt(value: str) -> str:
    if value.startswith(_ENC_PREFIX):
        from app.core.secrets import decrypt_secret
        return decrypt_secret(value[len(_ENC_PREFIX):])
    return value


def _encrypt_profile_config(config: dict[str, Any]) -> str:
    return _encrypt(json.dumps(config, separators=(",", ":")))


def _decrypt_profile_config(value: str) -> dict[str, Any]:
    if not value:
        return {}
    try:
        decoded = _decrypt(value)
        data = json.loads(decoded)
        return data if isinstance(data, dict) else {}
    except Exception:
        logger.warning("Failed to decode notification profile config", exc_info=True)
        return {}


def _redact_profile_config(config: dict[str, Any]) -> dict[str, Any]:
    redacted = dict(config)
    for key in _PROFILE_SECRET_KEYS:
        if redacted.get(key):
            redacted[key] = _REDACTED
    return redacted


def _merge_profile_config(existing: dict[str, Any], updates: dict[str, Any]) -> dict[str, Any]:
    merged = dict(existing)
    for key, value in updates.items():
        if key in _PROFILE_SECRET_KEYS and value == _REDACTED:
            continue
        merged[key] = value
    return merged


def _profile_to_dict(profile, *, redacted: bool) -> dict[str, Any]:
    config = _decrypt_profile_config(profile.config_json)
    return {
        "id": profile.id,
        "name": profile.name,
        "provider": profile.provider,
        "enabled": profile.enabled,
        "config": _redact_profile_config(config) if redacted else config,
        "created_at": profile.created_at,
        "updated_at": profile.updated_at,
    }


def load_notification_settings(db: Session) -> dict[str, str]:
    """Load and decrypt notification settings for internal use (sending notifications)."""
    from app.models.system_setting import SystemSetting
    rows = db.scalars(select(SystemSetting)).all()
    result = dict(NOTIFICATION_DEFAULTS)
    for row in rows:
        if row.key in result:
            result[row.key] = _decrypt(row.value) if row.key in _SECRET_FIELDS else row.value
    result.update(load_email_branding_settings(db))
    return result


def _load_account_email_settings(db: Session) -> dict[str, str]:
    """Resolve SMTP settings for account emails from profiles, then legacy settings."""
    from app.models.notification_profile import NotificationProfile

    profiles = db.scalars(
        select(NotificationProfile)
        .where(
            NotificationProfile.provider == "smtp",
            NotificationProfile.enabled.is_(True),
        )
        .order_by(NotificationProfile.id)
    ).all()
    for profile in profiles:
        config = _decrypt_profile_config(profile.config_json)
        if not str(config.get("smtp_host", "")).strip():
            continue
        settings = dict(NOTIFICATION_DEFAULTS)
        for key in settings:
            if key.startswith("smtp_") and key in config:
                value = config[key]
                settings[key] = "" if value is None else str(value)
        settings.update(load_email_branding_settings(db))
        return settings

    return load_notification_settings(db)


def load_notification_settings_redacted(db: Session) -> dict[str, str]:
    """Load notification settings for API responses — secrets are redacted."""
    from app.models.system_setting import SystemSetting
    rows = db.scalars(select(SystemSetting)).all()
    result = dict(NOTIFICATION_DEFAULTS)
    stored: dict[str, str] = {}
    for row in rows:
        if row.key in result:
            stored[row.key] = row.value
    for key in result:
        raw = stored.get(key, "")
        if key in _SECRET_FIELDS:
            result[key] = _REDACTED if raw else ""
        else:
            result[key] = raw
    return result


def save_notification_setting(db: Session, key: str, value: str) -> None:
    """Encrypt secret fields before persisting."""
    from datetime import datetime, timezone
    from app.models.system_setting import SystemSetting
    stored_value = _encrypt(value) if key in _SECRET_FIELDS and value and value != _REDACTED else value
    now = datetime.now(timezone.utc)
    existing = db.get(SystemSetting, key)
    if existing:
        existing.value = stored_value
        existing.updated_at = now
    else:
        db.add(SystemSetting(key=key, value=stored_value, updated_at=now))


def list_notification_profiles(
    db: Session, *, redacted: bool = True, migrate_legacy: bool = True,
) -> list[dict[str, Any]]:
    from app.models.notification_profile import NotificationProfile

    if migrate_legacy:
        _ensure_legacy_notification_profiles(db)
    profiles = db.scalars(select(NotificationProfile).order_by(NotificationProfile.name)).all()
    return [_profile_to_dict(profile, redacted=redacted) for profile in profiles]


def get_notification_profile(db: Session, profile_id: int, *, redacted: bool = True) -> dict[str, Any] | None:
    from app.models.notification_profile import NotificationProfile

    profile = db.get(NotificationProfile, profile_id)
    if not profile:
        return None
    return _profile_to_dict(profile, redacted=redacted)


def create_notification_profile(
    db: Session,
    *,
    name: str,
    provider: str,
    enabled: bool,
    config: dict[str, Any],
):
    from app.models.notification_profile import NotificationProfile

    profile = NotificationProfile(
        name=name.strip(),
        provider=provider.strip().lower(),
        enabled=enabled,
        config_json=_encrypt_profile_config(config),
    )
    db.add(profile)
    db.commit()
    db.refresh(profile)
    return profile


def _ensure_legacy_notification_profiles(db: Session) -> None:
    from app.models.notification_profile import NotificationProfile

    existing = set(db.scalars(select(NotificationProfile.provider)).all())
    settings = load_notification_settings(db)
    candidates: list[tuple[str, str, dict[str, Any]]] = []
    if "ntfy" not in existing and settings.get("ntfy_url"):
        candidates.append(("Existing ntfy", "ntfy", {
            "ntfy_url": settings.get("ntfy_url", ""),
            "ntfy_token": settings.get("ntfy_token", ""),
            "method": "ntfy",
            "method_label": "ntfy",
        }))
    if "telegram" not in existing and settings.get("telegram_bot_token") and settings.get("telegram_chat_id"):
        candidates.append(("Existing Telegram", "telegram", {
            "telegram_bot_token": settings.get("telegram_bot_token", ""),
            "telegram_chat_id": settings.get("telegram_chat_id", ""),
            "method": "telegram",
            "method_label": "Telegram",
        }))
    if (
        "signal" not in existing
        and settings.get("signal_url")
        and settings.get("signal_number")
        and settings.get("signal_recipient")
    ):
        candidates.append(("Existing Signal", "signal", {
            "signal_url": settings.get("signal_url", ""),
            "signal_number": settings.get("signal_number", ""),
            "signal_recipient": settings.get("signal_recipient", ""),
            "method": "signal",
            "method_label": "Signal",
        }))
    if "smtp" not in existing and settings.get("smtp_host") and settings.get("smtp_to"):
        candidates.append(("Existing Email", "smtp", {
            "smtp_host": settings.get("smtp_host", ""),
            "smtp_port": settings.get("smtp_port", "587"),
            "smtp_user": settings.get("smtp_user", ""),
            "smtp_password": settings.get("smtp_password", ""),
            "smtp_from": settings.get("smtp_from", ""),
            "smtp_to": settings.get("smtp_to", ""),
            "smtp_tls": settings.get("smtp_tls", "true"),
            "method": "smtp",
            "method_label": "Email (SMTP)",
        }))
    if not candidates:
        return
    for name, provider, config in candidates:
        db.add(NotificationProfile(
            name=name,
            provider=provider,
            enabled=True,
            config_json=_encrypt_profile_config(config),
        ))
    db.commit()


def update_notification_profile(db: Session, profile, updates: dict[str, Any]):
    if "name" in updates and updates["name"] is not None:
        profile.name = updates["name"].strip()
    if "provider" in updates and updates["provider"] is not None:
        profile.provider = updates["provider"].strip().lower()
    if "enabled" in updates and updates["enabled"] is not None:
        profile.enabled = bool(updates["enabled"])
    if "config" in updates and updates["config"] is not None:
        existing = _decrypt_profile_config(profile.config_json)
        profile.config_json = _encrypt_profile_config(_merge_profile_config(existing, updates["config"]))
    db.commit()
    db.refresh(profile)
    return profile


def send_notification(channel: str, message: str, settings: dict[str, str]) -> str:
    try:
        if channel == "ntfy":
            return _send_ntfy(message, settings)
        elif channel == "telegram":
            return _send_telegram(message, settings)
        elif channel == "signal":
            return _send_signal(message, settings)
        elif channel == "smtp":
            return _send_smtp(message, settings)
        return f"Unknown channel: {channel}"
    except urllib.error.HTTPError as exc:
        logger.warning("Notification delivery failed for channel %s with HTTP %s", channel, exc.code, exc_info=True)
        return f"HTTP {exc.code}: delivery failed"
    except Exception:
        logger.warning("Notification delivery failed for channel %s", channel, exc_info=True)
        return "Error: delivery failed"


def send_notification_target(
    target: str,
    message: str,
    settings: dict[str, str],
    profiles: dict[int, dict[str, Any]],
) -> str:
    if target.startswith("profile:"):
        try:
            profile_id = int(target.split(":", 1)[1])
        except ValueError:
            return f"Invalid notification profile target: {target}"
        profile = profiles.get(profile_id)
        if not profile:
            return f"Notification profile {profile_id} was not found"
        if not profile.get("enabled", True):
            return "Notification profile is disabled"
        return send_notification_profile(profile, message, branding=branding_subset(settings))
    return send_notification(target, message, settings)


def send_notification_profile(
    profile: dict[str, Any],
    message: str,
    *,
    branding: dict[str, str] | None = None,
) -> str:
    provider = str(profile.get("provider", "")).lower()
    config = profile.get("config") if isinstance(profile.get("config"), dict) else {}
    try:
        if provider == "apprise":
            return _send_apprise(message, config)
        if provider == "webhook":
            return _send_webhook(message, config)
        if provider in LEGACY_CHANNELS:
            settings = {key: "" if value is None else str(value) for key, value in config.items()}
            if provider == "smtp" and branding:
                settings.update(branding)
            return send_notification(provider, message, settings)
        return f"Unknown notification provider: {provider}"
    except Exception:
        logger.warning("Notification profile delivery failed for provider %s", provider, exc_info=True)
        return "Error: delivery failed"


def _support_contact_line(db: Session) -> str:
    from app.api.v1.admin import load_settings

    settings = load_settings(db)
    email = settings.get("support_email", "")
    url = settings.get("support_url", "")
    contacts = [c for c in (email, url) if c]
    if not contacts:
        return ""
    return f"Need help? Contact {' or '.join(contacts)}.\n\n"


def send_password_reset_email(
    db: Session,
    *,
    username: str,
    display_name: str | None,
    email: str,
    reset_link: str,
    app_name: str = "NetMap",
) -> bool:
    s = _load_account_email_settings(db)
    if not s.get("smtp_host") or not email:
        return False
    name = display_name or username
    body = (
        f"Hi {name},\n\n"
        f"Your password for your {app_name} account has been reset by an administrator.\n\n"
        f"Username: {username}\n\n"
        f"Use the link below to set a new password (valid for 1 hour):\n\n"
        f"{reset_link}\n\n"
        f"If you did not expect this, please contact your administrator.\n\n"
        f"{_support_contact_line(db)}"
        f"— {app_name}"
    )
    _send_smtp(
        body,
        {**s, "smtp_to": email},
        subject=f"{app_name} — Your password has been reset",
        content=EmailContent(
            eyebrow="Account security",
            heading="Set a new password",
            paragraphs=(
                f"Hi {name},",
                f"Your password for your {app_name} account has been reset by an administrator.",
            ),
            detail_title=f"Username: {username}",
            detail_text="The reset link expires in 1 hour and can only be used once.",
            action_label="Set a new password",
            action_url=reset_link,
            note="If you did not expect this, contact your administrator.",
        ),
    )
    return True


def send_self_service_password_reset_email(
    db: Session,
    *,
    username: str,
    display_name: str | None,
    email: str,
    reset_link: str,
    app_name: str = "NetMap",
) -> None:
    s = _load_account_email_settings(db)
    if not s.get("smtp_host") or not email:
        raise ValueError("SMTP is not configured or user has no email address")
    name = display_name or username
    body = (
        f"Hi {name},\n\n"
        f"We received a request to reset the password for your {app_name} account.\n\n"
        f"Click the link below to set a new password (valid for 1 hour):\n\n"
        f"{reset_link}\n\n"
        f"If you did not request a password reset, you can safely ignore this email.\n\n"
        f"{_support_contact_line(db)}"
        f"— {app_name}"
    )
    _send_smtp(
        body,
        {**s, "smtp_to": email},
        subject=f"{app_name} — Password reset request",
        content=EmailContent(
            eyebrow="Account security",
            heading="Reset your password",
            paragraphs=(
                f"Hi {name},",
                f"We received a request to reset the password for your {app_name} account.",
            ),
            detail_title="Link expires in 1 hour",
            detail_text="For your security, this link can only be used once.",
            action_label="Set a new password",
            action_url=reset_link,
            note="If you did not request this, you can safely ignore this email. Your password will not change.",
        ),
    )


def new_device_sign_in_email(
    db: Session,
    *,
    username: str,
    display_name: str | None,
    email: str,
    when: str,
    device: str,
    location: str,
    place: str,
    method: str,
    new_device: bool = True,
    country_known: bool = False,
    has_password: bool = True,
    sign_out_link: str = "",
    app_name: str = "NetMap",
) -> Callable[[], str] | None:
    """Build the new-device or new-country notice in the request (settings are read
    here) and return a callable that sends it, so the caller can send it off the request."""
    s = _load_account_email_settings(db)
    if not s.get("smtp_host") or not email:
        return None
    name = display_name or username
    source = f" from {place}" if place else ""
    if new_device:
        opening = f"A new device just signed in to your {app_name} account{source}."
    else:
        opening = f"Your {app_name} account was just signed in to{source}, a country it has not been used in before."
    if has_password:
        secure = "then change your password" if sign_out_link else "change your password, which signs out every device, then tell your administrator"
    else:
        secure = "secure your account with your single sign-on provider"
        secure = f"then {secure}" if sign_out_link else f"tell your administrator and {secure}"
    advice = f"If you don't recognise it, {'sign it out below, ' if sign_out_link else ''}{secure}."
    rows = (("Sign-in type", method[:1].upper() + method[1:]), ("Device type", device), ("Location", location), ("Time", when))
    note = "If this was you, there is nothing to do."
    credit = None
    if country_known:
        note += " The country comes from the IP address, so a VPN or mobile network can make it wrong. Country data by"
        credit = ("DB-IP.com", "https://db-ip.com")
    details = "\n".join(f"{label}: {value}" for label, value in rows)
    body = (
        f"Hi {name},\n\n{opening} {advice}\n\n{details}\n\n"
        + (f"To sign out this device straight away, open this link:\n{sign_out_link}\n\n" if sign_out_link else "")
        + f"{note}{f' {credit[0]} ({credit[1]}).' if credit else ''}\n\n{_support_contact_line(db)}— {app_name}"
    )
    content = EmailContent(
        eyebrow="Account security",
        heading="New sign-in to your account",
        paragraphs=(f"Hi {name},", f"{opening} {advice}"),
        detail_rows=rows,
        action_intro="To sign out this device straight away, use the button below.",
        action_label="Sign out this device" if sign_out_link else "",
        action_url=sign_out_link,
        action_fallback=True,
        note=note,
        credit=credit,
    )
    subject = f"{app_name} — New sign-in from {place}" if country_known else f"{app_name} — New sign-in to your account"
    message = {**s, "smtp_to": email}
    return lambda: _send_smtp(body, message, subject=subject, content=content)


def send_welcome_email(
    db: Session,
    *,
    username: str,
    display_name: str | None,
    email: str,
    role: str,
    app_name: str = "NetMap",
) -> None:
    s = _load_account_email_settings(db)
    if not s.get("smtp_host") or not email:
        return
    name = display_name or username
    body = (
        f"Hi {name},\n\n"
        f"A {app_name} account has been created for you.\n\n"
        f"Username: {username}\n"
        f"Role: {role}\n\n"
        f"Please contact your administrator to obtain your initial credentials.\n\n"
        f"— {app_name}"
    )
    _send_smtp(
        body,
        {**s, "smtp_to": email},
        subject=f"{app_name} — Your account has been created",
        content=EmailContent(
            eyebrow=f"Welcome to {app_name}",
            heading="Your account is ready",
            paragraphs=(
                f"Hi {name},",
                f"An account has been created for you on this {app_name} installation.",
            ),
            detail_title=f"Username: {username}",
            detail_text=f"Role: {role}",
            action_label=f"Open {app_name}",
            action_url=s.get("email_brand_url", ""),
            note="Contact your administrator to obtain your initial credentials.",
        ),
    )


def _send_ntfy(message: str, s: dict[str, str]) -> str:
    import base64

    url = s.get("ntfy_url", "").strip()
    if not url:
        return "ntfy URL is not configured"

    # Strip credentials embedded in the URL (https://user:pass@host/topic)
    parsed = urlparse(url)
    url_creds: str | None = None
    if parsed.username:
        creds = f"{parsed.username}:{parsed.password or ''}"
        url_creds = creds
        netloc = parsed.hostname + (f":{parsed.port}" if parsed.port else "")
        url = urlunparse(parsed._replace(netloc=netloc))

    _validate_outbound_url(url)

    token = s.get("ntfy_token", "").strip()
    headers: dict[str, str] = {
        "Title": "NetMap",
        "Content-Type": "text/plain",
        "User-Agent": "NetMap/1.0",
    }
    auth = token or url_creds
    if auth:
        if ":" in auth:
            headers["Authorization"] = "Basic " + base64.b64encode(auth.encode()).decode()
        else:
            headers["Authorization"] = f"Bearer {auth}"

    req = urllib.request.Request(url, data=message.encode(), headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=10) as resp:
        return "ok" if resp.status == 200 else f"HTTP {resp.status}"


def _send_telegram(message: str, s: dict[str, str]) -> str:
    bot_token = s.get("telegram_bot_token", "").strip()
    chat_id = s.get("telegram_chat_id", "").strip()
    if not bot_token or not chat_id:
        return "Telegram bot token and chat ID are required"
    url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
    # Telegram API is always HTTPS to a known domain — no SSRF risk
    payload = json.dumps({"chat_id": chat_id, "text": message}).encode()
    req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=10) as resp:
        return "ok" if resp.status == 200 else f"HTTP {resp.status}"


def _send_signal(message: str, s: dict[str, str]) -> str:
    url = s.get("signal_url", "").strip()
    number = s.get("signal_number", "").strip()
    recipient = s.get("signal_recipient", "").strip()
    if not url or not number or not recipient:
        return "Signal REST URL, sender number, and recipient are required"
    _validate_outbound_url(url)
    endpoint = f"{url.rstrip('/')}/v2/send"
    payload = json.dumps({"message": message, "number": number, "recipients": [recipient]}).encode()
    req = urllib.request.Request(endpoint, data=payload, headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=10) as resp:
        return "ok" if resp.status in (200, 201) else f"HTTP {resp.status}"


def monitoring_delay_emails(
    db: Session, *, stopped: list[str], items: list[tuple[str, str, datetime | None]],
) -> list[tuple[str, Callable[[], str]]]:
    """One ready-to-send warning per active email method, saying which checks stopped."""
    s = load_notification_settings(db)
    branding = branding_subset(s)
    methods = [
        (profile["name"], {**{k: "" if v is None else str(v) for k, v in profile["config"].items()}, **branding})
        for profile in list_notification_profiles(db, redacted=False, migrate_legacy=False)
        if profile["provider"] == "smtp" and profile["enabled"] and profile["config"].get("smtp_to")
    ]
    if not methods and s.get("smtp_host") and s.get("smtp_to"):
        methods = [("Email", s)]
    app_name = " ".join(s.get("app_name", "").split()) or "NetMap"
    names = [" ".join(name.split()) for name, _page, _checked in items]
    if stopped:
        heading = f"{' and '.join([stopped[0], *(what.lower() for what in stopped[1:])])} have stopped"
        what = f"{app_name} has not finished checking your network for over 10 minutes."
    else:
        first = names[0] if len(names[0]) <= 60 else f"{names[0][:59]}…"
        others = len(names) - 1
        heading = f"Checks have stopped for {first}" + (f" and {others} other{'' if others == 1 else 's'}" if others else "")
        what = f"{app_name} has not been able to check {'this item' if not others else f'these {len(names)} items'} for over 10 minutes."
    meaning = f"This does not mean anything is down. {app_name} cannot tell right now, and you may not be alerted if something does go down."
    action = f"In {app_name}, open Admin → Logs to see what is holding the checks up. If they do not start again, restart {app_name}."
    rows = tuple(
        (name, f"{f'Last checked {checked:%d %b %Y, %H:%M} UTC' if checked else 'Not checked yet'} · {page}")
        for name, (_name, page, checked) in zip(names[:10], items)
    )
    if len(names) > 10:
        rows += (("And more", f"{len(names) - 10} other items"),)
    note = "You will not get another of these for at least 6 hours. To turn them off, go to Admin → Notifications."
    details = "\n".join(f"{label}: {value}" for label, value in rows)
    body = "\n\n".join(part for part in (what, meaning, details, action, note, f"— {app_name}") if part)
    content = EmailContent(
        eyebrow="Monitoring", heading=heading, paragraphs=(what, meaning, action), detail_rows=rows, note=note,
        action_label=f"Open {app_name}" if s.get("email_brand_url") else "", action_url=s.get("email_brand_url", ""),
    )
    return [
        (name, partial(_send_smtp, body, config, subject=f"{app_name} — {heading}", content=content))
        for name, config in methods
    ]


def _alert_subject(message: str) -> str:
    headline = split_headline(message)[0]
    return headline if len(headline) <= 150 else f"{headline[:149]}…"


IMPLICIT_TLS_PORT = 465


def _send_smtp(
    message: str,
    s: dict[str, str],
    *,
    subject: str | None = None,
    content: EmailContent | None = None,
) -> str:
    host = s.get("smtp_host", "").strip()
    to_addr = s.get("smtp_to", "").strip()
    if not host or not to_addr:
        return "SMTP host and recipient address are required"
    _validate_smtp_host(host)
    port = int(s.get("smtp_port", "587").strip() or "587")
    user = s.get("smtp_user", "").strip()
    password = s.get("smtp_password", "").strip()
    from_addr = s.get("smtp_from", "").strip() or user or "netmap@localhost"
    tls = s.get("smtp_tls", "true").strip().lower() == "true"
    msg = build_email_message(
        message,
        s,
        subject=subject or _alert_subject(message),
        from_addr=from_addr,
        to_addr=to_addr,
        content=content,
    )
    if port == IMPLICIT_TLS_PORT:
        connection = smtplib.SMTP_SSL(host, port, timeout=15, context=ssl.create_default_context())
    else:
        connection = smtplib.SMTP(host, port, timeout=15)
    with connection as smtp:
        if tls and port != IMPLICIT_TLS_PORT:
            smtp.ehlo()
            smtp.starttls(context=ssl.create_default_context())
        if user and password:
            smtp.login(user, password)
        smtp.send_message(msg)
    return "ok"


def _send_webhook(message: str, config: dict[str, Any]) -> str:
    url = str(config.get("webhook_url", "")).strip()
    if not url:
        return "Webhook URL is required"
    _validate_outbound_url(url)
    headers = {"Content-Type": "application/json", "User-Agent": "NetMap/1.0"}
    token = str(config.get("webhook_token", "")).strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    payload = json.dumps({"title": "NetMap", "message": message}).encode()
    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=10) as resp:
        return "ok" if 200 <= resp.status < 300 else f"HTTP {resp.status}"


def _send_apprise(message: str, config: dict[str, Any]) -> str:
    url = str(config.get("url", "")).strip()
    if not url:
        return "Apprise URL is required"
    parsed = urlparse(url)
    if parsed.scheme in ("http", "https"):
        _validate_outbound_url(url)
    try:
        import apprise
    except ImportError:
        return "Apprise is not installed in this image"

    notifier = apprise.Apprise()
    if not notifier.add(url):
        return "Apprise URL was not accepted"
    title = str(config.get("title", "NetMap")).strip() or "NetMap"
    ok = notifier.notify(body=message, title=title)
    return "ok" if ok else "Apprise delivery failed"
