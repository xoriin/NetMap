from functools import lru_cache
import os
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


VERSION_FILE_CANDIDATES = (
    Path("/app/VERSION"),
    Path(__file__).resolve().parents[3] / "VERSION",
)

VERSION_CHANNEL_FILE_CANDIDATES = (
    Path("/app/VERSION_CHANNEL"),
    Path(__file__).resolve().parents[3] / "VERSION_CHANNEL",
)


def _read_version_file() -> str:
    for path in VERSION_FILE_CANDIDATES:
        try:
            version = path.read_text().strip()
            if version:
                return version
        except OSError:
            continue
    return os.getenv("APP_VERSION", "dev")


def installed_app_version(configured_version: str | None = None) -> str:
    version = _read_version_file()
    if version != "dev":
        return version
    return (configured_version or os.getenv("APP_VERSION") or version).strip() or "dev"


def installed_app_channel() -> str | None:
    for path in VERSION_CHANNEL_FILE_CANDIDATES:
        try:
            channel = path.read_text().strip()
            if channel:
                return channel
        except OSError:
            continue
    channel = os.getenv("APP_CHANNEL", "").strip()
    return channel or None


class Settings(BaseSettings):
    app_env: str = Field(default="development", alias="APP_ENV")
    database_url: str = Field(
        default="sqlite:////app/data/netmap.db",
        alias="DATABASE_URL",
    )
    secret_key: str | None = Field(default=None, alias="SECRET_KEY")
    secret_key_file: str | None = Field(default=None, alias="SECRET_KEY_FILE")
    master_key: str | None = Field(default=None, alias="MASTER_KEY")
    master_key_file: str | None = Field(default=None, alias="MASTER_KEY_FILE")
    cors_origins: list[str] = Field(
        default=["http://localhost:8080", "http://localhost:5173"],
        alias="CORS_ORIGINS",
    )
    data_dir: str = Field(default="/app/data", alias="DATA_DIR")
    backup_dir: str | None = Field(default=None, alias="BACKUP_DIR")
    event_retention_days: int = Field(default=7, alias="EVENT_RETENTION_DAYS")
    firewall_log_retention_days: int = Field(default=7, alias="FIREWALL_LOG_RETENTION_DAYS")
    syslog_enabled: bool = Field(default=True, alias="SYSLOG_ENABLED")
    syslog_udp_enabled: bool = Field(default=True, alias="SYSLOG_UDP_ENABLED")
    syslog_tcp_enabled: bool = Field(default=True, alias="SYSLOG_TCP_ENABLED")
    syslog_host: str = Field(default="0.0.0.0", alias="SYSLOG_HOST")
    syslog_udp_port: int = Field(default=1514, alias="SYSLOG_UDP_PORT")
    syslog_tcp_port: int = Field(default=1514, alias="SYSLOG_TCP_PORT")
    syslog_tls_enabled: bool = Field(default=False, alias="SYSLOG_TLS_ENABLED")
    syslog_tls_port: int = Field(default=6514, alias="SYSLOG_TLS_PORT")
    syslog_tls_certfile: str | None = Field(default=None, alias="SYSLOG_TLS_CERTFILE")
    syslog_tls_keyfile: str | None = Field(default=None, alias="SYSLOG_TLS_KEYFILE")
    syslog_sender_allowlist: list[str] = Field(default=[], alias="SYSLOG_SENDER_ALLOWLIST")
    syslog_max_line_bytes: int = Field(default=8192, alias="SYSLOG_MAX_LINE_BYTES")
    syslog_max_tcp_connections: int = Field(default=50, alias="SYSLOG_MAX_TCP_CONNECTIONS")
    syslog_ws_max_connections: int = Field(default=50, alias="SYSLOG_WS_MAX_CONNECTIONS")
    access_token_minutes: int = Field(default=60, alias="ACCESS_TOKEN_MINUTES")
    idle_timeout_minutes: int = Field(default=15, alias="IDLE_TIMEOUT_MINUTES")
    refresh_token_days: int = Field(default=7, alias="REFRESH_TOKEN_DAYS")
    auth_max_failed_attempts: int = Field(default=5, ge=1, alias="AUTH_MAX_FAILED_ATTEMPTS")
    auth_lockout_minutes: int = Field(default=15, ge=1, alias="AUTH_LOCKOUT_MINUTES")
    auth_progressive_delay_seconds: float = Field(default=0.5, ge=0, alias="AUTH_PROGRESSIVE_DELAY_SECONDS")
    auth_ip_lockout_enabled: bool = Field(default=True, alias="AUTH_IP_LOCKOUT_ENABLED")
    auth_ip_max_failed_attempts: int = Field(default=50, ge=1, alias="AUTH_IP_MAX_FAILED_ATTEMPTS")
    discovery_scan_timeout_seconds: int = Field(default=60, alias="DISCOVERY_SCAN_TIMEOUT_SECONDS")
    discovery_rate_limit_seconds: int = Field(default=60, alias="DISCOVERY_RATE_LIMIT_SECONDS")
    discovery_max_hosts_without_confirmation: int = Field(
        default=256,
        alias="DISCOVERY_MAX_HOSTS_WITHOUT_CONFIRMATION",
    )
    discovery_max_hosts: int = Field(default=4096, alias="DISCOVERY_MAX_HOSTS")
    tool_rate_limit_max_calls: int = Field(default=20, alias="TOOL_RATE_LIMIT_MAX_CALLS")
    tool_rate_limit_window_seconds: int = Field(default=60, alias="TOOL_RATE_LIMIT_WINDOW_SECONDS")
    api_key_rate_limit_max_calls: int = Field(default=120, alias="API_KEY_RATE_LIMIT_MAX_CALLS")
    api_key_rate_limit_window_seconds: int = Field(default=60, alias="API_KEY_RATE_LIMIT_WINDOW_SECONDS")
    api_key_max_failed_lookups: int = Field(default=10, alias="API_KEY_MAX_FAILED_LOOKUPS")
    api_key_lookup_lockout_minutes: int = Field(default=15, alias="API_KEY_LOOKUP_LOCKOUT_MINUTES")
    active_network_public_targets_enabled: bool = Field(
        default=False,
        alias="ACTIVE_NETWORK_PUBLIC_TARGETS_ENABLED",
    )
    notice_feed_url: str = Field(
        default="https://raw.githubusercontent.com/xoriin/netmap-notices/main/notices.json",
        alias="NOTICE_FEED_URL",
    )
    trusted_proxy_ips: list[str] = Field(default=[], alias="TRUSTED_PROXY_IPS")
    trusted_hosts: list[str] = Field(default=[], alias="TRUSTED_HOSTS")
    secure_headers_enabled: bool = Field(default=True, alias="SECURE_HEADERS_ENABLED")
    secure_hsts_enabled: bool = Field(default=False, alias="SECURE_HSTS_ENABLED")
    auth_cookie_secure: bool | None = Field(default=None, alias="AUTH_COOKIE_SECURE")
    secure_hsts_max_age: int = Field(default=31536000, alias="SECURE_HSTS_MAX_AGE")
    secure_content_security_policy: str = Field(
        default=(
            "default-src 'self'; "
            "base-uri 'self'; "
            "frame-ancestors 'none'; "
            "img-src 'self' data: blob:; "
            "object-src 'none'; "
            "script-src 'self'; "
            "style-src 'self' 'unsafe-inline'; "
            "connect-src 'self' ws: wss:; "
            "font-src 'self' data:"
        ),
        alias="SECURE_CONTENT_SECURITY_POLICY",
    )
    secure_app_content_security_policy: str = Field(
        default=(
            "default-src 'self'; "
            "base-uri 'self'; "
            "frame-ancestors 'none'; "
            "object-src 'none'; "
            "script-src 'self' 'sha256-fdS28bHFPo6b35+UVk0kV9GfRZLNUjdzQFVcz48otf4='; "
            "style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; "
            "font-src 'self' data:; "
            "connect-src 'self' ws: wss: https://nominatim.openstreetmap.org; "
            "frame-src 'self' https://www.openstreetmap.org"
        ),
        alias="SECURE_APP_CONTENT_SECURITY_POLICY",
    )
    secure_referrer_policy: str = Field(
        default="strict-origin-when-cross-origin",
        alias="SECURE_REFERRER_POLICY",
    )
    secure_permissions_policy: str = Field(
        default="camera=(), geolocation=(), microphone=()",
        alias="SECURE_PERMISSIONS_POLICY",
    )
    notification_block_private_targets: bool = Field(default=False, alias="NOTIFICATION_BLOCK_PRIVATE_TARGETS")
    oidc_enabled: bool = Field(default=False, alias="OIDC_ENABLED")
    oidc_issuer: str = Field(default="", alias="OIDC_ISSUER")
    oidc_client_id: str = Field(default="", alias="OIDC_CLIENT_ID")
    oidc_client_secret: str = Field(default="", alias="OIDC_CLIENT_SECRET")
    oidc_client_secret_file: str | None = Field(default=None, alias="OIDC_CLIENT_SECRET_FILE")
    oidc_redirect_url: str = Field(default="", alias="OIDC_REDIRECT_URL")
    oidc_scopes: str = Field(default="openid profile email", alias="OIDC_SCOPES")
    oidc_allowed_email_domains: list[str] = Field(default=[], alias="OIDC_ALLOWED_EMAIL_DOMAINS")
    oidc_auto_provision: bool = Field(default=False, alias="OIDC_AUTO_PROVISION")
    oidc_provider_name: str = Field(default="SSO", alias="OIDC_PROVIDER_NAME")
    oidc_link_by_email: bool = Field(default=False, alias="OIDC_LINK_BY_EMAIL")
    oidc_allow_unverified_email: bool = Field(default=False, alias="OIDC_ALLOW_UNVERIFIED_EMAIL")
    oidc_group_claim: str = Field(default="groups", alias="OIDC_GROUP_CLAIM")
    oidc_role_mappings: str = Field(default="", alias="OIDC_ROLE_MAPPINGS")
    oidc_manage_roles: bool = Field(default=False, alias="OIDC_MANAGE_ROLES")
    oidc_default_role: str = Field(default="Viewer", alias="OIDC_DEFAULT_ROLE")
    oidc_allow_super_admin: bool = Field(default=False, alias="OIDC_ALLOW_SUPER_ADMIN")
    # local_totp: SSO users with 2FA still enter their NetMap code. trust_idp: skip
    # it only when the provider proves a recent MFA sign-in (amr/acr + auth_time).
    oidc_mfa_policy: str = Field(default="local_totp", alias="OIDC_MFA_POLICY")
    oidc_mfa_trusted_amr: str = Field(default="mfa", alias="OIDC_MFA_TRUSTED_AMR")
    oidc_mfa_trusted_acr: str = Field(default="", alias="OIDC_MFA_TRUSTED_ACR")
    oidc_mfa_max_auth_age_seconds: int = Field(default=300, alias="OIDC_MFA_MAX_AUTH_AGE_SECONDS")
    app_url: str = Field(default="", alias="APP_URL")
    log_level: str = Field(default="info", alias="LOG_LEVEL")
    # Tools → Logs (#47): in-memory ring of recent application log records. Bounded by
    # entry count and per-message length; nothing is written to disk.
    app_log_capacity: int = Field(default=5000, ge=100, le=100_000, alias="APP_LOG_CAPACITY")
    app_log_level: str = Field(default="INFO", alias="APP_LOG_LEVEL")
    app_log_max_message_chars: int = Field(default=2000, ge=200, le=20_000, alias="APP_LOG_MAX_MESSAGE_CHARS")
    app_log_include_access: bool = Field(default=False, alias="APP_LOG_INCLUDE_ACCESS")
    app_version: str = Field(default_factory=_read_version_file, alias="APP_VERSION")

    model_config = SettingsConfigDict(
        env_file=(".env", "/etc/netmap/netmap.env"),
        env_file_encoding="utf-8",
    )

    @property
    def app_uses_https(self) -> bool:
        return self.app_url.strip().lower().startswith("https://")

    @property
    def auth_cookies_secure(self) -> bool:
        if self.auth_cookie_secure is not None:
            return self.auth_cookie_secure
        return self.app_uses_https


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
