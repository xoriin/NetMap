from collections.abc import Generator
from datetime import datetime, timezone
import json
import logging
import re
import sqlite3

from sqlalchemy import event, inspect, text
from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import settings

logger = logging.getLogger(__name__)

connect_args = {"check_same_thread": False} if settings.database_url.startswith("sqlite") else {}
engine_kwargs = {"connect_args": connect_args}

if settings.database_url == "sqlite://":
    engine_kwargs["poolclass"] = StaticPool
else:
    # The default pool (5 + 10 overflow) is too small once the request
    # threadpool competes with the alert monitor, standalone monitors, the
    # scheduled-backup thread and scheduled discovery for connections.
    engine_kwargs["pool_size"] = 20
    engine_kwargs["max_overflow"] = 20
    engine_kwargs["pool_timeout"] = 10

engine = create_engine(settings.database_url, **engine_kwargs)


@event.listens_for(engine, "connect")
def _set_sqlite_pragmas(dbapi_conn, _rec):
    if isinstance(dbapi_conn, sqlite3.Connection):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        # 5 s was not enough headroom for bursty writers (topology autosave,
        # monitor history, retention purges) and surfaced as "database is
        # locked" 500s on unrelated requests.
        cur.execute("PRAGMA busy_timeout=20000")
        cur.execute("PRAGMA synchronous=NORMAL")
        cur.close()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


class Base(DeclarativeBase):
    pass


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def import_all_models() -> None:
    from app.models import chart_view, alert_rule, alert_snooze, api_key, auth_session, audit_log, device, device_type, dhcp_lease, discovery, external_ip, ip_reservation, known_device, monitor, notice_dismissal, monitor_history, notification_delivery, notification_profile, oidc, password_reset_token, port_target, relationship, saved_search, site, snmp_profile, status_page, subnet, system_setting, topology_group, topology_layout, user, user_device_favourite, user_monitor_favourite  # noqa: F401


def init_db() -> None:
    import_all_models()

    Base.metadata.create_all(bind=engine)
    if engine.dialect.name == "sqlite":
        _ensure_migrations_table()
        apply_sqlite_schema_updates()


def _ensure_migrations_table() -> None:
    with engine.begin() as connection:
        connection.execute(
            text(
                """
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL UNIQUE,
                    applied_at DATETIME NOT NULL
                )
                """
            )
        )


def _migration_applied(connection, name: str) -> bool:
    row = connection.execute(
        text("SELECT 1 FROM schema_migrations WHERE name = :name"), {"name": name}
    ).fetchone()
    return row is not None


def _record_migration(connection, name: str) -> None:
    connection.execute(
        text("INSERT INTO schema_migrations (name, applied_at) VALUES (:name, :now)"),
        {"name": name, "now": datetime.now(timezone.utc).isoformat()},
    )
    logger.info("Applied schema migration: %s", name)


def apply_sqlite_schema_updates() -> None:
    if not settings.database_url.startswith("sqlite"):
        return

    inspector = inspect(engine)
    if "devices" not in inspector.get_table_names():
        return

    with engine.begin() as conn:
        _run_migration(conn, inspector, "0001_devices_columns", _migrate_devices_columns)
        _run_migration(conn, inspector, "0003_topology_groups_columns", _migrate_topology_group_columns)
        _run_migration(conn, inspector, "0004_topology_group_entity_backfill", _migrate_topology_group_backfill)
        _run_migration(conn, inspector, "0005_system_settings", _migrate_system_settings)
        _run_migration(conn, inspector, "0006_user_profile_columns", _migrate_user_profile_columns)
        _run_migration(conn, inspector, "0007_relationship_traffic_columns", _migrate_relationship_traffic_columns)
        _run_migration(conn, inspector, "0008_relationship_direction_flags", _migrate_relationship_direction_flags)
        _run_migration(conn, inspector, "0009_device_icon_default", _migrate_device_icon_default)
        _run_migration(conn, inspector, "0010_user_email", _migrate_user_email)
        _run_migration(conn, inspector, "0011_topology_group_network_fields", _migrate_topology_group_network_fields)
        _run_migration(conn, inspector, "0012_sites_table", _migrate_sites_table)
        _run_migration(conn, inspector, "0013_device_site_id", _migrate_device_site_id)
        _run_migration(conn, inspector, "0014_alert_rules", _migrate_alert_rules)
        _run_migration(conn, inspector, "0015_monitor_history", _migrate_monitor_history)
        _run_migration(conn, inspector, "0016_port_targets", _migrate_port_targets)
        _run_migration(conn, inspector, "0017_subnets", _migrate_subnets)
        _run_migration(conn, inspector, "0018_dhcp_leases", _migrate_dhcp_leases)
        _run_migration(conn, inspector, "0019_role_varchar", _migrate_role_varchar)
        _run_migration(conn, inspector, "0020_alert_events", _migrate_alert_events)
        _run_migration(conn, inspector, "0021_device_monitor_status", _migrate_device_monitor_status)
        _run_migration(conn, inspector, "0022_device_is_favourite", _migrate_device_is_favourite)
        _run_migration(conn, inspector, "0023_ip_reservations", _migrate_ip_reservations)
        _run_migration(conn, inspector, "0024_subnet_dhcp_range", _migrate_subnet_dhcp_range)
        _run_migration(conn, inspector, "0025_topology_group_dhcp_range", _migrate_topology_group_dhcp_range)
        _run_migration(conn, inspector, "0026_backend_hot_path_indexes", _migrate_backend_hot_path_indexes)
        _run_migration(conn, inspector, "0027_user_device_favourites", _migrate_user_device_favourites)
        _run_migration(conn, inspector, "0028_topology_layouts", _migrate_topology_layouts)
        _run_migration(conn, inspector, "0029_topology_layout_display_prefs", _migrate_topology_layout_display_prefs)
        _run_migration(conn, inspector, "0030_snmp_profiles", _migrate_snmp_profiles)
        _run_migration(conn, inspector, "0031_service_check_fields", _migrate_service_check_fields)
        _run_migration(conn, inspector, "0032_notification_profiles", _migrate_notification_profiles)
        _run_migration(conn, inspector, "0033_scheduled_discovery", _migrate_scheduled_discovery)
        _run_migration(conn, inspector, "0034_lldp_neighbours", _migrate_lldp_neighbours)
        _run_migration(conn, inspector, "0035_device_os", _migrate_device_os)
        _run_migration(conn, inspector, "0036_alert_rule_threshold_ms", _migrate_alert_rule_threshold_ms)
        _run_migration(conn, inspector, "0037_device_monitoring_fields", _migrate_device_monitoring_fields)
        _run_migration(conn, inspector, "0038_service_check_http_path", _migrate_service_check_http_path)
        _run_migration(conn, inspector, "0039_notification_deliveries", _migrate_notification_deliveries)
        _run_migration(conn, inspector, "0040_ip_reservation_expiry", _migrate_ip_reservation_expiry)
        _run_migration(conn, inspector, "0041_saved_security_searches", _migrate_saved_security_searches)
        _run_migration(conn, inspector, "0042_device_types", _migrate_device_types)
        _run_migration(conn, inspector, "0043_oidc_login_states", _migrate_oidc_login_states)
        _run_migration(conn, inspector, "0044_external_identities", _migrate_external_identities)
        _run_migration(conn, inspector, "0045_api_keys", _migrate_api_keys)
        _run_migration(conn, inspector, "0046_api_key_rate_limit", _migrate_api_key_rate_limit)
        _run_migration(conn, inspector, "0047_user_whats_new_ack", _migrate_user_whats_new_ack)
        _run_migration(conn, inspector, "0048_layout_share_codes", _migrate_layout_share_codes)
        _run_migration(conn, inspector, "0049_relationship_link_speed", _migrate_relationship_link_speed)
        _run_migration(conn, inspector, "0050_alert_rule_ping_loss", _migrate_alert_rule_ping_loss)
        _run_migration(conn, inspector, "0051_ip_reservation_reminder", _migrate_ip_reservation_reminder)
        _run_migration(conn, inspector, "0052_service_check_http_options", _migrate_service_check_http_options)
        _run_migration(conn, inspector, "0053_alert_rule_service_check", _migrate_alert_rule_service_check)
        _run_migration(conn, inspector, "0054_alert_rule_monitor", _migrate_alert_rule_monitor)
        _run_migration(conn, inspector, "0055_monitor_history_uptime_index", _migrate_monitor_history_uptime_index)
        _run_migration(conn, inspector, "0056_monitor_http_options", _migrate_monitor_http_options)
        _run_migration(conn, inspector, "0057_topology_group_color", _migrate_topology_group_color)
        _run_migration(conn, inspector, "0058_user_entity_colors", _migrate_user_entity_colors)
        _run_migration(conn, inspector, "0059_device_expected_status", _migrate_device_expected_status)
        _run_migration(conn, inspector, "0060_api_key_display_suffix", _migrate_api_key_display_suffix)
        _run_migration(conn, inspector, "0061_external_ip_tracking", _migrate_external_ip_tracking)
        _run_migration(conn, inspector, "0062_user_monitor_favourites", _migrate_user_monitor_favourites)
        _run_migration(conn, inspector, "0063_ipam_reservation_claim_permission", _migrate_ipam_reservation_claim_permission)
        _run_migration(conn, inspector, "0064_service_check_order", _migrate_service_check_order)
        _run_migration(conn, inspector, "0065_external_ip_allocation_groups", _migrate_external_ip_allocation_groups)
        _run_migration(conn, inspector, "0066_external_ip_provider_icons", _migrate_external_ip_provider_icons)
        _run_migration(conn, inspector, "0067_external_ip_custom_icons", _migrate_external_ip_custom_icons)
        _run_migration(conn, inspector, "0068_cloud_providers", _migrate_cloud_providers)
        _run_migration(conn, inspector, "0069_cloud_assets", _migrate_cloud_assets)
        _run_migration(conn, inspector, "0070_external_ip_asset_backfill", _migrate_external_ip_asset_backfill)
        _run_migration(conn, inspector, "0071_external_ip_pool_cleanup", _migrate_external_ip_pool_cleanup)
        _run_migration(conn, inspector, "0072_user_schema_repair", _migrate_user_schema_repair)
        _run_migration(conn, inspector, "0073_external_ip_device_link", _migrate_external_ip_device_link)
        _run_migration(conn, inspector, "0074_external_ip_cloud_services", _migrate_external_ip_cloud_services)
        _run_migration(conn, inspector, "0075_external_ip_allocation_icons", _migrate_external_ip_allocation_icons)
        _run_migration(conn, inspector, "0076_core_cloud_providers", _migrate_core_cloud_providers)
        _run_migration(conn, inspector, "0077_external_locations", _migrate_external_locations)
        _run_migration(conn, inspector, "0078_external_ip_addresses", _migrate_external_ip_addresses)
        _run_migration(conn, inspector, "0079_user_totp", _migrate_user_totp)
        _run_migration(conn, inspector, "0080_idle_timeout_preserve", _migrate_idle_timeout_preserve)
        _run_migration(conn, inspector, "0081_status_pages", _migrate_status_pages)
        _run_migration(conn, inspector, "0082_cloud_asset_types", _migrate_cloud_asset_types)
        _run_migration(conn, inspector, "0083_shrink_avatars", _migrate_shrink_avatars)
        _run_migration(conn, inspector, "0084_user_chart_views", _migrate_chart_views)
        _run_migration(conn, inspector, "0085_user_token_version", _migrate_user_token_version)
        _run_migration(conn, inspector, "0086_auth_sessions", _migrate_auth_sessions)
        _run_migration(conn, inspector, "0087_oidc_link_by_email_preserve", _migrate_oidc_link_by_email_preserve)
        _run_migration(conn, inspector, "0088_oidc_login_state_purpose", _migrate_oidc_login_state_purpose)
        _run_migration(conn, inspector, "0089_user_has_local_password", _migrate_user_has_local_password)
        _run_migration(conn, inspector, "0090_discovery_scan_progress", _migrate_discovery_scan_progress)
        _run_migration(conn, inspector, "0091_status_page_group_icon", _migrate_status_page_group_icon)
        _run_migration(conn, inspector, "0092_new_device_alerts", _migrate_new_device_alerts)
        _run_migration(conn, inspector, "0093_notification_delivery_message", _migrate_notification_delivery_message)
        _run_migration(conn, inspector, "0094_topology_group_kind", _migrate_topology_group_kind)
        _run_migration(conn, inspector, "0095_snmp_v3_profiles", _migrate_snmp_v3_profiles)
        _run_migration(conn, inspector, "0096_device_monitor_target", _migrate_device_monitor_target)
        _run_migration(conn, inspector, "0097_device_remote_access", _migrate_device_remote_access)



def _migrate_idle_timeout_preserve(conn, inspector) -> None:
    """Inactivity logout now defaults to disabled; existing installs keep the old 15-minute default."""
    if conn.execute(text("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'")).fetchone() is None:
        return
    if conn.execute(text("SELECT 1 FROM users LIMIT 1")).fetchone() is None:
        return
    if conn.execute(text("SELECT 1 FROM system_settings WHERE key = 'idle_timeout_minutes'")).fetchone():
        return
    conn.execute(
        text("INSERT INTO system_settings (key, value, updated_at) VALUES ('idle_timeout_minutes', '15', :now)"),
        {"now": datetime.now(timezone.utc).isoformat()},
    )


def _run_migration(conn, inspector, name: str, fn) -> None:
    if _migration_applied(conn, name):
        return
    fn(conn, inspector)
    _record_migration(conn, name)



def _live_columns(conn, table: str) -> set[str]:
    """Column names read from the live connection.

    `apply_sqlite_schema_updates` builds one inspector *before* running any migration
    and passes it to all of them, so it cannot see a column an earlier migration in the
    same run just added. Any migration that depends on a prior step's DDL must read the
    schema back through the connection instead.
    """
    return {row[1] for row in conn.execute(text(f"PRAGMA table_info({table})")).fetchall()}


def _live_tables(conn) -> set[str]:
    return {row[0] for row in conn.execute(text("SELECT name FROM sqlite_master WHERE type = 'table'")).fetchall()}


def _migrate_devices_columns(conn, inspector) -> None:
    existing = {col["name"] for col in inspector.get_columns("devices")}
    column_sql = {
        "display_name": "ALTER TABLE devices ADD COLUMN display_name VARCHAR(255)",
        "vendor": "ALTER TABLE devices ADD COLUMN vendor VARCHAR(120)",
        "device_type": "ALTER TABLE devices ADD COLUMN device_type VARCHAR(80)",
        "status": "ALTER TABLE devices ADD COLUMN status VARCHAR(20) NOT NULL DEFAULT 'unknown'",
        "icon": "ALTER TABLE devices ADD COLUMN icon VARCHAR(40) NOT NULL DEFAULT 'device'",
        "color": "ALTER TABLE devices ADD COLUMN color VARCHAR(16)",
        "vlan_id": "ALTER TABLE devices ADD COLUMN vlan_id VARCHAR(32)",
        "subnet": "ALTER TABLE devices ADD COLUMN subnet VARCHAR(64)",
        "topology_group_id": "ALTER TABLE devices ADD COLUMN topology_group_id INTEGER",
        "topology_group": "ALTER TABLE devices ADD COLUMN topology_group VARCHAR(120)",
        "tags": "ALTER TABLE devices ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'",
        "notes": "ALTER TABLE devices ADD COLUMN notes TEXT",
        "updated_at": "ALTER TABLE devices ADD COLUMN updated_at DATETIME",
    }
    for col, sql in column_sql.items():
        if col not in existing:
            conn.execute(text(sql))
    if "updated_at" not in existing:
        now = datetime.now(timezone.utc).isoformat()
        conn.execute(text("UPDATE devices SET updated_at = :now"), {"now": now})



def _migrate_topology_group_columns(conn, inspector) -> None:
    if "topology_groups" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("topology_groups")}
    column_sql = {
        "display_name": "ALTER TABLE topology_groups ADD COLUMN display_name VARCHAR(120)",
        "ip_range": "ALTER TABLE topology_groups ADD COLUMN ip_range VARCHAR(64)",
        "description": "ALTER TABLE topology_groups ADD COLUMN description TEXT",
        "updated_at": "ALTER TABLE topology_groups ADD COLUMN updated_at DATETIME",
    }
    for col, sql in column_sql.items():
        if col not in existing:
            conn.execute(text(sql))
    if "updated_at" not in existing:
        now = datetime.now(timezone.utc).isoformat()
        conn.execute(text("UPDATE topology_groups SET updated_at = :now WHERE updated_at IS NULL"), {"now": now})


def _migrate_topology_group_backfill(conn, inspector) -> None:
    if "topology_groups" not in inspector.get_table_names():
        return
    device_cols = {col["name"] for col in inspector.get_columns("devices")}
    if "topology_group_id" not in device_cols:
        return
    now = datetime.now(timezone.utc).isoformat()
    conn.execute(
        text(
            """
            INSERT INTO topology_groups (name, created_at, updated_at)
            SELECT DISTINCT d.topology_group, :now, :now
            FROM devices d
            WHERE d.topology_group IS NOT NULL
              AND TRIM(d.topology_group) <> ''
              AND NOT EXISTS (
                SELECT 1 FROM topology_groups g WHERE g.name = d.topology_group
              )
            """
        ),
        {"now": now},
    )
    conn.execute(
        text(
            """
            UPDATE devices
            SET topology_group_id = (
              SELECT g.id FROM topology_groups g WHERE g.name = devices.topology_group
            )
            WHERE topology_group_id IS NULL
              AND topology_group IS NOT NULL
              AND TRIM(topology_group) <> ''
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_subnets_id ON subnets (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_subnets_site_id ON subnets (site_id)"))


def _migrate_user_profile_columns(conn, inspector) -> None:
    if "users" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("users")}
    column_sql = {
        "display_name": "ALTER TABLE users ADD COLUMN display_name VARCHAR(100)",
        "avatar_data": "ALTER TABLE users ADD COLUMN avatar_data TEXT",
    }
    for col, sql in column_sql.items():
        if col not in existing:
            conn.execute(text(sql))


def _migrate_system_settings(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS system_settings (
                key VARCHAR(120) PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at DATETIME NOT NULL
            )
            """
        )
    )


def _migrate_relationship_traffic_columns(conn, inspector) -> None:
    if "device_relationships" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("device_relationships")}
    column_sql = {
        "traffic_outbound": "ALTER TABLE device_relationships ADD COLUMN traffic_outbound VARCHAR(240)",
        "traffic_inbound": "ALTER TABLE device_relationships ADD COLUMN traffic_inbound VARCHAR(240)",
    }
    for col, sql in column_sql.items():
        if col not in existing:
            conn.execute(text(sql))


def _migrate_relationship_direction_flags(conn, inspector) -> None:
    if "device_relationships" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("device_relationships")}
    column_sql = {
        "allow_outbound": "ALTER TABLE device_relationships ADD COLUMN allow_outbound BOOLEAN NOT NULL DEFAULT 1",
        "allow_inbound": "ALTER TABLE device_relationships ADD COLUMN allow_inbound BOOLEAN NOT NULL DEFAULT 1",
    }
    for col, sql in column_sql.items():
        if col not in existing:
            conn.execute(text(sql))


def _migrate_device_icon_default(conn, inspector) -> None:
    if "devices" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("devices")}
    if "icon" not in existing:
        return
    conn.execute(text("UPDATE devices SET icon = 'device' WHERE icon IS NULL OR TRIM(icon) = '' OR icon = 'unknown'"))


def _migrate_user_email(conn, inspector) -> None:
    if "users" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("users")}
    if "email" not in existing:
        conn.execute(text("ALTER TABLE users ADD COLUMN email VARCHAR(254)"))


def _migrate_topology_group_network_fields(conn, inspector) -> None:
    if "topology_groups" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("topology_groups")}
    column_sql = {
        "vlan_id": "ALTER TABLE topology_groups ADD COLUMN vlan_id VARCHAR(16)",
        "gateway": "ALTER TABLE topology_groups ADD COLUMN gateway VARCHAR(64)",
        "dns_servers": "ALTER TABLE topology_groups ADD COLUMN dns_servers VARCHAR(255)",
    }
    for col, sql in column_sql.items():
        if col not in existing:
            conn.execute(text(sql))


def _migrate_sites_table(conn, inspector) -> None:
    now = datetime.now(timezone.utc).isoformat()
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS sites (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(120) NOT NULL UNIQUE,
                display_name VARCHAR(120),
                description TEXT,
                address VARCHAR(255),
                color VARCHAR(16),
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_sites_id ON sites (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_sites_name ON sites (name)"))
    _ = now


def _migrate_device_site_id(conn, inspector) -> None:
    if "devices" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("devices")}
    if "site_id" not in existing:
        conn.execute(text("ALTER TABLE devices ADD COLUMN site_id INTEGER REFERENCES sites(id)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_devices_site_id ON devices (site_id)"))


def _migrate_alert_rules(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS alert_rules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(120) NOT NULL,
                enabled BOOLEAN NOT NULL DEFAULT 1,
                event_type VARCHAR(40) NOT NULL,
                device_id INTEGER,
                channels TEXT NOT NULL DEFAULT '[]',
                cooldown_minutes INTEGER NOT NULL DEFAULT 30,
                last_triggered_at DATETIME,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_alert_rules_id ON alert_rules (id)"))


def _migrate_notification_profiles(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS notification_profiles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(120) NOT NULL,
                provider VARCHAR(40) NOT NULL,
                enabled BOOLEAN NOT NULL DEFAULT 1,
                config_json TEXT NOT NULL DEFAULT '{}',
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_notification_profiles_id ON notification_profiles (id)"))


def _migrate_scheduled_discovery(conn, inspector) -> None:
    tables = set(inspector.get_table_names())
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS discovery_schedules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_user_id INTEGER NOT NULL REFERENCES users(id),
                name VARCHAR(120) NOT NULL,
                target VARCHAR(255) NOT NULL,
                scan_type VARCHAR(40) NOT NULL DEFAULT 'ping',
                enabled BOOLEAN NOT NULL DEFAULT 1,
                interval_minutes INTEGER NOT NULL DEFAULT 1440,
                confirm_large_scan BOOLEAN NOT NULL DEFAULT 0,
                topology_group_id INTEGER REFERENCES topology_groups(id) ON DELETE SET NULL,
                site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
                snmp_profile_id INTEGER REFERENCES snmp_profiles(id) ON DELETE SET NULL,
                snmp_targets_json TEXT NOT NULL DEFAULT '[]',
                notification_targets_json TEXT NOT NULL DEFAULT '[]',
                last_run_at DATETIME,
                next_run_at DATETIME,
                last_scan_id INTEGER REFERENCES discovery_scans(id) ON DELETE SET NULL,
                last_status VARCHAR(40),
                last_error TEXT,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_discovery_schedules_id ON discovery_schedules (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_discovery_schedules_owner_user_id ON discovery_schedules (owner_user_id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_discovery_schedules_next_run_at ON discovery_schedules (next_run_at)"))
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS discovery_observations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                schedule_id INTEGER NOT NULL REFERENCES discovery_schedules(id) ON DELETE CASCADE,
                scan_id INTEGER REFERENCES discovery_scans(id) ON DELETE SET NULL,
                device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
                observation_type VARCHAR(40) NOT NULL,
                status VARCHAR(20) NOT NULL DEFAULT 'open',
                ip_address VARCHAR(64),
                mac_address VARCHAR(64),
                hostname VARCHAR(255),
                summary VARCHAR(255) NOT NULL,
                details_json TEXT NOT NULL DEFAULT '{}',
                first_seen_at DATETIME NOT NULL,
                last_seen_at DATETIME NOT NULL,
                resolved_at DATETIME
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_discovery_observations_id ON discovery_observations (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_discovery_observations_schedule_id ON discovery_observations (schedule_id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_discovery_observations_scan_id ON discovery_observations (scan_id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_discovery_observations_device_id ON discovery_observations (device_id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_discovery_observations_status ON discovery_observations (status)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_discovery_observations_type ON discovery_observations (observation_type)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_discovery_observations_last_seen_at ON discovery_observations (last_seen_at)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_discovery_observations_ip ON discovery_observations (ip_address)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_discovery_observations_mac ON discovery_observations (mac_address)"))
    if "discovery_scans" in tables:
        existing = {col["name"] for col in inspector.get_columns("discovery_scans")}
        if "schedule_id" not in existing:
            conn.execute(text("ALTER TABLE discovery_scans ADD COLUMN schedule_id INTEGER REFERENCES discovery_schedules(id) ON DELETE SET NULL"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_discovery_scans_schedule_id ON discovery_scans (schedule_id)"))


def _migrate_monitor_history(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS device_monitor_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
                checked_at DATETIME NOT NULL,
                status VARCHAR(20) NOT NULL,
                rtt_ms REAL,
                port_results TEXT NOT NULL DEFAULT '[]'
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_monitor_history_id ON device_monitor_history (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_monitor_history_device_id ON device_monitor_history (device_id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_monitor_history_checked_at ON device_monitor_history (checked_at)"))


def _migrate_port_targets(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS device_port_targets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                device_id INTEGER REFERENCES devices(id) ON DELETE CASCADE,
                port INTEGER NOT NULL,
                label VARCHAR(60) NOT NULL,
                check_type VARCHAR(20) NOT NULL DEFAULT 'tcp',
                enabled BOOLEAN NOT NULL DEFAULT 1,
                created_at DATETIME NOT NULL
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_port_targets_id ON device_port_targets (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_port_targets_device_id ON device_port_targets (device_id)"))
    # Seed common ports so the feature works out of the box
    conn.execute(
        text(
            """
            INSERT OR IGNORE INTO device_port_targets (device_id, port, label, created_at)
            SELECT NULL, 22, 'SSH', datetime('now') WHERE NOT EXISTS (SELECT 1 FROM device_port_targets WHERE port = 22 AND device_id IS NULL)
            """
        )
    )
    conn.execute(
        text(
            """
            INSERT OR IGNORE INTO device_port_targets (device_id, port, label, created_at)
            SELECT NULL, 80, 'HTTP', datetime('now') WHERE NOT EXISTS (SELECT 1 FROM device_port_targets WHERE port = 80 AND device_id IS NULL)
            """
        )
    )
    conn.execute(
        text(
            """
            INSERT OR IGNORE INTO device_port_targets (device_id, port, label, created_at)
            SELECT NULL, 443, 'HTTPS', datetime('now') WHERE NOT EXISTS (SELECT 1 FROM device_port_targets WHERE port = 443 AND device_id IS NULL)
            """
        )
    )


def _migrate_subnets(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS subnets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(120) NOT NULL,
                cidr VARCHAR(50) NOT NULL UNIQUE,
                description TEXT,
                vlan_id VARCHAR(32),
                site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
                gateway VARCHAR(64),
                dns_servers VARCHAR(255),
                notes TEXT,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL
            )
            """
        )
    )


def _migrate_service_check_fields(conn, inspector) -> None:
    if "device_port_targets" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("device_port_targets")}
    if "check_type" not in existing:
        conn.execute(text("ALTER TABLE device_port_targets ADD COLUMN check_type VARCHAR(20) NOT NULL DEFAULT 'tcp'"))
    if "enabled" not in existing:
        conn.execute(text("ALTER TABLE device_port_targets ADD COLUMN enabled BOOLEAN NOT NULL DEFAULT 1"))


def _migrate_role_varchar(conn, inspector) -> None:
    # Remove the CHECK constraint on users.role so custom role names are accepted.
    # SQLite requires a full table recreation to drop constraints.
    table_sql = conn.execute(text(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'"
    )).scalar_one_or_none()
    if not table_sql:
        return

    # Fresh databases already use an unconstrained VARCHAR role. Rebuilding them
    # from the old fixed column list dropped every user column added after 0019.
    role_has_check = re.search(r"CHECK\s*\([^)]*\brole\b", table_sql, re.IGNORECASE | re.DOTALL)
    if role_has_check:
        # Preserve every live column, including ones introduced after this old
        # migration. PRAGMA exposes the column definitions without table-level
        # CHECK constraints, which is exactly what this rebuild needs.
        columns = conn.execute(text("PRAGMA table_info(users)")).fetchall()

        def quoted(identifier: str) -> str:
            return '"' + identifier.replace('"', '""') + '"'

        definitions: list[str] = []
        names: list[str] = []
        for _cid, name, declared_type, not_null, default, primary_key in columns:
            names.append(quoted(name))
            parts = [quoted(name), "VARCHAR(50)" if name == "role" else (declared_type or "BLOB")]
            if primary_key:
                parts.append("PRIMARY KEY")
            elif not_null:
                parts.append("NOT NULL")
            if default is not None:
                parts.append(f"DEFAULT {default}")
            definitions.append(" ".join(parts))

        column_list = ", ".join(names)
        conn.execute(text("DROP TABLE IF EXISTS users_new"))
        conn.execute(text(f"CREATE TABLE users_new ({', '.join(definitions)})"))
        conn.execute(text(f"INSERT INTO users_new ({column_list}) SELECT {column_list} FROM users"))
        conn.execute(text("DROP TABLE users"))
        conn.execute(text("ALTER TABLE users_new RENAME TO users"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_users_id ON users (id)"))
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_users_username ON users (username)"))

    # SQLAlchemy Enum stored member names (e.g. SUPER_ADMIN) instead of values (SuperAdmin).
    # Normalise to values so plain string comparisons work correctly.
    for name, value in [("SUPER_ADMIN", "SuperAdmin"), ("NETWORK_ADMIN", "NetworkAdmin"),
                        ("SECURITY_ANALYST", "SecurityAnalyst"), ("VIEWER", "Viewer")]:
        conn.execute(text(f"UPDATE users SET role = '{value}' WHERE role = '{name}'"))


def _migrate_dhcp_leases(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS dhcp_leases (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ip_address VARCHAR(64) NOT NULL,
                mac_address VARCHAR(64),
                hostname VARCHAR(255),
                expires_at DATETIME,
                is_active BOOLEAN NOT NULL DEFAULT 1,
                source VARCHAR(40) NOT NULL DEFAULT 'import',
                imported_at DATETIME NOT NULL
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_dhcp_leases_id ON dhcp_leases (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_dhcp_leases_ip ON dhcp_leases (ip_address)"))


def _migrate_alert_events(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS alert_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                alert_rule_id INTEGER REFERENCES alert_rules(id) ON DELETE SET NULL,
                alert_rule_name VARCHAR(120) NOT NULL DEFAULT '',
                device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
                event_type VARCHAR(60) NOT NULL,
                fired_at DATETIME NOT NULL,
                message TEXT NOT NULL DEFAULT ''
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_alert_events_id ON alert_events (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_alert_events_device ON alert_events (device_id)"))


def _migrate_device_monitor_status(conn, inspector) -> None:
    if "devices" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("devices")}
    if "monitor_status" not in existing:
        conn.execute(text("ALTER TABLE devices ADD COLUMN monitor_status VARCHAR(20)"))
    if "last_monitored_at" not in existing:
        conn.execute(text("ALTER TABLE devices ADD COLUMN last_monitored_at DATETIME"))


def _migrate_device_is_favourite(conn, inspector) -> None:
    if "devices" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("devices")}
    if "is_favourite" not in existing:
        conn.execute(text("ALTER TABLE devices ADD COLUMN is_favourite BOOLEAN DEFAULT 0"))


def _migrate_ip_reservations(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS ip_reservations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ip_address VARCHAR(64) NOT NULL UNIQUE,
                subnet_id INTEGER REFERENCES subnets(id) ON DELETE CASCADE,
                label VARCHAR(120) NOT NULL,
                mac_address VARCHAR(64),
                notes TEXT,
                reserved_by VARCHAR(80),
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_ip_reservations_id ON ip_reservations (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_ip_reservations_ip ON ip_reservations (ip_address)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_ip_reservations_subnet ON ip_reservations (subnet_id)"))


def _migrate_subnet_dhcp_range(conn, inspector) -> None:
    if "subnets" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("subnets")}
    if "dhcp_start" not in existing:
        conn.execute(text("ALTER TABLE subnets ADD COLUMN dhcp_start VARCHAR(64)"))
    if "dhcp_end" not in existing:
        conn.execute(text("ALTER TABLE subnets ADD COLUMN dhcp_end VARCHAR(64)"))


def _migrate_topology_group_dhcp_range(conn, inspector) -> None:
    if "topology_groups" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("topology_groups")}
    if "dhcp_start" not in existing:
        conn.execute(text("ALTER TABLE topology_groups ADD COLUMN dhcp_start VARCHAR(64)"))
    if "dhcp_end" not in existing:
        conn.execute(text("ALTER TABLE topology_groups ADD COLUMN dhcp_end VARCHAR(64)"))


def _migrate_backend_hot_path_indexes(conn, inspector) -> None:
    tables = set(inspector.get_table_names())
    if "device_monitor_history" in tables:
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_monitor_history_device_checked_at "
            "ON device_monitor_history (device_id, checked_at)"
        ))
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_monitor_history_checked_at_rtt "
            "ON device_monitor_history (checked_at, rtt_ms)"
        ))
    if "alert_events" in tables:
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_alert_events_device_fired_at "
            "ON alert_events (device_id, fired_at)"
        ))
    if "devices" in tables:
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_devices_status_monitor_status "
            "ON devices (status, monitor_status)"
        ))
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_devices_site_group_favourite_ip "
            "ON devices (site_id, topology_group_id, is_favourite, ip_address)"
        ))
    if "dhcp_leases" in tables:
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_dhcp_leases_active_ip "
            "ON dhcp_leases (is_active, ip_address)"
        ))
    if "ip_reservations" in tables:
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_ip_reservations_subnet_ip "
            "ON ip_reservations (subnet_id, ip_address)"
        ))


def _migrate_monitor_history_uptime_index(conn, inspector) -> None:
    """Make the monitoring uptime aggregates index-only.

    ``ix_monitor_history_device_checked_at`` narrows to the right rows but does
    not carry ``status``/``rtt_ms``, so the 24 h and 7 d uptime rollups do a
    table lookup per matching row. Over a week of history for a whole fleet
    that is hundreds of thousands of scattered page reads on every uncached
    /monitoring/devices call. Widening the index makes both aggregates a
    covering scan.
    """
    if "device_monitor_history" not in set(inspector.get_table_names()):
        return
    conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_monitor_history_device_checked_status "
        "ON device_monitor_history (device_id, checked_at, status, rtt_ms)"
    ))


def _migrate_monitor_http_options(conn, inspector) -> None:
    """Add the Uptime Kuma-style HTTP options without changing old monitors."""
    tables = set(inspector.get_table_names())
    if "monitors" not in tables:
        return
    existing = {col["name"] for col in inspector.get_columns("monitors")}
    columns = {
        "description": "TEXT",
        "tags_json": "TEXT NOT NULL DEFAULT '[]'",
        "max_redirects": "INTEGER NOT NULL DEFAULT 10",
        "accepted_status_codes": "VARCHAR(255) NOT NULL DEFAULT '200-399'",
        "request_headers_encrypted": "TEXT",
        "request_body_encrypted": "TEXT",
        "body_encoding": "VARCHAR(20) NOT NULL DEFAULT 'json'",
        "auth_type": "VARCHAR(20) NOT NULL DEFAULT 'none'",
        "auth_username": "VARCHAR(255)",
        "auth_password_encrypted": "TEXT",
        "bearer_token_encrypted": "TEXT",
        "oauth_token_url": "VARCHAR(2048)",
        "oauth_client_id": "VARCHAR(255)",
        "oauth_client_secret_encrypted": "TEXT",
        "oauth_scopes": "VARCHAR(1000)",
        "oauth_audience": "VARCHAR(1000)",
        "oauth_auth_method": "VARCHAR(30) NOT NULL DEFAULT 'client_secret_basic'",
        "proxy_url_encrypted": "TEXT",
        "tls_ca_encrypted": "TEXT",
        "tls_cert_encrypted": "TEXT",
        "tls_key_encrypted": "TEXT",
        "keyword": "VARCHAR(1000)",
        "keyword_inverted": "BOOLEAN NOT NULL DEFAULT 0",
        "json_path": "VARCHAR(1000)",
        "json_operator": "VARCHAR(20) NOT NULL DEFAULT 'equals'",
        "expected_value": "VARCHAR(2000)",
        "cache_bust": "BOOLEAN NOT NULL DEFAULT 0",
        "upside_down": "BOOLEAN NOT NULL DEFAULT 0",
        "retry_interval_seconds": "INTEGER NOT NULL DEFAULT 20",
        "certificate_expiry_alert": "BOOLEAN NOT NULL DEFAULT 0",
        "certificate_expiry_days": "INTEGER NOT NULL DEFAULT 14",
        "last_cert_expires_at": "DATETIME",
        "last_cert_issuer": "VARCHAR(255)",
    }
    for name, definition in columns.items():
        if name not in existing:
            conn.execute(text(f"ALTER TABLE monitors ADD COLUMN {name} {definition}"))
    # Preserve custom ranges configured before flexible status-code support.
    conn.execute(text(
        "UPDATE monitors SET accepted_status_codes = "
        "CAST(expected_status_min AS TEXT) || '-' || CAST(expected_status_max AS TEXT)"
    ))

    if "monitor_check_history" in tables:
        history_existing = {col["name"] for col in inspector.get_columns("monitor_check_history")}
        history_columns = {
            "assertion_detail": "VARCHAR(255)",
            "response_size_bytes": "INTEGER",
            "cert_expires_at": "DATETIME",
        }
        for name, definition in history_columns.items():
            if name not in history_existing:
                conn.execute(text(f"ALTER TABLE monitor_check_history ADD COLUMN {name} {definition}"))


def _migrate_user_device_favourites(conn, inspector) -> None:
    tables = set(inspector.get_table_names())
    if "user_device_favourites" not in tables:
        conn.execute(text(
            """
            CREATE TABLE user_device_favourites (
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
                PRIMARY KEY (user_id, device_id)
            )
            """
        ))
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_user_device_favourites_user_id "
            "ON user_device_favourites (user_id)"
        ))


def _migrate_user_monitor_favourites(conn, inspector) -> None:
    tables = set(inspector.get_table_names())
    if "user_monitor_favourites" not in tables:
        conn.execute(text(
            """
            CREATE TABLE user_monitor_favourites (
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
                PRIMARY KEY (user_id, monitor_id)
            )
            """
        ))
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_user_monitor_favourites_user_id "
            "ON user_monitor_favourites (user_id)"
        ))


def _migrate_topology_layout_display_prefs(conn, inspector) -> None:
    if "topology_layouts" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("topology_layouts")}
    if "display_prefs_json" not in existing:
        conn.execute(text("ALTER TABLE topology_layouts ADD COLUMN display_prefs_json TEXT"))


def _migrate_topology_layouts(conn, inspector) -> None:
    tables = set(inspector.get_table_names())
    if "topology_layouts" not in tables:
        conn.execute(text(
            """
            CREATE TABLE topology_layouts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_user_id INTEGER NOT NULL REFERENCES users(id),
                name VARCHAR(80) NOT NULL,
                positions_json TEXT NOT NULL,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL,
                UNIQUE (owner_user_id, name)
            )
            """
        ))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_topology_layouts_id ON topology_layouts (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_topology_layouts_owner_user_id ON topology_layouts (owner_user_id)"))


def _migrate_snmp_profiles(conn, inspector) -> None:
    tables = set(inspector.get_table_names())
    if "snmp_profiles" not in tables:
        conn.execute(text(
            """
            CREATE TABLE snmp_profiles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(120) NOT NULL UNIQUE,
                version VARCHAR(16) NOT NULL DEFAULT 'v2c',
                community_encrypted TEXT NOT NULL,
                port INTEGER NOT NULL DEFAULT 161,
                timeout_seconds INTEGER NOT NULL DEFAULT 3,
                retries INTEGER NOT NULL DEFAULT 1,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL
            )
            """
        ))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_snmp_profiles_id ON snmp_profiles (id)"))
    existing = {col["name"] for col in inspector.get_columns("devices")}
    if "snmp_profile_id" not in existing:
        conn.execute(text("ALTER TABLE devices ADD COLUMN snmp_profile_id INTEGER REFERENCES snmp_profiles(id)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_devices_snmp_profile_id ON devices (snmp_profile_id)"))


def _migrate_lldp_neighbours(conn, inspector) -> None:
    tables = set(inspector.get_table_names())
    if "lldp_neighbours" not in tables:
        conn.execute(text(
            """
            CREATE TABLE lldp_neighbours (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                source_device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
                local_port_index INTEGER NOT NULL,
                local_port_id VARCHAR(255),
                local_port_desc VARCHAR(255),
                remote_chassis_id VARCHAR(64) NOT NULL,
                remote_port_id VARCHAR(255),
                remote_port_desc VARCHAR(255),
                remote_sys_name VARCHAR(255),
                remote_mgmt_addr VARCHAR(64),
                matched_device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
                dismissed BOOLEAN NOT NULL DEFAULT 0,
                last_seen DATETIME NOT NULL,
                created_at DATETIME NOT NULL,
                CONSTRAINT uq_lldp_neighbour UNIQUE (source_device_id, local_port_index, remote_chassis_id)
            )
            """
        ))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_lldp_neighbours_id ON lldp_neighbours (id)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_lldp_neighbours_source_device_id ON lldp_neighbours (source_device_id)"))


def _migrate_device_os(conn, inspector) -> None:
    existing = {col["name"] for col in inspector.get_columns("devices")}
    if "os" not in existing:
        conn.execute(text("ALTER TABLE devices ADD COLUMN os VARCHAR(255)"))


def _migrate_alert_rule_threshold_ms(conn, inspector) -> None:
    if "alert_rules" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("alert_rules")}
    if "threshold_ms" not in existing:
        conn.execute(text("ALTER TABLE alert_rules ADD COLUMN threshold_ms INTEGER"))


def _migrate_alert_rule_ping_loss(conn, inspector) -> None:
    if "alert_rules" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("alert_rules")}
    if "loss_pct_threshold" not in existing:
        conn.execute(text("ALTER TABLE alert_rules ADD COLUMN loss_pct_threshold REAL"))
    if "loss_window_minutes" not in existing:
        conn.execute(text("ALTER TABLE alert_rules ADD COLUMN loss_window_minutes INTEGER"))


def _migrate_device_monitoring_fields(conn, inspector) -> None:
    existing = {col["name"] for col in inspector.get_columns("devices")}
    if "monitoring_paused" not in existing:
        conn.execute(text("ALTER TABLE devices ADD COLUMN monitoring_paused BOOLEAN NOT NULL DEFAULT 0"))
    if "lifecycle" not in existing:
        conn.execute(text("ALTER TABLE devices ADD COLUMN lifecycle VARCHAR(20) NOT NULL DEFAULT 'active'"))


def _migrate_device_expected_status(conn, inspector) -> None:
    """Store expected reachability and snapshot compliance with every poll."""
    device_columns = {col["name"] for col in inspector.get_columns("devices")}
    if "expected_status" not in device_columns:
        conn.execute(text(
            "ALTER TABLE devices ADD COLUMN expected_status VARCHAR(20) NOT NULL DEFAULT 'online'"
        ))

    if "device_monitor_history" not in set(inspector.get_table_names()):
        return
    history_columns = {col["name"] for col in inspector.get_columns("device_monitor_history")}
    if "expected_status" not in history_columns:
        conn.execute(text(
            "ALTER TABLE device_monitor_history ADD COLUMN expected_status VARCHAR(20) NOT NULL DEFAULT 'online'"
        ))
    if "is_healthy" not in history_columns:
        conn.execute(text("ALTER TABLE device_monitor_history ADD COLUMN is_healthy BOOLEAN"))
        conn.execute(text(
            "UPDATE device_monitor_history "
            "SET is_healthy = CASE "
            "WHEN status = 'online' THEN 1 "
            "WHEN status = 'offline' THEN 0 "
            "ELSE NULL END"
        ))
    conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_monitor_history_device_checked_health "
        "ON device_monitor_history (device_id, checked_at, is_healthy, status, rtt_ms)"
    ))


def _migrate_service_check_http_path(conn, inspector) -> None:
    if "device_port_targets" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("device_port_targets")}
    if "http_path" not in existing:
        conn.execute(text("ALTER TABLE device_port_targets ADD COLUMN http_path VARCHAR(200)"))


def _migrate_notification_deliveries(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS notification_deliveries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                rule_name VARCHAR(120) NOT NULL DEFAULT '',
                device_id INTEGER,
                target VARCHAR(120) NOT NULL,
                status VARCHAR(12) NOT NULL,
                detail VARCHAR(255) NOT NULL DEFAULT '',
                sent_at DATETIME NOT NULL
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_notification_deliveries_id ON notification_deliveries (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_notification_deliveries_sent_at ON notification_deliveries (sent_at)"))


def _migrate_ip_reservation_expiry(conn, inspector) -> None:
    if "ip_reservations" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("ip_reservations")}
    if "expires_at" not in existing:
        conn.execute(text("ALTER TABLE ip_reservations ADD COLUMN expires_at DATETIME"))


def _migrate_ip_reservation_reminder(conn, inspector) -> None:
    if "ip_reservations" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("ip_reservations")}
    if "reminder_sent_at" not in existing:
        conn.execute(text("ALTER TABLE ip_reservations ADD COLUMN reminder_sent_at DATETIME"))


def _migrate_saved_security_searches(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS saved_security_searches (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name VARCHAR(80) NOT NULL,
                filters_json TEXT NOT NULL DEFAULT '{}',
                created_at DATETIME NOT NULL,
                CONSTRAINT uq_saved_search_owner_name UNIQUE (owner_user_id, name)
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_saved_security_searches_id ON saved_security_searches (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_saved_security_searches_owner ON saved_security_searches (owner_user_id)"))


def _migrate_device_types(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS device_types (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                value VARCHAR(80) NOT NULL UNIQUE,
                label VARCHAR(80) NOT NULL,
                icon VARCHAR(80) NOT NULL DEFAULT 'device',
                is_builtin BOOLEAN NOT NULL DEFAULT 0,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_device_types_id ON device_types (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_device_types_value ON device_types (value)"))


def _migrate_oidc_login_states(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS oidc_login_states (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                state VARCHAR(128) NOT NULL UNIQUE,
                nonce VARCHAR(128) NOT NULL,
                code_verifier VARCHAR(128) NOT NULL,
                redirect_uri VARCHAR(512) NOT NULL,
                created_at DATETIME NOT NULL,
                expires_at DATETIME NOT NULL,
                used_at DATETIME
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_oidc_login_states_id ON oidc_login_states (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_oidc_login_states_state ON oidc_login_states (state)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_oidc_login_states_expires_at ON oidc_login_states (expires_at)"))


def _migrate_external_identities(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS external_identities (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                provider_key VARCHAR(40) NOT NULL DEFAULT 'oidc',
                issuer VARCHAR(255) NOT NULL,
                subject VARCHAR(255) NOT NULL,
                user_id INTEGER NOT NULL REFERENCES users (id),
                email VARCHAR(254),
                email_verified BOOLEAN NOT NULL DEFAULT 0,
                display_name VARCHAR(100),
                created_at DATETIME NOT NULL,
                last_login_at DATETIME,
                CONSTRAINT uq_external_identity_issuer_subject UNIQUE (issuer, subject)
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_identities_id ON external_identities (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_identities_issuer ON external_identities (issuer)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_identities_subject ON external_identities (subject)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_identities_user_id ON external_identities (user_id)"))


def _migrate_api_keys(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS api_keys (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users (id),
                name VARCHAR(100) NOT NULL,
                prefix VARCHAR(16) NOT NULL UNIQUE,
                suffix VARCHAR(4),
                key_hash VARCHAR(64) NOT NULL,
                created_at DATETIME NOT NULL,
                expires_at DATETIME,
                last_used_at DATETIME,
                last_used_ip VARCHAR(64),
                revoked_at DATETIME,
                revoked_reason VARCHAR(120),
                created_ip VARCHAR(64)
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_api_keys_id ON api_keys (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_api_keys_user_id ON api_keys (user_id)"))
    conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_api_keys_prefix ON api_keys (prefix)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_api_keys_expires_at ON api_keys (expires_at)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_api_keys_revoked_at ON api_keys (revoked_at)"))


def _migrate_api_key_rate_limit(conn, inspector) -> None:
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS api_key_throttle_state (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                subject VARCHAR(255) NOT NULL UNIQUE,
                window_started_at DATETIME,
                request_count INTEGER NOT NULL DEFAULT 0,
                failed_attempts INTEGER NOT NULL DEFAULT 0,
                locked_until DATETIME,
                updated_at DATETIME NOT NULL
            )
            """
        )
    )
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_api_key_throttle_state_id ON api_key_throttle_state (id)"))
    conn.execute(
        text("CREATE UNIQUE INDEX IF NOT EXISTS ix_api_key_throttle_state_subject ON api_key_throttle_state (subject)")
    )
    conn.execute(
        text("CREATE INDEX IF NOT EXISTS ix_api_key_throttle_state_locked_until ON api_key_throttle_state (locked_until)")
    )


def _migrate_api_key_display_suffix(conn, inspector) -> None:
    if "api_keys" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("api_keys")}
    if "suffix" not in existing:
        conn.execute(text("ALTER TABLE api_keys ADD COLUMN suffix VARCHAR(4)"))


def _migrate_external_ip_tracking(conn, _inspector) -> None:
    conn.execute(text("""
        CREATE TABLE IF NOT EXISTS external_ip_pools (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name VARCHAR(120) NOT NULL,
            cidr VARCHAR(128) NOT NULL UNIQUE,
            provider VARCHAR(80),
            account VARCHAR(120),
            description TEXT,
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL
        )
    """))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_ip_pools_id ON external_ip_pools (id)"))
    if "cidr" in _live_columns(conn, "external_ip_pools"):
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_external_ip_pools_cidr ON external_ip_pools (cidr)"))
    conn.execute(text("""
        CREATE TABLE IF NOT EXISTS external_ip_assignments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            pool_id INTEGER NOT NULL REFERENCES external_ip_pools (id) ON DELETE CASCADE,
            ip_address VARCHAR(64) NOT NULL UNIQUE,
            label VARCHAR(120) NOT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'in_use',
            provider VARCHAR(80),
            account VARCHAR(120),
            owner VARCHAR(120),
            service VARCHAR(120),
            tags VARCHAR(500),
            notes TEXT,
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL
        )
    """))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_ip_assignments_id ON external_ip_assignments (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_ip_assignments_pool_id ON external_ip_assignments (pool_id)"))
    conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_external_ip_assignments_ip ON external_ip_assignments (ip_address)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_ip_assignments_status ON external_ip_assignments (status)"))


def _migrate_user_whats_new_ack(conn, inspector) -> None:
    if "users" not in _live_tables(conn):
        return
    existing = _live_columns(conn, "users")
    if "whats_new_acknowledged_version" not in existing:
        conn.execute(text("ALTER TABLE users ADD COLUMN whats_new_acknowledged_version VARCHAR(40)"))


def _migrate_layout_share_codes(conn, inspector) -> None:
    existing = {col["name"] for col in inspector.get_columns("topology_layouts")}
    if "share_code" not in existing:
        conn.execute(text("ALTER TABLE topology_layouts ADD COLUMN share_code VARCHAR(24)"))
    conn.execute(
        text("CREATE UNIQUE INDEX IF NOT EXISTS ix_topology_layouts_share_code ON topology_layouts (share_code)")
    )


def _migrate_relationship_link_speed(conn, inspector) -> None:
    existing = {col["name"] for col in inspector.get_columns("device_relationships")}
    if "link_speed_mbps" not in existing:
        conn.execute(text("ALTER TABLE device_relationships ADD COLUMN link_speed_mbps INTEGER"))


def _migrate_service_check_http_options(conn, inspector) -> None:
    if "device_port_targets" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("device_port_targets")}
    if "http_method" not in existing:
        conn.execute(text("ALTER TABLE device_port_targets ADD COLUMN http_method VARCHAR(10) NOT NULL DEFAULT 'GET'"))
    if "expected_status_min" not in existing:
        conn.execute(text("ALTER TABLE device_port_targets ADD COLUMN expected_status_min INTEGER NOT NULL DEFAULT 200"))
    if "expected_status_max" not in existing:
        conn.execute(text("ALTER TABLE device_port_targets ADD COLUMN expected_status_max INTEGER NOT NULL DEFAULT 399"))
    if "timeout_seconds" not in existing:
        conn.execute(text("ALTER TABLE device_port_targets ADD COLUMN timeout_seconds REAL"))
    if "verify_tls" not in existing:
        conn.execute(text("ALTER TABLE device_port_targets ADD COLUMN verify_tls BOOLEAN NOT NULL DEFAULT 0"))
    if "follow_redirects" not in existing:
        conn.execute(text("ALTER TABLE device_port_targets ADD COLUMN follow_redirects BOOLEAN NOT NULL DEFAULT 1"))


def _migrate_alert_rule_service_check(conn, inspector) -> None:
    if "alert_rules" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("alert_rules")}
    if "port_target_id" not in existing:
        conn.execute(text("ALTER TABLE alert_rules ADD COLUMN port_target_id INTEGER"))


def _migrate_alert_rule_monitor(conn, inspector) -> None:
    if "alert_rules" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("alert_rules")}
    if "monitor_id" not in existing:
        conn.execute(text("ALTER TABLE alert_rules ADD COLUMN monitor_id INTEGER"))


def _migrate_topology_group_color(conn, inspector) -> None:
    if "topology_groups" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("topology_groups")}
    if "color" not in existing:
        conn.execute(text("ALTER TABLE topology_groups ADD COLUMN color VARCHAR(16)"))


def _migrate_user_entity_colors(conn, inspector) -> None:
    if "users" not in _live_tables(conn):
        return
    existing = _live_columns(conn, "users")
    if "entity_colors_enabled" not in existing:
        conn.execute(text(
            "ALTER TABLE users ADD COLUMN entity_colors_enabled BOOLEAN NOT NULL DEFAULT 1"
        ))


def _migrate_user_schema_repair(conn, inspector) -> None:
    """Repair clean installs affected by the old destructive 0019 rebuild.

    Some databases have 0047 and 0058 in ``schema_migrations`` even though the
    stale inspector caused those migrations to skip their columns. This new
    migration deliberately checks the live schema instead of trusting that ledger.
    """
    if "users" not in _live_tables(conn):
        return
    existing = _live_columns(conn, "users")
    if "whats_new_acknowledged_version" not in existing:
        conn.execute(text("ALTER TABLE users ADD COLUMN whats_new_acknowledged_version VARCHAR(40)"))
    if "entity_colors_enabled" not in existing:
        conn.execute(text(
            "ALTER TABLE users ADD COLUMN entity_colors_enabled BOOLEAN NOT NULL DEFAULT 1"
        ))


def _migrate_ipam_reservation_claim_permission(conn, inspector) -> None:
    if "system_settings" not in inspector.get_table_names():
        return
    raw = conn.execute(text(
        "SELECT value FROM system_settings WHERE key = 'role_permissions'"
    )).scalar_one_or_none()
    if not raw:
        return
    try:
        roles = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return
    network_admin = roles.get("NetworkAdmin")
    if not isinstance(network_admin, list) or "ipam_reservation_claim" in network_admin:
        return
    network_admin.append("ipam_reservation_claim")
    conn.execute(
        text("UPDATE system_settings SET value = :value, updated_at = :now WHERE key = 'role_permissions'"),
        {"value": json.dumps(roles), "now": datetime.now(timezone.utc).isoformat()},
    )


def _migrate_status_pages(conn, inspector) -> None:
    from app.models.status_page import OPEN_INCIDENT_DEFAULT_EVENTS

    if "alert_rules" in _live_tables(conn):
        existing = _live_columns(conn, "alert_rules")
        if "open_incident" not in existing:
            conn.execute(text("ALTER TABLE alert_rules ADD COLUMN open_incident BOOLEAN NOT NULL DEFAULT 0"))
            events = ", ".join(f"'{event}'" for event in sorted(OPEN_INCIDENT_DEFAULT_EVENTS))
            conn.execute(text(f"UPDATE alert_rules SET open_incident = 1 WHERE event_type IN ({events})"))
        if "incident_min_failures" not in existing:
            conn.execute(text("ALTER TABLE alert_rules ADD COLUMN incident_min_failures INTEGER NOT NULL DEFAULT 3"))
    if "status_incident_sources" in _live_tables(conn):
        conn.execute(text(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_status_incident_sources_active "
            "ON status_incident_sources (source_key, condition_family, page_id) WHERE active = 1"
        ))
    if "monitor_check_history" in _live_tables(conn):
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_monitor_check_history_monitor_checked "
            "ON monitor_check_history (monitor_id, checked_at, status, response_time_ms)"
        ))
    _append_network_admin_permission(conn, "status_page_manage")


_LEGACY_CLOUD_ASSET_KINDS = {
    "ec2": "server",
    "vm": "server",
    "load_balancer": "load_balancer",
    "nat_gateway": "network",
    "k8s_ingress": "network",
    "cdn": "network",
    "database": "database",
    "storage": "storage",
    "other": "other",
}


def _migrate_shrink_avatars(conn, inspector) -> None:
    """Re-encode large stored avatars; one that cannot be decoded is left exactly as it was."""
    from app.core.image_validation import AVATAR_KEEP_BYTES, shrink_avatar_data_uri

    if "avatar_data" not in _live_columns(conn, "users"):
        return
    rows = conn.execute(
        text("SELECT id, avatar_data FROM users WHERE avatar_data IS NOT NULL AND length(avatar_data) > :limit"),
        {"limit": AVATAR_KEEP_BYTES},
    ).fetchall()
    for user_id, avatar in rows:
        try:
            shrunk = shrink_avatar_data_uri(avatar)
        except Exception:
            logger.warning("Kept user %s avatar unchanged: it could not be decoded for resizing", user_id)
            continue
        if shrunk != avatar:
            conn.execute(text("UPDATE users SET avatar_data = :avatar WHERE id = :id"), {"avatar": shrunk, "id": user_id})


def _migrate_cloud_asset_types(conn, inspector) -> None:
    """Map old fixed kinds onto the plain built-in types; keep any other value as a custom type."""
    from hashlib import sha256
    from app.models.cloud import BUILT_IN_CLOUD_ASSET_TYPE_VALUES, normalize_cloud_asset_type_value

    conn.execute(text("""
        CREATE TABLE IF NOT EXISTS cloud_asset_types (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            value VARCHAR(40) NOT NULL,
            label VARCHAR(80) NOT NULL,
            created_at DATETIME NOT NULL
        )
    """))
    conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_cloud_asset_types_value ON cloud_asset_types (value)"))
    if "cloud_assets" not in _live_tables(conn):
        return
    custom = {row[0] for row in conn.execute(text("SELECT value FROM cloud_asset_types")).fetchall()}
    kinds = [row[0] for row in conn.execute(text("SELECT DISTINCT kind FROM cloud_assets WHERE kind IS NOT NULL")).fetchall()]
    now = datetime.now(timezone.utc).replace(tzinfo=None).isoformat(sep=" ")
    for kind in kinds:
        cleaned = " ".join(kind.split())
        target = _LEGACY_CLOUD_ASSET_KINDS.get(cleaned.lower()) or normalize_cloud_asset_type_value(cleaned) or None
        # Old records were not limited to today's ASCII type keys. Preserve a
        # nonempty label even when normalisation produces no usable key.
        if cleaned and target is None:
            target = "legacy_" + sha256(cleaned.encode("utf-8")).hexdigest()[:32]
        if target and target not in BUILT_IN_CLOUD_ASSET_TYPE_VALUES and target not in custom:
            label = cleaned.replace("_", " ")
            conn.execute(
                text("INSERT INTO cloud_asset_types (value, label, created_at) VALUES (:value, :label, :now)"),
                {"value": target, "label": (label[:1].upper() + label[1:])[:80], "now": now},
            )
            custom.add(target)
        if target != kind:
            conn.execute(text("UPDATE cloud_assets SET kind = :target WHERE kind = :kind"), {"target": target, "kind": kind})


def _append_network_admin_permission(conn, permission: str) -> None:
    if "system_settings" not in _live_tables(conn):
        return
    raw = conn.execute(text("SELECT value FROM system_settings WHERE key = 'role_permissions'")).scalar_one_or_none()
    if not raw:
        return
    try:
        roles = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return
    network_admin = roles.get("NetworkAdmin") if isinstance(roles, dict) else None
    if not isinstance(network_admin, list) or permission in network_admin:
        return
    network_admin.append(permission)
    conn.execute(
        text("UPDATE system_settings SET value = :value, updated_at = :now WHERE key = 'role_permissions'"),
        {"value": json.dumps(roles), "now": datetime.now(timezone.utc).isoformat()},
    )


def _migrate_service_check_order(conn, inspector) -> None:
    if "device_port_targets" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("device_port_targets")}
    if "sort_order" not in existing:
        conn.execute(text("ALTER TABLE device_port_targets ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0"))
    rows = conn.execute(text(
        "SELECT id FROM device_port_targets ORDER BY lower(label), port, id"
    )).all()
    for index, row in enumerate(rows, start=1):
        conn.execute(text(
            "UPDATE device_port_targets SET sort_order = :sort_order WHERE id = :id"
        ), {"sort_order": index, "id": row[0]})


def _migrate_external_ip_allocation_groups(conn, inspector) -> None:
    if "external_ip_pools" not in _live_tables(conn):
        return
    existing = _live_columns(conn, "external_ip_pools")
    if "region" not in existing:
        conn.execute(text("ALTER TABLE external_ip_pools ADD COLUMN region VARCHAR(120)"))
    conn.execute(text("""
        CREATE TABLE IF NOT EXISTS external_ip_ranges (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            pool_id INTEGER NOT NULL REFERENCES external_ip_pools (id) ON DELETE CASCADE,
            cidr VARCHAR(128) NOT NULL UNIQUE,
            created_at DATETIME NOT NULL
        )
    """))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_ip_ranges_id ON external_ip_ranges (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_ip_ranges_pool_id ON external_ip_ranges (pool_id)"))
    conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_external_ip_ranges_cidr ON external_ip_ranges (cidr)"))
    if "cidr" in existing:
        conn.execute(text("""
            INSERT OR IGNORE INTO external_ip_ranges (pool_id, cidr, created_at)
            SELECT id, cidr, created_at FROM external_ip_pools
        """))


def _migrate_external_ip_provider_icons(conn, inspector) -> None:
    if "external_ip_pools" not in _live_tables(conn):
        return
    existing = _live_columns(conn, "external_ip_pools")
    if "provider" not in existing:
        return
    if "provider_icon" not in existing:
        conn.execute(text("ALTER TABLE external_ip_pools ADD COLUMN provider_icon VARCHAR(40) NOT NULL DEFAULT 'cloud'"))
        conn.execute(text("""
            UPDATE external_ip_pools
            SET provider_icon = CASE
                WHEN lower(trim(coalesce(provider, ''))) LIKE '%aws%' OR lower(trim(coalesce(provider, ''))) LIKE '%amazon%' THEN 'aws'
                WHEN lower(trim(coalesce(provider, ''))) LIKE '%azure%' OR lower(trim(coalesce(provider, ''))) LIKE '%microsoft%' THEN 'azure'
                WHEN lower(trim(coalesce(provider, ''))) LIKE '%cloudflare%' THEN 'cloudflare'
                WHEN lower(trim(coalesce(provider, ''))) LIKE '%google cloud%' OR lower(trim(coalesce(provider, ''))) = 'gcp' THEN 'google_cloud'
                ELSE provider_icon
            END
        """))


def _migrate_external_ip_custom_icons(conn, inspector) -> None:
    if "external_ip_pools" not in _live_tables(conn):
        return
    existing = _live_columns(conn, "external_ip_pools")
    if "provider" not in existing:
        return
    if "provider_icon_data" not in existing:
        conn.execute(text("ALTER TABLE external_ip_pools ADD COLUMN provider_icon_data TEXT"))


# Built-in cloud providers seeded by 0068. The `builtin` flag now only marks provenance —
# these rows can be edited and deleted like any other, and the seed never runs again.
_BUILTIN_CLOUD_PROVIDERS = (
    ("aws", "AWS", ["amazon", "amazon web services", "ec2"], "aws"),
    ("azure", "Azure", ["microsoft", "microsoft azure"], "azure"),
    ("google-cloud", "Google Cloud", ["gcp", "google"], "google_cloud"),
)


def _migrate_cloud_providers(conn, inspector) -> None:
    """Promote providers from a free-text string + JSON blob to a real table."""
    conn.execute(text("""
        CREATE TABLE IF NOT EXISTS cloud_providers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key VARCHAR(60) NOT NULL UNIQUE,
            name VARCHAR(80) NOT NULL,
            aliases TEXT,
            icon VARCHAR(40) NOT NULL DEFAULT 'cloud',
            icon_data TEXT,
            builtin BOOLEAN NOT NULL DEFAULT 0,
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL
        )
    """))
    conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_cloud_providers_key ON cloud_providers (key)"))

    now = datetime.now(timezone.utc)
    for key, name, aliases, icon in _BUILTIN_CLOUD_PROVIDERS:
        conn.execute(
            text("""
                INSERT OR IGNORE INTO cloud_providers (key, name, aliases, icon, builtin, created_at, updated_at)
                VALUES (:key, :name, :aliases, :icon, 1, :now, :now)
            """),
            {"key": key, "name": name, "aliases": json.dumps(aliases), "icon": icon, "now": now},
        )

    # Import the custom catalogue that lived in the `cloud_provider_catalog` system setting.
    # The setting row is deliberately left in place for one release as a rollback path.
    row = conn.execute(text("SELECT value FROM system_settings WHERE key = 'cloud_provider_catalog'")).fetchone()
    if row is not None and row[0]:
        try:
            entries = json.loads(row[0])
        except (TypeError, ValueError):
            entries = []
        for entry in entries if isinstance(entries, list) else []:
            if not isinstance(entry, dict):
                continue
            key = str(entry.get("key") or "").strip()
            name = str(entry.get("name") or "").strip()
            if not key or not name:
                continue
            aliases = entry.get("aliases") or []
            icon_data = entry.get("icon_data")
            conn.execute(
                text("""
                    INSERT OR IGNORE INTO cloud_providers (key, name, aliases, icon, icon_data, builtin, created_at, updated_at)
                    VALUES (:key, :name, :aliases, :icon, :icon_data, 0, :now, :now)
                """),
                {
                    "key": key, "name": name,
                    "aliases": json.dumps(aliases if isinstance(aliases, list) else []),
                    "icon": "custom" if icon_data else "cloud",
                    "icon_data": icon_data, "now": now,
                },
            )

    # Adopt any provider strings already used by pools that matched no catalogue entry.
    if "external_ip_pools" in _live_tables(conn):
        existing = _live_columns(conn, "external_ip_pools")
        if "provider" in existing:
            for (value,) in conn.execute(text(
                "SELECT DISTINCT TRIM(provider) FROM external_ip_pools WHERE TRIM(COALESCE(provider, '')) <> ''"
            )).fetchall():
                key = re.sub(r"[^a-z0-9]+", "-", value.strip().lower()).strip("-")[:60]
                if not key:
                    continue
                icon = "cloud"
                if "provider_icon" in existing:
                    icon_row = conn.execute(
                        text("SELECT provider_icon FROM external_ip_pools WHERE TRIM(provider) = :value AND provider_icon IS NOT NULL LIMIT 1"),
                        {"value": value.strip()},
                    ).fetchone()
                    if icon_row is not None and icon_row[0]:
                        icon = icon_row[0]
                conn.execute(
                    text("""
                        INSERT OR IGNORE INTO cloud_providers (key, name, aliases, icon, builtin, created_at, updated_at)
                        VALUES (:key, :name, '[]', :icon, 0, :now, :now)
                    """),
                    {"key": key, "name": value.strip(), "icon": icon, "now": now},
                )


def _migrate_cloud_assets(conn, inspector) -> None:
    """Create the asset tier and point assignments at it."""
    conn.execute(text("""
        CREATE TABLE IF NOT EXISTS cloud_assets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name VARCHAR(120) NOT NULL,
            kind VARCHAR(40),
            provider_id INTEGER REFERENCES cloud_providers (id) ON DELETE SET NULL,
            account VARCHAR(120),
            region VARCHAR(120),
            device_id INTEGER REFERENCES devices (id) ON DELETE SET NULL,
            description TEXT,
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL,
            CONSTRAINT uq_cloud_assets_identity UNIQUE (provider_id, account, name)
        )
    """))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_cloud_assets_provider_id ON cloud_assets (provider_id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_cloud_assets_device_id ON cloud_assets (device_id)"))

    if "external_ip_assignments" in _live_tables(conn):
        existing = _live_columns(conn, "external_ip_assignments")
        if "asset_id" not in existing:
            conn.execute(text("ALTER TABLE external_ip_assignments ADD COLUMN asset_id INTEGER REFERENCES cloud_assets (id) ON DELETE SET NULL"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_ip_assignments_asset_id ON external_ip_assignments (asset_id)"))


def _migrate_external_ip_asset_backfill(conn, inspector) -> None:
    """Synthesise assets from the fields that were standing in for them.

    Addresses that shared a (provider, account, service, label) tuple were the user's
    way of saying "these belong to the same EC2 instance". Collapse each distinct tuple
    into one asset. Nothing is deleted — rows with no usable label keep asset_id NULL
    and surface under an "Unassigned" bucket in the UI.
    """
    if "external_ip_assignments" not in _live_tables(conn):
        return
    existing = _live_columns(conn, "external_ip_assignments")
    if "asset_id" not in existing or "service" not in existing:
        return

    now = datetime.now(timezone.utc)
    rows = conn.execute(text("""
        SELECT id, TRIM(COALESCE(provider, '')), TRIM(COALESCE(account, '')),
               TRIM(COALESCE(service, '')), TRIM(COALESCE(label, ''))
        FROM external_ip_assignments
        WHERE asset_id IS NULL
    """)).fetchall()

    cache: dict[tuple, int] = {}
    for assignment_id, provider, account, service, label in rows:
        if not label:
            continue
        provider_id = None
        if provider:
            key = re.sub(r"[^a-z0-9]+", "-", provider.lower()).strip("-")[:60]
            found = conn.execute(text("SELECT id FROM cloud_providers WHERE key = :key"), {"key": key}).fetchone()
            provider_id = found[0] if found is not None else None
        kind = re.sub(r"[^a-z0-9]+", "_", service.lower()).strip("_")[:40] or None
        identity = (provider_id, account or None, label)
        asset_id = cache.get(identity)
        if asset_id is None:
            found = conn.execute(
                text("""
                    SELECT id FROM cloud_assets
                    WHERE name = :name
                      AND ((provider_id IS NULL AND :provider_id IS NULL) OR provider_id = :provider_id)
                      AND ((account IS NULL AND :account IS NULL) OR account = :account)
                """),
                {"name": label, "provider_id": provider_id, "account": account or None},
            ).fetchone()
            if found is not None:
                asset_id = found[0]
            else:
                asset_id = conn.execute(
                    text("""
                        INSERT INTO cloud_assets (name, kind, provider_id, account, region, created_at, updated_at)
                        VALUES (:name, :kind, :provider_id, :account, NULL, :now, :now)
                    """),
                    {"name": label, "kind": kind, "provider_id": provider_id, "account": account or None, "now": now},
                ).lastrowid
            cache[identity] = asset_id
        conn.execute(
            text("UPDATE external_ip_assignments SET asset_id = :asset_id WHERE id = :id"),
            {"asset_id": asset_id, "id": assignment_id},
        )


def _migrate_external_ip_pool_cleanup(conn, inspector) -> None:
    """Resolve pool.provider to a FK, then drop the vestigial cidr/provider columns.

    `external_ip_pools.cidr` was NOT NULL + UNIQUE while every pool's ranges also lived
    in `external_ip_ranges` (0065 back-filled the former into the latter), forcing a
    privileged "primary" range and blocking two groups from sharing a CIDR.
    """
    if "external_ip_pools" not in _live_tables(conn):
        return
    existing = _live_columns(conn, "external_ip_pools")
    if "provider_id" not in existing:
        conn.execute(text("ALTER TABLE external_ip_pools ADD COLUMN provider_id INTEGER REFERENCES cloud_providers (id) ON DELETE SET NULL"))
        existing.add("provider_id")
    if "provider" in existing:
        conn.execute(text("""
            UPDATE external_ip_pools
            SET provider_id = (
                SELECT p.id FROM cloud_providers p
                WHERE p.key = TRIM(LOWER(REPLACE(REPLACE(COALESCE(external_ip_pools.provider, ''), ' ', '-'), '.', '-')))
            )
            WHERE provider_id IS NULL AND TRIM(COALESCE(provider, '')) <> ''
        """))

    # Nothing legacy left to strip on a fresh database.
    if "cidr" not in existing:
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_ip_pools_provider_id ON external_ip_pools (provider_id)"))
        return

    # Any pool CIDR not yet represented in external_ip_ranges must survive the drop.
    conn.execute(text("""
        INSERT OR IGNORE INTO external_ip_ranges (pool_id, cidr, created_at)
        SELECT id, cidr, created_at FROM external_ip_pools
        WHERE TRIM(COALESCE(cidr, '')) <> ''
    """))

    # SQLite cannot DROP COLUMN on older files — rebuild the table.
    conn.execute(text("""
        CREATE TABLE external_ip_pools_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name VARCHAR(120) NOT NULL,
            provider_id INTEGER REFERENCES cloud_providers (id) ON DELETE SET NULL,
            account VARCHAR(120),
            region VARCHAR(120),
            description TEXT,
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL
        )
    """))
    conn.execute(text("""
        INSERT INTO external_ip_pools_new (id, name, provider_id, account, region, description, created_at, updated_at)
        SELECT id, name, provider_id, account,
               CASE WHEN :has_region THEN region ELSE NULL END,
               description, created_at, updated_at
        FROM external_ip_pools
    """), {"has_region": 1 if "region" in existing else 0})
    conn.execute(text("DROP TABLE external_ip_pools"))
    conn.execute(text("ALTER TABLE external_ip_pools_new RENAME TO external_ip_pools"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_ip_pools_id ON external_ip_pools (id)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_ip_pools_provider_id ON external_ip_pools (provider_id)"))


def _migrate_external_ip_device_link(conn, inspector) -> None:
    """Point external addresses straight at their inventory device.

    A cloud asset *is* a device, so `cloud_assets` was an extra hop between an address
    and the thing holding it. Addresses now carry `device_id`; the value is taken from
    the asset they were attached to. `cloud_assets` and `asset_id` are left in place for
    one release as a rollback path, but nothing writes them.
    """
    if "external_ip_assignments" not in _live_tables(conn):
        return
    columns = _live_columns(conn, "external_ip_assignments")
    if "device_id" not in columns:
        conn.execute(text("ALTER TABLE external_ip_assignments ADD COLUMN device_id INTEGER REFERENCES devices (id) ON DELETE SET NULL"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_ip_assignments_device_id ON external_ip_assignments (device_id)"))

    if "asset_id" in columns and "cloud_assets" in _live_tables(conn):
        conn.execute(text("""
            UPDATE external_ip_assignments
            SET device_id = (
                SELECT c.device_id FROM cloud_assets c WHERE c.id = external_ip_assignments.asset_id
            )
            WHERE device_id IS NULL AND asset_id IS NOT NULL
        """))


def _migrate_external_ip_cloud_services(conn, inspector) -> None:
    """Add the provider → cloud service organisational tier to allocations.

    Old address records carried a free-text service, and the short-lived cloud asset
    tier carried a normalized kind. Reuse either only when every linked address in an
    allocation agrees; mixed allocations remain uncategorised instead of being assigned
    a misleading service.
    """
    if "external_ip_pools" not in _live_tables(conn):
        return
    columns = _live_columns(conn, "external_ip_pools")
    if "service" not in columns:
        conn.execute(text("ALTER TABLE external_ip_pools ADD COLUMN service VARCHAR(120)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_external_ip_pools_service ON external_ip_pools (service)"))

    assignment_columns = _live_columns(conn, "external_ip_assignments") if "external_ip_assignments" in _live_tables(conn) else set()
    for (pool_id,) in conn.execute(text("SELECT id FROM external_ip_pools WHERE TRIM(COALESCE(service, '')) = ''")).fetchall():
        candidates: list[str] = []
        if "service" in assignment_columns:
            candidates = [
                row[0].strip() for row in conn.execute(text("""
                    SELECT DISTINCT service FROM external_ip_assignments
                    WHERE pool_id = :pool_id AND TRIM(COALESCE(service, '')) <> ''
                """), {"pool_id": pool_id}).fetchall()
                if row[0] and row[0].strip()
            ]
        if len(candidates) == 1:
            conn.execute(text("UPDATE external_ip_pools SET service = :service WHERE id = :id"), {"service": candidates[0], "id": pool_id})
            continue

        if "asset_id" not in assignment_columns or "cloud_assets" not in _live_tables(conn):
            continue
        kinds = [
            row[0] for row in conn.execute(text("""
                SELECT DISTINCT c.kind
                FROM external_ip_assignments a
                JOIN cloud_assets c ON c.id = a.asset_id
                WHERE a.pool_id = :pool_id AND TRIM(COALESCE(c.kind, '')) <> ''
            """), {"pool_id": pool_id}).fetchall()
            if row[0]
        ]
        if len(kinds) != 1:
            continue
        provider_key = conn.execute(text("""
            SELECT p.key FROM external_ip_pools e
            LEFT JOIN cloud_providers p ON p.id = e.provider_id
            WHERE e.id = :pool_id
        """), {"pool_id": pool_id}).scalar()
        kind = kinds[0]
        labels = {
            "ec2": "Amazon EC2" if provider_key == "aws" else "EC2",
            "vm": "Virtual Machines",
            "load_balancer": "Load Balancing",
            "nat_gateway": "NAT Gateway",
            "k8s_ingress": "Kubernetes",
            "database": "Database",
            "storage": "Storage",
            "cdn": "CDN",
            "other": "Other services",
        }
        label = labels.get(kind, kind.replace("_", " ").title())
        conn.execute(text("UPDATE external_ip_pools SET service = :service WHERE id = :id"), {"service": label, "id": pool_id})


def _migrate_external_ip_allocation_icons(conn, inspector) -> None:
    """Give each External IP allocation its own selectable design-system icon."""
    if "external_ip_pools" not in _live_tables(conn):
        return
    if "icon" not in _live_columns(conn, "external_ip_pools"):
        conn.execute(text("ALTER TABLE external_ip_pools ADD COLUMN icon VARCHAR(80) NOT NULL DEFAULT 'cloud'"))


def _migrate_core_cloud_providers(conn, inspector) -> None:
    """Keep only AWS, Azure, and Google Cloud in the stock provider catalogue.

    An untouched, unused Cloudflare row came from the old four-provider seed and can be
    removed safely. If it has been customised or is already referenced, retain it as a
    normal provider so upgrading cannot detach allocations or cloud assets.
    """
    tables = _live_tables(conn)
    if "cloud_providers" not in tables:
        return
    row = conn.execute(text("""
        SELECT id, name, aliases, icon, icon_data, builtin
        FROM cloud_providers WHERE key = 'cloudflare'
    """)).fetchone()
    if row is None or not row[5]:
        return

    provider_id = row[0]
    referenced = False
    if "external_ip_pools" in tables and "provider_id" in _live_columns(conn, "external_ip_pools"):
        referenced = bool(conn.execute(
            text("SELECT 1 FROM external_ip_pools WHERE provider_id = :provider_id LIMIT 1"),
            {"provider_id": provider_id},
        ).fetchone())
    if not referenced and "cloud_assets" in tables and "provider_id" in _live_columns(conn, "cloud_assets"):
        referenced = bool(conn.execute(
            text("SELECT 1 FROM cloud_assets WHERE provider_id = :provider_id LIMIT 1"),
            {"provider_id": provider_id},
        ).fetchone())

    untouched = row[1] == "Cloudflare" and row[2] in (None, "", "[]") and row[3] == "cloudflare" and not row[4]
    if untouched and not referenced:
        conn.execute(text("DELETE FROM cloud_providers WHERE id = :provider_id"), {"provider_id": provider_id})
        return
    conn.execute(
        text("UPDATE cloud_providers SET builtin = 0, updated_at = :now WHERE id = :provider_id"),
        {"provider_id": provider_id, "now": datetime.now(timezone.utc)},
    )


def _migrate_external_locations(conn, inspector) -> None:
    """Add explicit account/location identity without reinterpreting legacy names."""
    from app.models.external_ip import ExternalProviderAccount, ExternalLocation
    ExternalProviderAccount.__table__.create(conn, checkfirst=True)
    ExternalLocation.__table__.create(conn, checkfirst=True)
    if "external_ip_pools" in _live_tables(conn) and "location_id" not in _live_columns(conn, "external_ip_pools"):
        conn.execute(text("ALTER TABLE external_ip_pools ADD COLUMN location_id INTEGER REFERENCES external_locations(id)"))
    if "external_ip_assignments" in _live_tables(conn) and "url" not in _live_columns(conn, "external_ip_assignments"):
        conn.execute(text("ALTER TABLE external_ip_assignments ADD COLUMN url VARCHAR(2048)"))
    # Provider/account references are unambiguous; names/service/region are not locations.
    if "external_ip_pools" in _live_tables(conn):
        for provider_id, account in conn.execute(text("SELECT DISTINCT provider_id, COALESCE(account, '') FROM external_ip_pools")):
            exists = conn.execute(text("SELECT id FROM external_provider_accounts WHERE provider_id IS :provider_id AND name = :name"), {"provider_id": provider_id, "name": account}).first()
            if not exists:
                conn.execute(text("INSERT INTO external_provider_accounts (provider_id, name) VALUES (:provider_id, :name)"), {"provider_id": provider_id, "name": account})


def _fix_external_locations_account_id_nullable(conn) -> None:
    """A location must be creatable without a provider account (spec requirement).

    0077 created `external_locations.account_id` as NOT NULL; SQLite cannot drop a
    NOT NULL constraint in place, so rebuild the table when it is still set. Read
    the live schema via PRAGMA rather than the inspector passed into migrations —
    that inspector is built once before any migration in this run executes, so it
    cannot see DDL 0077 just applied in this same transaction.

    0077 has never shipped to `test/` or `prod/` (both are at 0076), so a real
    upgrade runs an already-nullable 0077 followed by this fix-up, which finds
    nothing to do and is a no-op. This exists only for databases that already ran
    the old dev build with the NOT NULL column.
    """
    if "external_locations" not in _live_tables(conn):
        return
    columns = conn.execute(text("PRAGMA table_info(external_locations)")).fetchall()
    account_id_column = next((row for row in columns if row[1] == "account_id"), None)
    if account_id_column is None or not account_id_column[3]:
        # Column missing (unexpected) or already nullable — nothing to fix.
        return
    conn.execute(text("""
        CREATE TABLE external_locations_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_id INTEGER REFERENCES external_provider_accounts (id),
            name VARCHAR(120) NOT NULL,
            region VARCHAR(120)
        )
    """))
    conn.execute(text("""
        INSERT INTO external_locations_new (id, account_id, name, region)
        SELECT id, account_id, name, region FROM external_locations
    """))
    conn.execute(text("DROP TABLE external_locations"))
    conn.execute(text("ALTER TABLE external_locations_new RENAME TO external_locations"))


def _migrate_external_ip_addresses(conn, inspector) -> None:
    """Flatten pools/ranges/assignments into one address register (GitHub #42).

    Real records migrate unconditionally. The unassigned remainder of a block is
    derived data and only expands within the cap, so a stray /16 cannot produce
    65k rows. Old tables are deliberately left intact as patch 1's rollback path.
    """
    import ipaddress
    import json

    from app.models.external_ip import ExternalIpAddress

    _fix_external_locations_account_id_nullable(conn)

    ExternalIpAddress.__table__.create(conn, checkfirst=True)

    tables = _live_tables(conn)
    if "external_ip_assignments" not in tables:
        return

    existing = {
        row[0] for row in conn.execute(text("SELECT ip_address FROM external_ip_addresses"))
    }

    # Reconciliation, part 1: what the source holds and what the destination holds
    # before a single row is written. A mismatch at the end raises, and because every
    # migration shares one transaction the whole upgrade rolls back.
    source_assignments = conn.execute(
        text("SELECT COUNT(*) FROM external_ip_assignments")
    ).scalar() or 0
    destination_before = conn.execute(
        text("SELECT COUNT(*) FROM external_ip_addresses")
    ).scalar() or 0

    def _canonical(value):
        """Match what the live API stores. `parse_address_input` round-trips every
        address through `ipaddress`, so migrating `2001:0DB8::0001` verbatim would sit
        alongside a later `2001:db8::1` as two rows for one address. Text that will not
        parse is migrated unchanged rather than dropped."""
        if value is None:
            return None
        try:
            return str(ipaddress.ip_address(str(value).strip()))
        except ValueError:
            return value

    location_names: dict[int, str] = {}
    if "external_locations" in tables:
        location_names = {
            row[0]: row[1]
            for row in conn.execute(text("SELECT id, name FROM external_locations"))
        }

    pools: dict[int, tuple[int | None, str]] = {}
    if "external_ip_pools" in tables:
        pool_columns = _live_columns(conn, "external_ip_pools")
        service = "service" if "service" in pool_columns else "NULL"
        location = "location_id" if "location_id" in pool_columns else "NULL"
        for pool_id, name, pool_service, location_id in conn.execute(text(
            f"SELECT id, name, {service}, {location} FROM external_ip_pools"
        )):
            provenance = " · ".join(part for part in (name, pool_service) if part)
            pools[pool_id] = (location_id, provenance)

    duplicates = 0

    def _insert(ip_address: str, location_id, status, label, url, owner, tags, notes) -> bool:
        nonlocal duplicates
        if ip_address in existing:
            duplicates += 1
            return False
        existing.add(ip_address)
        conn.execute(
            text(
                "INSERT INTO external_ip_addresses "
                "(ip_address, location_id, device_id, status, label, url, owner, tags, notes, "
                " created_at, updated_at) "
                "VALUES (:ip, :location_id, :device_id, :status, :label, :url, :owner, :tags, "
                ":notes, :now, :now)"
            ),
            {
                "ip": ip_address, "location_id": location_id, "device_id": None,
                "status": status, "label": label, "url": url, "owner": owner,
                "tags": tags, "notes": notes,
                # SQLite returns naive datetimes: the ORM stores plain
                # "YYYY-MM-DD HH:MM:SS.ffffff" strings for DateTime columns, so a raw
                # aware `datetime` bound here (via the deprecated sqlite3 adapter)
                # would come back tz-aware and break comparisons against ORM-written
                # rows. Format to match what the ORM actually persists.
                "now": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f"),
            },
        )
        return True

    migrated = 0
    assignment_columns = _live_columns(conn, "external_ip_assignments")
    url_column = "url" if "url" in assignment_columns else "NULL"
    device_column = "device_id" if "device_id" in assignment_columns else "NULL"

    tracked_by_pool: dict[int, set[str]] = {}
    for (
        pool_id, ip_address, label, status, owner, tags, notes, url, device_id
    ) in conn.execute(text(
        f"SELECT pool_id, ip_address, label, status, owner, tags, notes, {url_column}, "
        f"{device_column} FROM external_ip_assignments"
    )):
        location_id, provenance = pools.get(pool_id, (None, ""))
        ip_address = _canonical(ip_address)
        tracked_by_pool.setdefault(pool_id, set()).add(ip_address)
        combined = "\n".join(
            part for part in (notes, f"From allocation: {provenance}" if provenance else "") if part
        ) or None
        if _insert(ip_address, location_id, status or "in_use", label or None, url,
                   owner, tags, combined):
            migrated += 1
            if device_id is not None:
                conn.execute(
                    text("UPDATE external_ip_addresses SET device_id = :device_id "
                         "WHERE ip_address = :ip"),
                    {"device_id": device_id, "ip": ip_address},
                )

    declined: list[dict] = []
    skipped: list[dict] = []
    expected_from_ranges = 0
    if "external_ip_ranges" in tables:
        for pool_id, cidr in conn.execute(text("SELECT pool_id, cidr FROM external_ip_ranges")):
            location_id, provenance = pools.get(pool_id, (None, ""))
            location_name = location_names.get(location_id) or "Unassigned"
            try:
                network = ipaddress.ip_network(cidr, strict=False)
            except ValueError:
                # Never let a real database's odd data vanish wordlessly: record it in
                # the migration report as well as the log.
                logger.warning(
                    "External IP migration: skipping unparseable range CIDR %r "
                    "from allocation %r (location %s)",
                    cidr, provenance or "unknown", location_name,
                )
                skipped.append({
                    "cidr": "" if cidr is None else str(cidr),
                    "location": location_name,
                    "reason": "Not a valid CIDR",
                })
                continue
            hosts_count = network.num_addresses
            if network.version == 4 and network.prefixlen <= 30:
                hosts_count -= 2
            if hosts_count > 256:
                kept = 0
                for tracked_ip in tracked_by_pool.get(pool_id, set()):
                    try:
                        in_range = ipaddress.ip_address(tracked_ip) in network
                    except ValueError:
                        in_range = False
                    if in_range:
                        kept += 1
                declined.append({
                    # The UI renders "${cidr} at ${location}", so this must be a
                    # location name, not the pool's "name · service" provenance.
                    "cidr": cidr,
                    "location": location_name,
                    "kept": kept,
                })
                continue
            hosts = list(network.hosts())
            expected_from_ranges += len(hosts)
            for host in hosts:
                note = f"From allocation: {provenance}" if provenance else None
                if _insert(str(host), location_id, "available", None, None, None, None, note):
                    migrated += 1

    # Reconciliation, part 2. Every source row is either written, already present
    # (counted in `duplicates`), part of an oversize range (`declined`, never counted
    # towards the expectation) or an unparseable CIDR (`skipped`, likewise). Anything
    # else is a silent loss, and raising here rolls the whole upgrade back.
    expected = source_assignments + expected_from_ranges - duplicates
    destination_after = conn.execute(
        text("SELECT COUNT(*) FROM external_ip_addresses")
    ).scalar() or 0
    produced = destination_after - destination_before
    if produced != expected or migrated != expected:
        raise RuntimeError(
            "External IP migration reconciliation failed: expected "
            f"{expected} new address rows "
            f"({source_assignments} assignments + {expected_from_ranges} range hosts "
            f"- {duplicates} duplicates), but produced {produced} "
            f"({destination_before} rows before, {destination_after} after; "
            f"{migrated} reported migrated)"
        )

    report = json.dumps({"migrated": migrated, "declined": declined, "skipped": skipped})
    conn.execute(
        text(
            "INSERT INTO system_settings (key, value, updated_at) VALUES "
            "('external_ip_migration_report', :value, :now) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
        ),
        {"value": report, "now": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f")},
    )


def _migrate_user_totp(conn, inspector) -> None:
    if "users" not in _live_tables(conn):
        return
    existing = _live_columns(conn, "users")
    column_sql = {
        "totp_secret": "ALTER TABLE users ADD COLUMN totp_secret TEXT",
        "totp_enabled_at": "ALTER TABLE users ADD COLUMN totp_enabled_at DATETIME",
        "totp_last_step": "ALTER TABLE users ADD COLUMN totp_last_step INTEGER",
        "totp_recovery_codes": "ALTER TABLE users ADD COLUMN totp_recovery_codes TEXT",
    }
    for col, sql in column_sql.items():
        if col not in existing:
            conn.execute(text(sql))


def _migrate_chart_views(conn, inspector) -> None:
    from app.models.chart_view import ChartView

    ChartView.__table__.create(bind=conn, checkfirst=True)


def _migrate_user_token_version(conn, inspector) -> None:
    """Session version for revoking every token at once; existing tokens without
    the claim count as version 0, so current sessions stay signed in."""
    if "users" not in _live_tables(conn):
        return
    if "token_version" not in _live_columns(conn, "users"):
        conn.execute(text("ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0"))


def _migrate_auth_sessions(conn, inspector) -> None:
    """Per-device sessions. Refresh tokens issued before this have no session and
    join a new one on their next refresh."""
    from app.models.auth_session import AuthSession

    AuthSession.__table__.create(bind=conn, checkfirst=True)
    if "refresh_token_state" not in _live_tables(conn):
        return
    if "session_id" not in _live_columns(conn, "refresh_token_state"):
        conn.execute(text("ALTER TABLE refresh_token_state ADD COLUMN session_id VARCHAR(64)"))
    conn.execute(
        text("CREATE INDEX IF NOT EXISTS ix_refresh_token_state_session_id ON refresh_token_state (session_id)")
    )


def _migrate_oidc_link_by_email_preserve(conn, inspector) -> None:
    """SSO link-by-email now defaults to off. Existing installs that use SSO and
    never chose a value keep the old behaviour, written down explicitly.

    "Chose a value" and "use SSO" are read from the loaded settings, so the
    environment, .env and /etc/netmap/netmap.env all count."""
    tables = _live_tables(conn)
    if "users" not in tables or "system_settings" not in tables:
        return
    if conn.execute(text("SELECT 1 FROM users LIMIT 1")).fetchone() is None:
        return
    if conn.execute(text("SELECT 1 FROM system_settings WHERE key = 'oidc.link_by_email'")).fetchone():
        return
    if "oidc_link_by_email" in settings.model_fields_set:
        return
    row = conn.execute(text("SELECT value FROM system_settings WHERE key = 'oidc.enabled'")).fetchone()
    db_value = (row[0] or "").strip() if row else ""
    enabled = _truthy(db_value) if db_value else bool(settings.oidc_enabled)
    if not enabled:
        return
    conn.execute(
        text("INSERT INTO system_settings (key, value, updated_at) VALUES ('oidc.link_by_email', 'true', :now)"),
        {"now": datetime.now(timezone.utc).isoformat()},
    )


# Audit actions that give an account a usable NetMap password.
_PASSWORD_SET_ACTIONS = (
    "auth.user_created",
    "auth.password_changed",
    "auth.password_reset_self_service",
    "auth.admin_password_reset",
)


def _migrate_notification_delivery_message(conn, inspector) -> None:
    """notification_deliveries.message, event_type and source_label. Older rows stay empty."""
    if "notification_deliveries" not in _live_tables(conn):
        return
    columns = _live_columns(conn, "notification_deliveries")
    if "message" not in columns:
        conn.execute(text("ALTER TABLE notification_deliveries ADD COLUMN message TEXT NOT NULL DEFAULT ''"))
    if "event_type" not in columns:
        conn.execute(text("ALTER TABLE notification_deliveries ADD COLUMN event_type VARCHAR(40) NOT NULL DEFAULT ''"))
    if "source_label" not in columns:
        conn.execute(text("ALTER TABLE notification_deliveries ADD COLUMN source_label VARCHAR(255) NOT NULL DEFAULT ''"))


SNMP_V3_PROFILE_COLUMNS = {
    "username": "VARCHAR(255)",
    "security_level": "VARCHAR(16)",
    "auth_protocol": "VARCHAR(16)",
    "auth_key_encrypted": "TEXT",
    "priv_protocol": "VARCHAR(16)",
    "priv_key_encrypted": "TEXT",
    "context_name": "VARCHAR(255)",
}


def _migrate_device_monitor_target(conn, inspector) -> None:
    """devices can be monitored by hostname. Existing devices stay on their IP address."""
    if "devices" not in _live_tables(conn):
        return
    columns = _live_columns(conn, "devices")
    for name, column_type in {
        "monitor_target": "VARCHAR(20) NOT NULL DEFAULT 'ip'",
        "monitor_hostname": "VARCHAR(255)",
        "monitor_resolved_ip": "VARCHAR(64)",
        "monitor_resolved_at": "DATETIME",
        "monitor_resolution_error": "VARCHAR(255)",
    }.items():
        if name not in columns:
            conn.execute(text(f"ALTER TABLE devices ADD COLUMN {name} {column_type}"))


def _migrate_device_remote_access(conn, inspector) -> None:
    """devices.remote_access: SSH and RDP connect settings. Existing devices start with none."""
    if "devices" in _live_tables(conn) and "remote_access" not in _live_columns(conn, "devices"):
        conn.execute(text("ALTER TABLE devices ADD COLUMN remote_access JSON"))


def _migrate_snmp_v3_profiles(conn, inspector) -> None:
    """snmp_profiles SNMPv3 (USM) columns, all nullable. Existing profiles keep
    their version and community and stay v2c."""
    if "snmp_profiles" not in _live_tables(conn):
        return
    columns = _live_columns(conn, "snmp_profiles")
    for name, column_type in SNMP_V3_PROFILE_COLUMNS.items():
        if name not in columns:
            conn.execute(text(f"ALTER TABLE snmp_profiles ADD COLUMN {name} {column_type}"))


def _migrate_topology_group_kind(conn, inspector) -> None:
    """topology_groups.kind ('network' default, or 'cloud') and optional provider.
    Existing rows backfill to network via the column default."""
    if "topology_groups" not in _live_tables(conn):
        return
    columns = _live_columns(conn, "topology_groups")
    if "kind" not in columns:
        conn.execute(text("ALTER TABLE topology_groups ADD COLUMN kind VARCHAR(16) NOT NULL DEFAULT 'network'"))
    if "provider" not in columns:
        conn.execute(text("ALTER TABLE topology_groups ADD COLUMN provider VARCHAR(64)"))


def _migrate_new_device_alerts(conn, inspector) -> None:
    """users.new_device_alerts (on unless the user opts out). The
    user_known_devices table itself comes from create_all."""
    if "users" not in _live_tables(conn):
        return
    if "new_device_alerts" not in _live_columns(conn, "users"):
        conn.execute(text("ALTER TABLE users ADD COLUMN new_device_alerts BOOLEAN NOT NULL DEFAULT 1"))


def _migrate_status_page_group_icon(conn, inspector) -> None:
    """status_page_groups.icon: optional icon name; empty keeps the default group icon."""
    if "status_page_groups" not in _live_tables(conn):
        return
    if "icon" not in _live_columns(conn, "status_page_groups"):
        conn.execute(text("ALTER TABLE status_page_groups ADD COLUMN icon VARCHAR(64)"))


def _migrate_discovery_scan_progress(conn, inspector) -> None:
    """discovery_scans.started_at and progress_done for queued manual scans."""
    if "discovery_scans" not in _live_tables(conn):
        return
    columns = _live_columns(conn, "discovery_scans")
    if "started_at" not in columns:
        conn.execute(text("ALTER TABLE discovery_scans ADD COLUMN started_at DATETIME"))
    if "progress_done" not in columns:
        conn.execute(text("ALTER TABLE discovery_scans ADD COLUMN progress_done INTEGER"))


def _migrate_user_has_local_password(conn, inspector) -> None:
    """users.has_local_password, true for every existing account except those
    created by single sign-on (audit "auth.oidc_user_provisioned") that have had
    no password set since. Their stored hash was random, so they never had a
    usable password. Usernames never change, so the audit target identifies them."""
    tables = _live_tables(conn)
    if "users" not in tables or "has_local_password" in _live_columns(conn, "users"):
        return
    conn.execute(text("ALTER TABLE users ADD COLUMN has_local_password BOOLEAN NOT NULL DEFAULT 1"))
    if "audit_log" not in tables:
        return
    placeholders = ", ".join(f":a{i}" for i in range(len(_PASSWORD_SET_ACTIONS)))
    conn.execute(
        text(
            f"""
            UPDATE users SET has_local_password = 0
            WHERE EXISTS (
                SELECT 1 FROM audit_log p
                WHERE p.action = 'auth.oidc_user_provisioned'
                  AND p.target = 'user:' || users.username
                  AND NOT EXISTS (
                      SELECT 1 FROM audit_log s
                      WHERE s.target = p.target
                        AND s.action IN ({placeholders})
                        AND s.created_at >= p.created_at
                  )
            )
            """
        ),
        {f"a{i}": action for i, action in enumerate(_PASSWORD_SET_ACTIONS)},
    )


def _truthy(value: str) -> bool:
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _migrate_oidc_login_state_purpose(conn, inspector) -> None:
    """In-flight SSO transactions can belong to a signed-in user's re-authentication."""
    if "oidc_login_states" not in _live_tables(conn):
        return
    columns = _live_columns(conn, "oidc_login_states")
    for name, ddl in (("user_id", "INTEGER"), ("purpose", "VARCHAR(32)"), ("pending_value", "VARCHAR(254)")):
        if name not in columns:
            conn.execute(text(f"ALTER TABLE oidc_login_states ADD COLUMN {name} {ddl}"))
