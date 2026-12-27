"""New-device and new-country sign-in notices. A long-lived netmap_device cookie identifies the
browser; each user keeps the hashes of the browsers they have signed in from."""

import hashlib
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from secrets import token_urlsafe
from typing import Callable

from fastapi import Request, Response
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.security import create_token, decode_token
from app.models.auth_session import AuthSession
from app.models.known_device import KnownDevice, SignInCountry
from app.models.system_setting import SystemSetting
from app.models.user import User
from app.services import geo
from app.services.audit.service import write_audit
from app.services.auth.tokens import revoke_auth_session

logger = logging.getLogger(__name__)

DEVICE_COOKIE = "netmap_device"
DEVICE_COOKIE_PATH = "/api/v1/auth/"
DEVICE_COOKIE_MAX_AGE = 400 * 86400
MAX_DEVICES_PER_USER = 50
SETTING_KEY = "new_device_alerts_enabled"
SIGN_OUT_TOKEN = "device_signout"
_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{32,64}$")

_sender = ThreadPoolExecutor(max_workers=2, thread_name_prefix="new-device-email")

_BROWSERS = (("Edg/", "Edge"), ("OPR/", "Opera"), ("Firefox/", "Firefox"), ("Chrome/", "Chrome"), ("Safari/", "Safari"))
_SYSTEMS = (("Android", "Android"), ("iPhone", "iPhone"), ("iPad", "iPad"), ("Windows", "Windows"),
            ("Mac OS X", "macOS"), ("CrOS", "ChromeOS"), ("Linux", "Linux"))


def describe_user_agent(user_agent: str | None) -> str:
    ua = user_agent or ""
    browser = next((name for marker, name in _BROWSERS if marker in ua), None)
    system = next((name for marker, name in _SYSTEMS if marker in ua), None)
    if browser and system:
        return f"{browser} on {system}"
    return browser or system or "Unknown browser"


def method_label(method: str) -> str:
    base = "single sign-on" if method.startswith("oidc") else "password"
    if "totp" in method:
        return f"{base} and authentication code"
    if "recovery" in method:
        return f"{base} and recovery code"
    return base


def alerts_enabled(db: Session) -> bool:
    row = db.get(SystemSetting, SETTING_KEY)
    return row is None or row.value.strip().lower() not in ("false", "0", "")


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _is_new_country(db: Session, user: User, country: geo.Country | None, previous_ips: list[str | None]) -> bool:
    """Remember the country. Before any is on record, the addresses of the user's known browsers count as seen."""
    if country is None:
        return False
    known = set(db.scalars(select(SignInCountry.country).where(SignInCountry.user_id == user.id)))
    add = {country.code} - known
    if not known:
        known = {found.code for found in map(geo.country, previous_ips) if found}
        add |= known
    for code in sorted(add):
        try:
            with db.begin_nested():
                db.add(SignInCountry(user_id=user.id, country=code))
        except IntegrityError:
            pass  # A sign-in at the same moment recorded it.
    return country.code not in known


def _sign_out_link(user: User, session_id: str | None, token_hash: str, label: str, place: str) -> str:
    if not settings.app_url or not session_id:
        return ""
    token = create_token(
        str(user.id), SIGN_OUT_TOKEN, timedelta(days=settings.refresh_token_days),
        {"sid": session_id, "dev": token_hash[:32], "device": label, "place": place},
    )
    return f"{settings.app_url.rstrip('/')}?signout_token={token}"


def read_sign_out_token(db: Session, token: str) -> tuple[dict, bool] | None:
    """The claims of an emailed sign-out link and whether its session is still signed in."""
    claims = decode_token(token, SIGN_OUT_TOKEN)
    if claims is None:
        return None
    session = db.get(AuthSession, str(claims["sid"]))
    return claims, session is not None and session.user_id == int(claims["sub"]) and session.revoked_at is None


def sign_out_from_link(db: Session, claims: dict) -> None:
    user_id = int(claims["sub"])
    revoke_auth_session(db, session_id=str(claims["sid"]), user_id=user_id, reason="signed_out_by_link")
    db.execute(delete(KnownDevice).where(KnownDevice.user_id == user_id, KnownDevice.token_hash.startswith(str(claims["dev"]), autoescape=True)))
    user = db.get(User, user_id)
    write_audit(
        db,
        action="auth.device_signed_out_by_link",
        actor_user_id=user_id,
        target=f"user:{user.username if user else user_id}",
        detail=f"device={claims['device']}",
    )


def record_sign_in_device(
    db: Session,
    user: User,
    request: Request,
    *,
    client_ip: str | None,
    method: str,
    session_id: str | None = None,
) -> tuple[str, Callable[[], str] | None]:
    """Remember this browser and country for the user. Returns the cookie value to
    set and, when either is new on an account that has signed in before, a callable
    that sends one notice. The caller commits before sending."""
    token = request.cookies.get(DEVICE_COOKIE) or ""
    if not _TOKEN_RE.match(token):
        token = token_urlsafe(32)
    now = datetime.now(timezone.utc)
    label = describe_user_agent(request.headers.get("user-agent"))
    known_devices = db.scalars(select(KnownDevice).where(KnownDevice.user_id == user.id)).all()
    country = geo.country(client_ip)
    new_country = _is_new_country(db, user, country, [row.last_ip for row in known_devices])
    known = next((row for row in known_devices if row.token_hash == _hash(token)), None)
    if known is not None:
        known.last_seen_at = now
        known.last_ip = client_ip
        known.label = label
    else:
        db.add(KnownDevice(user_id=user.id, token_hash=_hash(token), label=label, first_seen_at=now, last_seen_at=now, last_ip=client_ip))
        db.flush()
        stale = db.scalars(
            select(KnownDevice.id).where(KnownDevice.user_id == user.id)
            .order_by(KnownDevice.last_seen_at.desc(), KnownDevice.id.desc())
            .offset(MAX_DEVICES_PER_USER)
        ).all()
        if stale:
            db.execute(delete(KnownDevice).where(KnownDevice.id.in_(stale)))

    if not known_devices or (known is not None and not new_country):
        return token, None
    if not user.new_device_alerts or not user.email or not alerts_enabled(db):
        return token, None
    from app.services.notifications import new_device_sign_in_email

    app_name_row = db.get(SystemSetting, "app_name")
    place = geo.place(client_ip)
    send = new_device_sign_in_email(
        db,
        username=user.username,
        display_name=user.display_name,
        email=user.email,
        when=now.strftime("%d %b %Y, %H:%M UTC"),
        device=label,
        location=geo.describe(client_ip),
        place=place,
        method=method_label(method),
        new_device=known is None,
        country_known=country is not None,
        has_password=bool(user.has_local_password),
        sign_out_link=_sign_out_link(user, session_id, _hash(token), label, place),
        app_name=(app_name_row.value if app_name_row and app_name_row.value else "NetMap"),
    )
    if send is not None:
        write_audit(
            db,
            action="auth.new_device_notice" if known is None else "auth.new_country_notice",
            actor_user_id=user.id,
            target=f"user:{user.username}",
            detail=f"device={label} ip={client_ip or '-'}{f' country={country.code}' if country else ''}",
        )
    return token, send


def set_device_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=DEVICE_COOKIE,
        value=token,
        httponly=True,
        secure=settings.auth_cookies_secure,
        # Lax so the single sign-on callback (a redirect from the provider) still sends it.
        samesite="lax",
        path=DEVICE_COOKIE_PATH,
        max_age=DEVICE_COOKIE_MAX_AGE,
    )


def _send_logged(send: Callable[[], str]) -> None:
    try:
        send()
    except Exception:
        logger.exception("Could not send the new sign-in email")


def send_notice_later(send: Callable[[], str] | None) -> None:
    if send is not None:
        _sender.submit(_send_logged, send)
