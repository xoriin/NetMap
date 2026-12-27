import logging
from datetime import datetime, timedelta, timezone
from secrets import token_urlsafe
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response, status
from sqlalchemy import func, or_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_super_admin, require_user_manage
from app.core.config import settings
from app.core.network import request_client_ip
from app.services.auth.devices import (
    read_sign_out_token,
    record_sign_in_device,
    send_notice_later,
    set_device_cookie,
    sign_out_from_link,
)
from app.core.security import (
    create_access_token,
    create_password_reset_token,
    create_refresh_token,
    create_token,
    decode_token,
    hash_password,
    token_version_matches,
    verify_password,
    verify_password_or_dummy,
)
from app.db.session import SessionLocal, get_db
from app.middleware.csrf import CSRF_COOKIE_NAME
from app.models.password_reset_token import PasswordResetToken
from app.models.system_setting import SystemSetting
from app.models.user import User, UserRole
from app.schemas.auth import (
    AdminCreate,
    ForgotPasswordRequest,
    LoginRequest,
    LogoutRequest,
    MfaChallengeResponse,
    PasswordChangeRequest,
    ProfileUpdateRequest,
    RefreshRequest,
    ResetPasswordRequest,
    SetupStatus,
    SignInNoticeRead,
    SignInNoticeRequest,
    TokenPair,
    TotpChallengeRequest,
    TotpCodeRequest,
    TotpCodesResponse,
    TotpLoginRequest,
    TotpManageRequest,
    TotpPasswordRequest,
    TotpSetupConfirmRequest,
    TotpSetupResponse,
    UserCreateRequest,
    UserRead,
    UserUpdateRequest,
    WhatsNewAckRequest,
)
from app.services.auth import (
    apply_progressive_delay,
    issue_token_pair,
    revoke_auth_session,
    start_auth_session,
    clear_login_failures,
    clear_user_login_lockout,
    is_locked,
    record_login_failure,
    register_refresh_token,
    reissue_replacement,
    revoke_all_user_refresh_tokens,
    revoke_refresh_token_state,
    throttle_subjects,
    validate_refresh_token_state,
)
from app.services.auth.security import _check_reset_rate_limit
from app.services.auth.super_admin import demote_super_admin_unless_last
from app.schemas.admin import AdminPasswordResetRequest, AdminPasswordResetResult
from app.services import totp as totp_service
from app.services.audit.service import write_audit
from app.services.notifications import (
    send_password_reset_email,
    send_self_service_password_reset_email,
    send_welcome_email,
)

router = APIRouter(tags=["auth"])
logger = logging.getLogger(__name__)

MFA_CHALLENGE_TTL = timedelta(minutes=5)
_CHALLENGE_EXPIRED = "Sign-in expired. Enter your password again."


MFA_PENDING_COOKIE = "netmap_mfa_pending"
MFA_PENDING_PATH = "/api/v1/auth/login/"


def issue_login_challenge(user: User, token_type: str, *, source: str | None = None) -> str:
    claims = {"sv": int(user.token_version or 0)}
    if source:
        claims["src"] = source
    return create_token(str(user.id), token_type, MFA_CHALLENGE_TTL, claims)


def _issue_challenge(user: User, token_type: str) -> str:
    return issue_login_challenge(user, token_type)


def _challenge_from(payload_challenge: str | None, request: Request) -> str:
    challenge = payload_challenge or request.cookies.get(MFA_PENDING_COOKIE)
    if not challenge:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=_CHALLENGE_EXPIRED)
    return challenge


def _challenge_source(challenge: str, token_type: str) -> str | None:
    payload = decode_token(challenge, token_type) or {}
    source = payload.get("src")
    return source if source == "oidc" else None


def _user_from_challenge(db: Session, challenge: str, token_type: str) -> User:
    payload = decode_token(challenge, token_type)
    try:
        user_id = int(payload["sub"]) if payload and payload.get("sub") else None
    except (TypeError, ValueError):
        user_id = None
    user = db.get(User, user_id) if user_id is not None else None
    if user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=_CHALLENGE_EXPIRED)
    if "sv" not in payload or not token_version_matches(payload, user.token_version):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=_CHALLENGE_EXPIRED)
    if (user.totp_enabled_at is not None) != (token_type == "mfa_challenge"):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=_CHALLENGE_EXPIRED)
    return user


def _complete_login(
    db: Session,
    request: Request,
    response: Response,
    user: User,
    client_ip: str | None,
    subjects: list[str],
    method: str,
) -> TokenPair:
    clear_login_failures(db, subjects)
    access_token, refresh_token = issue_token_pair(db, user, client_ip=client_ip)
    write_audit(
        db,
        action="auth.login_success",
        actor_user_id=user.id,
        target=f"user:{user.username}",
        detail=f"ip={client_ip or '-'} method={method}",
    )
    device_token, notice = record_sign_in_device(
        db, user, request, client_ip=client_ip, method=method,
        session_id=(decode_token(access_token, "access") or {}).get("sid"),
    )
    db.commit()
    send_notice_later(notice)
    set_device_cookie(response, device_token)
    _set_auth_cookies(response, access_token, refresh_token)
    response.delete_cookie(key=MFA_PENDING_COOKIE, path=MFA_PENDING_PATH)
    return TokenPair(access_token=access_token)


@router.get("/setup/status", response_model=SetupStatus)
def setup_status(db: Annotated[Session, Depends(get_db)]) -> SetupStatus:
    user_count = db.scalar(select(func.count()).select_from(User)) or 0
    return SetupStatus(needs_setup=user_count == 0)


SETUP_COMPLETED_KEY = "setup_completed"


def _users_exist(db: Session) -> bool:
    return (db.scalar(select(func.count()).select_from(User)) or 0) > 0


@router.post("/setup/admin", response_model=UserRead, status_code=status.HTTP_201_CREATED)
def create_initial_admin(
    payload: AdminCreate,
    db: Annotated[Session, Depends(get_db)],
) -> User:
    setup_complete = HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Initial setup is complete")
    if _users_exist(db):
        raise setup_complete
    # Hash before taking the write lock so the lock is held only briefly.
    password_hash = hash_password(payload.password)
    db.rollback()
    if db.get_bind().dialect.name == "sqlite":
        # Take the write lock now, so a concurrent setup waits here and then
        # sees the admin this request creates.
        db.execute(text("BEGIN IMMEDIATE"))
    if _users_exist(db) or db.get(SystemSetting, SETUP_COMPLETED_KEY):
        db.rollback()
        raise setup_complete
    user = User(username=payload.username, password_hash=password_hash, role=UserRole.SUPER_ADMIN)
    db.add(user)
    # The settings row has a unique key, so a second setup can never commit
    # even on a database without BEGIN IMMEDIATE.
    db.add(SystemSetting(key=SETUP_COMPLETED_KEY, value=datetime.now(timezone.utc).isoformat()))
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Username is unavailable") from None
    write_audit(
        db,
        action="setup.initial_admin_created",
        actor_user_id=user.id,
        target=f"user:{user.username}",
    )
    db.commit()
    db.refresh(user)
    return user


def _set_auth_cookies(response: Response, access_token: str, refresh_token: str) -> None:
    secure = settings.auth_cookies_secure
    csrf_token = token_urlsafe(32)
    response.set_cookie(
        key="netmap_access",
        value=access_token,
        httponly=True,
        secure=secure,
        samesite="strict",
        path="/api/",
        max_age=settings.access_token_minutes * 60,
    )
    response.set_cookie(
        key="netmap_refresh",
        value=refresh_token,
        httponly=True,
        secure=secure,
        samesite="strict",
        path="/api/v1/auth/",
        max_age=settings.refresh_token_days * 86400,
    )
    response.set_cookie(
        key=CSRF_COOKIE_NAME,
        value=csrf_token,
        httponly=False,
        secure=secure,
        samesite="strict",
        path="/",
        max_age=settings.refresh_token_days * 86400,
    )


def _clear_auth_cookies(response: Response) -> None:
    response.delete_cookie(key="netmap_access", path="/api/")
    response.delete_cookie(key="netmap_refresh", path="/api/v1/auth/")
    response.delete_cookie(key=CSRF_COOKIE_NAME, path="/")
    response.delete_cookie(key=CSRF_COOKIE_NAME, path="/api/")


@router.post("/auth/login", response_model=TokenPair | MfaChallengeResponse)
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: Annotated[Session, Depends(get_db)],
) -> TokenPair | MfaChallengeResponse:
    client_ip = client_ip_from_request(request)
    subjects = throttle_subjects(payload.username, client_ip)
    locked, wait_seconds = is_locked(db, subjects)
    if locked:
        write_audit(
            db,
            action="auth.login_blocked",
            target=f"user:{payload.username}",
            detail=f"wait_seconds={wait_seconds} ip={client_ip or '-'}",
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many login attempts. Retry in {wait_seconds} seconds.",
            headers={"Retry-After": str(max(1, wait_seconds))},
        )

    user = db.scalar(select(User).where(User.username == payload.username))
    usable_hash = user.password_hash if user is not None and user.is_active else None
    if not verify_password_or_dummy(payload.password, usable_hash):
        attempts = record_login_failure(db, subjects)
        write_audit(
            db,
            action="auth.login_failed",
            target=f"user:{payload.username}",
            detail=f"attempts={attempts} ip={client_ip or '-'}",
        )
        db.commit()
        apply_progressive_delay(attempts)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")

    # SSO-required mode: local login stays available to SuperAdmins as the
    # documented emergency recovery path; everyone else must use SSO.
    from app.services.oidc.config import get_oidc_config

    oidc_config = get_oidc_config(db)
    if oidc_config.require_sso and oidc_config.is_usable and user.role != UserRole.SUPER_ADMIN:
        write_audit(
            db,
            action="auth.login_blocked_sso_required",
            target=f"user:{payload.username}",
            detail=f"ip={client_ip or '-'}",
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Local sign-in is disabled. Use single sign-on.",
        )

    if user.totp_enabled:
        write_audit(db, action="auth.mfa_challenge_issued", actor_user_id=user.id, target=f"user:{user.username}", detail=f"ip={client_ip or '-'}")
        db.commit()
        return MfaChallengeResponse(mfa_required=True, challenge=_issue_challenge(user, "mfa_challenge"))
    if totp_service.is_required_for(db, user):
        return MfaChallengeResponse(mfa_setup_required=True, challenge=_issue_challenge(user, "mfa_setup"))
    return _complete_login(db, request, response, user, client_ip, subjects, "password")


@router.post("/auth/login/totp", response_model=TokenPair)
def login_totp(
    payload: TotpLoginRequest,
    request: Request,
    response: Response,
    db: Annotated[Session, Depends(get_db)],
) -> TokenPair:
    challenge = _challenge_from(payload.challenge, request)
    user = _user_from_challenge(db, challenge, "mfa_challenge")
    source = _challenge_source(challenge, "mfa_challenge")
    client_ip = client_ip_from_request(request)
    subjects = throttle_subjects(user.username, client_ip)
    locked, wait_seconds = is_locked(db, subjects)
    if locked:
        write_audit(
            db,
            action="auth.login_blocked",
            actor_user_id=user.id,
            target=f"user:{user.username}",
            detail=f"wait_seconds={wait_seconds} ip={client_ip or '-'} stage=totp",
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many login attempts. Retry in {wait_seconds} seconds.",
            headers={"Retry-After": str(max(1, wait_seconds))},
        )
    method = totp_service.verify(db, user, payload.code)
    if method is None:
        attempts = record_login_failure(db, subjects)
        write_audit(db, action="auth.mfa_failed", actor_user_id=user.id, target=f"user:{user.username}", detail=f"attempts={attempts} ip={client_ip or '-'}")
        db.commit()
        apply_progressive_delay(attempts)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid authentication code")
    if method == "recovery":
        write_audit(db, action="auth.mfa_recovery_used", actor_user_id=user.id, target=f"user:{user.username}", detail=f"remaining={user.recovery_codes_remaining}")
    return _complete_login(db, request, response, user, client_ip, subjects, f"oidc+{method}" if source else method)


@router.post("/auth/login/totp/setup", response_model=TotpSetupResponse)
def login_totp_setup(
    payload: TotpChallengeRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> TotpSetupResponse:
    user = _user_from_challenge(db, _challenge_from(payload.challenge, request), "mfa_setup")
    secret, uri = totp_service.begin_enrolment(db, user)
    db.commit()
    return TotpSetupResponse(secret=secret, otpauth_uri=uri)


@router.post("/auth/login/totp/setup/confirm", response_model=TotpCodesResponse)
def login_totp_setup_confirm(
    payload: TotpSetupConfirmRequest,
    request: Request,
    response: Response,
    db: Annotated[Session, Depends(get_db)],
) -> TotpCodesResponse:
    challenge = _challenge_from(payload.challenge, request)
    user = _user_from_challenge(db, challenge, "mfa_setup")
    source = _challenge_source(challenge, "mfa_setup")
    client_ip = client_ip_from_request(request)
    subjects = throttle_subjects(user.username, client_ip)
    locked, wait_seconds = is_locked(db, subjects)
    if locked:
        write_audit(
            db,
            action="auth.login_blocked",
            actor_user_id=user.id,
            target=f"user:{user.username}",
            detail=f"wait_seconds={wait_seconds} ip={client_ip or '-'} stage=totp enrolment=true",
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many login attempts. Retry in {wait_seconds} seconds.",
            headers={"Retry-After": str(max(1, wait_seconds))},
        )
    codes = totp_service.confirm_enrolment(db, user, payload.code)
    if codes is None:
        attempts = record_login_failure(db, subjects)
        write_audit(db, action="auth.mfa_failed", actor_user_id=user.id, target=f"user:{user.username}", detail=f"attempts={attempts} ip={client_ip or '-'} enrolment=true")
        db.commit()
        apply_progressive_delay(attempts)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid authentication code")
    write_audit(db, action="auth.mfa_enabled", actor_user_id=user.id, target=f"user:{user.username}", detail="source=sign_in")
    tokens = _complete_login(db, request, response, user, client_ip, subjects, "oidc+totp" if source else "totp")
    return TotpCodesResponse(recovery_codes=codes, access_token=tokens.access_token)


@router.post("/auth/refresh", response_model=TokenPair)
def refresh(
    payload: RefreshRequest,
    request: Request,
    response: Response,
    db: Annotated[Session, Depends(get_db)],
) -> TokenPair:
    refresh_token_value = (payload.refresh_token if payload else None) or request.cookies.get("netmap_refresh")
    if not refresh_token_value:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token required")

    token_payload = validate_refresh_claims(refresh_token_value)
    user = db.get(User, int(token_payload["sub"]))
    if user is None or not user.is_active or not token_version_matches(token_payload, user.token_version):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid refresh token")

    reissued = reissue_replacement(db, user=user, refresh_token=refresh_token_value)
    if reissued is not None:
        _set_auth_cookies(response, *reissued)
        return TokenPair(access_token=reissued[0])

    prior_state = validate_refresh_token_state(db, user=user, refresh_token=refresh_token_value)
    # Refresh tokens from before per-device sessions start a new session here.
    session_id = prior_state.session_id or start_auth_session(db, user_id=user.id)
    session_claims = {"sv": int(user.token_version or 0), "sid": session_id}
    next_refresh_token = create_refresh_token(user.id, session_claims)
    next_claims = validate_refresh_claims(next_refresh_token)
    next_jti = str(next_claims["jti"])
    revoke_refresh_token_state(
        prior_state,
        reason="rotated",
        replaced_by_jti=next_jti,
    )
    register_refresh_token(
        db,
        user_id=user.id,
        refresh_token=next_refresh_token,
        client_ip=client_ip_from_request(request),
        session_id=session_id,
    )

    write_audit(
        db,
        action="auth.refresh_rotated",
        actor_user_id=user.id,
        target=f"user:{user.username}",
        detail=f"old_jti={prior_state.jti}",
    )
    db.commit()
    next_access_token = create_access_token(user.id, session_claims)
    _set_auth_cookies(response, next_access_token, next_refresh_token)
    return TokenPair(access_token=next_access_token)


NO_LOCAL_PASSWORD_EMAIL_DETAIL = (
    "This account has no NetMap password. Confirm the email change by signing in again with single sign-on."
)


def _with_sso_source(row: UserRead, identity) -> UserRead:
    """auth_source is "oidc" while any SSO identity is linked, else "local"."""
    if identity is None:
        return row
    return row.model_copy(
        update={"auth_source": "oidc", "sso_issuer": identity.issuer, "sso_last_login_at": identity.last_login_at}
    )


def _user_read(db: Session, user: User) -> UserRead:
    from app.services.oidc.accounts import auth_source_map

    return _with_sso_source(UserRead.model_validate(user), auth_source_map(db, [user.id]).get(user.id))


def _current_user_read(db: Session, user: User) -> UserRead:
    return _user_read(db, user).model_copy(update={"totp_required": totp_service.is_required_for(db, user)})


@router.get("/auth/me", response_model=UserRead)
def me(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> UserRead:
    return _current_user_read(db, current_user)


@router.patch("/auth/me", response_model=UserRead)
def update_profile(
    payload: ProfileUpdateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    request: Request,
) -> UserRead:
    updates = payload.model_dump(exclude_unset=True, exclude={"current_password", "totp_code"})
    email_changed = "email" in updates and (updates["email"] or None) != current_user.email
    if email_changed:
        # The email address receives password resets, so changing it needs the
        # same re-authentication as other sensitive account changes. Accounts
        # without a NetMap password confirm it at their provider instead.
        if not current_user.has_local_password:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=NO_LOCAL_PASSWORD_EMAIL_DETAIL)
        if not payload.current_password:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Current password is required to change your email",
            )
        code = None
        if current_user.totp_enabled:
            if not payload.totp_code:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Authentication code is required to change your email",
                )
            code = payload.totp_code
        _verify_password_and_code(db, current_user, request, payload.current_password, code)
    if "display_name" in updates:
        current_user.display_name = updates["display_name"]
    if "avatar_data" in updates:
        current_user.avatar_data = updates["avatar_data"]
    if "email" in updates:
        current_user.email = updates["email"] or None
    if updates.get("entity_colors_enabled") is not None:
        current_user.entity_colors_enabled = bool(updates["entity_colors_enabled"])
    if updates.get("new_device_alerts") is not None:
        current_user.new_device_alerts = bool(updates["new_device_alerts"])
    write_audit(
        db,
        action="auth.profile_updated",
        actor_user_id=current_user.id,
        target=f"user:{current_user.username}",
        detail="email_changed" if email_changed else None,
    )
    db.commit()
    db.refresh(current_user)
    return _current_user_read(db, current_user)


@router.post("/auth/me/acknowledge-whats-new", response_model=UserRead)
def acknowledge_whats_new(
    payload: WhatsNewAckRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> UserRead:
    current_user.whats_new_acknowledged_version = payload.version.strip()
    db.commit()
    db.refresh(current_user)
    return _current_user_read(db, current_user)


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(
    payload: LogoutRequest,
    request: Request,
    response: Response,
    db: Annotated[Session, Depends(get_db)],
) -> None:
    refresh_token_value = (payload.refresh_token if payload else None) or request.cookies.get("netmap_refresh")
    current_user: User | None = None
    if refresh_token_value:
        try:
            claims = validate_refresh_claims(refresh_token_value)
            current_user = db.get(User, int(claims["sub"]))
            if current_user is None:
                raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid refresh token")
            token_state = validate_refresh_token_state(db, user=current_user, refresh_token=refresh_token_value)
            revoke_refresh_token_state(token_state, reason="logout")
            # End this device's session, so its access token stops working too.
            revoke_auth_session(db, session_id=token_state.session_id, user_id=current_user.id, reason="logout")
        except HTTPException:
            pass
    if current_user is not None:
        write_audit(
            db,
            action="auth.logout",
            actor_user_id=current_user.id,
            target=f"user:{current_user.username}",
        )
    db.commit()
    _clear_auth_cookies(response)


@router.post("/auth/change-password", status_code=status.HTTP_204_NO_CONTENT)
def change_password(
    payload: PasswordChangeRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    request: Request,
    response: Response,
) -> None:
    # Same windowed failure counting, lockout and per-IP limits as sign-in.
    _verify_password_and_code(
        db,
        current_user,
        request,
        payload.current_password,
        source="change_password",
        failure_action="auth.password_change_failed",
        wrong_password_detail="Current password is invalid",
    )

    current_user.password_hash = hash_password(payload.new_password)
    current_user.has_local_password = True
    # A reset link sent before the change must not undo it.
    _invalidate_pending_reset_tokens(db, current_user.id)
    revoke_all_user_refresh_tokens(db, user_id=current_user.id, reason="password_changed")
    write_audit(
        db,
        action="auth.password_changed",
        actor_user_id=current_user.id,
        target=f"user:{current_user.username}",
    )
    # Every other session ends; this device gets fresh tokens.
    _reissue_for_this_device(db, response, request, current_user)
    db.commit()


def _reissue_for_this_device(db: Session, response: Response, request: Request, user: User) -> str:
    access_token, refresh_token = issue_token_pair(db, user, client_ip=client_ip_from_request(request))
    _set_auth_cookies(response, access_token, refresh_token)
    return access_token


@router.post("/auth/logout-all", status_code=status.HTTP_204_NO_CONTENT)
def logout_all(
    response: Response,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    revoke_all_user_refresh_tokens(db, user_id=current_user.id, reason="logout_all")
    write_audit(db, action="auth.logout_all", actor_user_id=current_user.id, target=f"user:{current_user.username}")
    db.commit()
    _clear_auth_cookies(response)


def _verify_password_and_code(
    db: Session,
    user: User,
    request: Request,
    password: str | None,
    code: str | None = None,
    *,
    source: str = "profile",
    failure_action: str | None = None,
    wrong_password_detail: str = "Current password is incorrect",
) -> None:
    client_ip = client_ip_from_request(request)
    subjects = throttle_subjects(user.username, client_ip)
    locked, wait_seconds = is_locked(db, subjects)
    if locked:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many attempts. Retry in {wait_seconds} seconds.",
            headers={"Retry-After": str(max(1, wait_seconds))},
        )
    # password=None checks only the code (an SSO re-authentication supplies the
    # first factor); it still counts against the same lockout as sign-in.
    password_ok = verify_password(password, user.password_hash) if password is not None else code is not None
    if password_ok and (code is None or totp_service.verify(db, user, code) is not None):
        return
    db.rollback()
    attempts = record_login_failure(db, subjects)
    write_audit(
        db,
        # Only call it an MFA failure when a second factor was actually checked.
        action=failure_action or ("auth.password_verify_failed" if code is None else "auth.mfa_verify_failed"),
        actor_user_id=user.id,
        target=f"user:{user.username}",
        detail=f"attempts={attempts} ip={client_ip or '-'} source={source}",
    )
    db.commit()
    apply_progressive_delay(attempts)
    if code is None:
        detail = wrong_password_detail
    elif password is None:
        detail = "Authentication code is incorrect"
    else:
        detail = "Password or authentication code is incorrect"
    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=detail)


@router.post("/auth/me/totp/setup", response_model=TotpSetupResponse)
def start_my_totp(
    payload: TotpPasswordRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> TotpSetupResponse:
    if current_user.totp_enabled:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Two-factor authentication is already on")
    _verify_password_and_code(db, current_user, request, payload.password)
    secret, uri = totp_service.begin_enrolment(db, current_user)
    db.commit()
    return TotpSetupResponse(secret=secret, otpauth_uri=uri)


@router.post("/auth/me/totp/confirm", response_model=TotpCodesResponse)
def confirm_my_totp(
    payload: TotpCodeRequest,
    request: Request,
    response: Response,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> TotpCodesResponse:
    codes = totp_service.confirm_enrolment(db, current_user, payload.code)
    if codes is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid authentication code")
    write_audit(db, action="auth.mfa_enabled", actor_user_id=current_user.id, target=f"user:{current_user.username}", detail="source=profile")
    revoke_all_user_refresh_tokens(db, user_id=current_user.id, reason="mfa_enabled")
    access_token = _reissue_for_this_device(db, response, request, current_user)
    db.commit()
    return TotpCodesResponse(recovery_codes=codes, access_token=access_token)


@router.post("/auth/me/totp/recovery-codes", response_model=TotpCodesResponse)
def regenerate_my_recovery_codes(
    payload: TotpManageRequest,
    request: Request,
    response: Response,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> TotpCodesResponse:
    _verify_password_and_code(db, current_user, request, payload.password, payload.code)
    codes = totp_service.regenerate_recovery_codes(db, current_user)
    write_audit(db, action="auth.mfa_recovery_regenerated", actor_user_id=current_user.id, target=f"user:{current_user.username}", detail="source=profile")
    revoke_all_user_refresh_tokens(db, user_id=current_user.id, reason="mfa_recovery_regenerated")
    access_token = _reissue_for_this_device(db, response, request, current_user)
    db.commit()
    return TotpCodesResponse(recovery_codes=codes, access_token=access_token)


@router.delete("/auth/me/totp", status_code=status.HTTP_204_NO_CONTENT)
def disable_my_totp(
    payload: TotpManageRequest,
    request: Request,
    response: Response,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    if totp_service.is_required_for(db, current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Two-factor authentication is required for your role")
    _verify_password_and_code(db, current_user, request, payload.password, payload.code)
    totp_service.disable(db, current_user)
    write_audit(db, action="auth.mfa_disabled", actor_user_id=current_user.id, target=f"user:{current_user.username}", detail="source=profile")
    revoke_all_user_refresh_tokens(db, user_id=current_user.id, reason="mfa_disabled")
    _reissue_for_this_device(db, response, request, current_user)
    db.commit()


@router.get("/auth/users", response_model=list[UserRead])
def list_users(
    _current_user: Annotated[User, Depends(require_user_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> list[UserRead]:
    from app.services.oidc.accounts import auth_source_map

    users = db.scalars(select(User).order_by(User.username)).all()
    identities = auth_source_map(db, [u.id for u in users])
    return [_with_sso_source(UserRead.model_validate(user), identities.get(user.id)) for user in users]


@router.post("/auth/users", response_model=UserRead, status_code=status.HTTP_201_CREATED)
def create_user(
    payload: UserCreateRequest,
    current_user: Annotated[User, Depends(require_user_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> User:
    if current_user.role != UserRole.SUPER_ADMIN and payload.role == UserRole.SUPER_ADMIN:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only SuperAdmin can assign the SuperAdmin role")
    existing_user = db.scalar(select(User).where(User.username == payload.username))
    if existing_user is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Username is unavailable")

    user = User(
        username=payload.username,
        password_hash=hash_password(payload.password),
        role=payload.role,
        is_active=payload.is_active,
        email=payload.email or None,
    )
    db.add(user)
    db.flush()
    write_audit(
        db,
        action="auth.user_created",
        actor_user_id=current_user.id,
        target=f"user:{user.username}",
        detail=f"role={user.role} active={user.is_active}",
    )
    db.commit()
    db.refresh(user)
    if user.email:
        try:
            send_welcome_email(
                db,
                username=user.username,
                display_name=user.display_name,
                email=user.email,
                role=str(user.role),
            )
        except Exception:
            logger.exception("Welcome email delivery failed for user_id=%s", user.id)
    return user


@router.patch("/auth/users/{user_id}", response_model=UserRead)
def update_user(
    user_id: int,
    payload: UserUpdateRequest,
    current_user: Annotated[User, Depends(require_user_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> UserRead:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    if current_user.role != UserRole.SUPER_ADMIN and user.role == UserRole.SUPER_ADMIN:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only SuperAdmin can manage a SuperAdmin account")

    updates = payload.model_dump(exclude_unset=True)
    email_changed = "email" in updates and (updates["email"] or None) != user.email
    if email_changed and user.id == current_user.id:
        # Your own email receives password resets; change it from the profile,
        # which asks you to sign in again first.
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Change your own email from your profile, which asks you to confirm it is you",
        )
    new_role = user.role
    new_active = user.is_active
    if "role" in updates and updates["role"] is not None:
        if current_user.role != UserRole.SUPER_ADMIN and updates["role"] == UserRole.SUPER_ADMIN:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only SuperAdmin can assign the SuperAdmin role")
        new_role = updates["role"]
    if "is_active" in updates and updates["is_active"] is not None:
        new_active = updates["is_active"]
    if user.role == UserRole.SUPER_ADMIN and user.is_active and (new_role != UserRole.SUPER_ADMIN or not new_active):
        _demote_unless_last_super_admin(db, user, new_role, new_active)
    sessions_must_end = new_role != user.role or new_active != user.is_active
    user.role = new_role
    user.is_active = new_active
    if sessions_must_end:
        # New permissions (or a disabled account) apply to every session now.
        revoke_all_user_refresh_tokens(db, user_id=user.id, reason="role_or_status_changed")
    if "email" in updates:
        user.email = updates["email"] or None
    if "avatar_data" in updates:
        user.avatar_data = updates["avatar_data"]

    write_audit(
        db,
        action="auth.user_updated",
        actor_user_id=current_user.id,
        target=f"user:{user.username}",
        detail=(
            f"role={user.role} active={user.is_active} email={'set' if user.email else 'cleared'}"
            f" email_changed={'yes' if email_changed else 'no'}"
        ),
    )
    db.commit()
    db.refresh(user)
    return _user_read(db, user)


LAST_SUPER_ADMIN_DETAIL = "At least one active SuperAdmin must remain"


def _demote_unless_last_super_admin(db: Session, user: User, role: str, is_active: bool) -> None:
    """Demote or disable an active SuperAdmin unless they are the last one (409)."""
    if not demote_super_admin_unless_last(db, user, role=role, is_active=is_active):
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=LAST_SUPER_ADMIN_DETAIL)


@router.post("/auth/users/{user_id}/unlock-login", status_code=status.HTTP_204_NO_CONTENT)
def unlock_user_login(
    user_id: int,
    current_user: Annotated[User, Depends(require_user_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    if current_user.role != UserRole.SUPER_ADMIN and user.role == UserRole.SUPER_ADMIN:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only SuperAdmin can manage a SuperAdmin account")

    cleared = clear_user_login_lockout(db, user.username)
    write_audit(
        db,
        action="auth.user_login_unlocked",
        actor_user_id=current_user.id,
        target=f"user:{user.username}",
        detail=f"cleared={cleared}",
    )
    db.commit()


@router.post("/auth/users/{user_id}/reset-password", response_model=AdminPasswordResetResult)
def admin_reset_password(
    user_id: int,
    payload: AdminPasswordResetRequest,
    current_user: Annotated[User, Depends(require_user_manage)],
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> AdminPasswordResetResult:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    if current_user.role != UserRole.SUPER_ADMIN and user.role == UserRole.SUPER_ADMIN:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only SuperAdmin can manage a SuperAdmin account")
    user.password_hash = hash_password(payload.new_password)
    user.has_local_password = True
    _invalidate_pending_reset_tokens(db, user.id)
    revoke_all_user_refresh_tokens(db, user_id=user.id, reason="admin_password_reset")
    write_audit(
        db,
        action="auth.admin_password_reset",
        actor_user_id=current_user.id,
        target=f"user:{user.username}",
    )
    db.commit()
    if not user.email:
        return AdminPasswordResetResult(email_status="no_email")
    if not settings.app_url:
        logger.warning("Password reset email not sent for user_id=%s: APP_URL is not configured", user.id)
        return AdminPasswordResetResult(email_status="not_configured")
    try:
        token = create_password_reset_token(user.id)
        _store_reset_token(db, token, user.id)
        db.commit()
        reset_link = f"{settings.app_url.rstrip('/')}?reset_token={token}"
        sent = send_password_reset_email(
            db,
            username=user.username,
            display_name=user.display_name,
            email=user.email,
            reset_link=reset_link,
        )
    except Exception:
        logger.exception("Password reset email delivery failed for user_id=%s", user.id)
        return AdminPasswordResetResult(email_status="failed")
    return AdminPasswordResetResult(email_status="sent" if sent else "not_configured")


@router.delete("/auth/users/{user_id}/sessions", status_code=status.HTTP_204_NO_CONTENT)
def force_logout_user(
    user_id: int,
    current_user: Annotated[User, Depends(require_user_manage)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    if current_user.role != UserRole.SUPER_ADMIN and user.role == UserRole.SUPER_ADMIN:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only SuperAdmin can manage a SuperAdmin account")
    revoked = revoke_all_user_refresh_tokens(db, user_id=user.id, reason="admin_force_logout")
    write_audit(
        db,
        action="auth.admin_force_logout",
        actor_user_id=current_user.id,
        target=f"user:{user.username}",
        detail=f"sessions={revoked}",
    )
    db.commit()


@router.delete("/auth/users/{user_id}/totp", status_code=status.HTTP_204_NO_CONTENT)
def reset_user_totp(
    user_id: int,
    current_user: Annotated[User, Depends(require_super_admin)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    totp_service.disable(db, user)
    revoke_all_user_refresh_tokens(db, user_id=user.id, reason="mfa_reset")
    write_audit(db, action="auth.mfa_reset", actor_user_id=current_user.id, target=f"user:{user.username}", detail="source=admin")
    db.commit()


def validate_refresh_claims(refresh_token: str) -> dict:
    claims = decode_token(refresh_token, "refresh")
    if claims is None or claims.get("sub") is None or claims.get("jti") is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid refresh token")
    return claims


def client_ip_from_request(request: Request) -> str | None:
    return request_client_ip(request)


def _store_reset_token(db: Session, token: str, user_id: int) -> None:
    claims = decode_token(token, "password_reset")
    if claims is None:
        return
    jti = str(claims["jti"])
    expires_at = datetime.fromtimestamp(int(claims["exp"]), tz=timezone.utc)
    db.add(PasswordResetToken(jti=jti, user_id=user_id, expires_at=expires_at))


def _invalidate_pending_reset_tokens(db: Session, user_id: int) -> None:
    now = datetime.now(timezone.utc)
    pending = db.scalars(
        select(PasswordResetToken).where(
            PasswordResetToken.user_id == user_id,
            PasswordResetToken.used_at.is_(None),
        )
    ).all()
    for t in pending:
        t.used_at = now


@router.post("/auth/forgot-password", status_code=status.HTTP_204_NO_CONTENT)
def forgot_password(
    payload: ForgotPasswordRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[Session, Depends(get_db)],
) -> None:
    # Always return 204 regardless of outcome to prevent user enumeration and timing attacks.
    if _check_reset_rate_limit(db, request_client_ip(request), payload.username_or_email):
        return
    background_tasks.add_task(_deliver_self_service_reset, payload.username_or_email)


def _deliver_self_service_reset(username_or_email: str) -> None:
    with SessionLocal() as db:
        user = db.scalar(
            select(User).where(
                or_(
                    User.username == username_or_email,
                    User.email == username_or_email,
                )
            )
        )
        if user is None or not user.is_active or not user.email:
            return
        if not settings.app_url:
            # Server-side only: the response stays a generic 204 so this reveals nothing to the caller.
            logger.warning("Password reset email not sent for user_id=%s: APP_URL is not configured", user.id)
            return

        _invalidate_pending_reset_tokens(db, user.id)
        token = create_password_reset_token(user.id)
        _store_reset_token(db, token, user.id)
        db.commit()
        reset_link = f"{settings.app_url.rstrip('/')}?reset_token={token}"

        try:
            send_self_service_password_reset_email(
                db,
                username=user.username,
                display_name=user.display_name,
                email=user.email,
                reset_link=reset_link,
            )
            write_audit(
                db,
                action="auth.password_reset_requested",
                actor_user_id=user.id,
                target=f"user:{user.username}",
            )
            db.commit()
        except Exception:
            logger.exception("Password reset email delivery failed for user_id=%s", user.id)


@router.post("/auth/reset-password", status_code=status.HTTP_204_NO_CONTENT)
def reset_password_with_token(
    payload: ResetPasswordRequest,
    db: Annotated[Session, Depends(get_db)],
) -> None:
    _invalid = HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Invalid or expired password reset link",
    )
    claims = decode_token(payload.reset_token, "password_reset")
    if claims is None:
        raise _invalid

    jti = str(claims.get("jti", ""))
    token_row = db.scalar(select(PasswordResetToken).where(PasswordResetToken.jti == jti)) if jti else None
    if token_row is None or token_row.used_at is not None:
        raise _invalid

    user_id = int(claims["sub"])
    user = db.get(User, user_id)
    if user is None or not user.is_active:
        raise _invalid

    _invalidate_pending_reset_tokens(db, user.id)
    user.password_hash = hash_password(payload.new_password)
    user.has_local_password = True
    revoke_all_user_refresh_tokens(db, user_id=user.id, reason="password_reset")
    write_audit(
        db,
        action="auth.password_reset_self_service",
        actor_user_id=user.id,
        target=f"user:{user.username}",
    )
    db.commit()


def _sign_in_notice(db: Session, token: str) -> tuple[dict, bool]:
    found = read_sign_out_token(db, token)
    if found is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="This link has expired or is not valid")
    return found


# POST, so the token stays out of access logs. Opening the page only reads: mail scanners follow links.
@router.post("/auth/sign-in-notice", response_model=SignInNoticeRead)
def read_sign_in_notice(payload: SignInNoticeRequest, db: Annotated[Session, Depends(get_db)]) -> SignInNoticeRead:
    claims, active = _sign_in_notice(db, payload.token)
    user = db.get(User, int(claims["sub"]))
    return SignInNoticeRead(
        device=claims["device"],
        place=claims["place"],
        signed_in_at=datetime.fromtimestamp(int(claims["iat"]), tz=timezone.utc),
        active=active,
        has_password=user is None or bool(user.has_local_password),
    )


@router.post("/auth/sign-in-notice/sign-out", status_code=status.HTTP_204_NO_CONTENT)
def sign_out_noticed_device(payload: SignInNoticeRequest, db: Annotated[Session, Depends(get_db)]) -> None:
    claims, active = _sign_in_notice(db, payload.token)
    if active:
        sign_out_from_link(db, claims)
        db.commit()
