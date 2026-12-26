"""The app's own engines and start-up steps against an empty PostgreSQL database."""

import os
import subprocess
import sys

import pytest

SCRIPT = """
from datetime import datetime, timedelta, timezone
import sqlalchemy as sa
from app.db import firewall_session, session
from app.db.retention import delete_rows_before
session.init_db(); firewall_session.init_firewall_db()
session.init_db(); firewall_session.init_firewall_db()
names = sa.inspect(session.engine)
assert "devices" in names.get_table_names() and "firewall_events" not in names.get_table_names()
assert names.get_table_names(schema="firewall") == ["firewall_events"]
from app.models.device import Device
from app.models.monitor_history import DeviceMonitorHistory
from app.models.firewall_event import FirewallEvent
from app.api.v1.syslog import list_firewall_events
from app.services.syslog import storage
event_id = storage.store_syslog_line("<134>1 2026-12-26T10:00:00Z fw - - - action=drop src=10.0.0.5 dst=1.1.1.1 proto=tcp")
assert event_id
now = datetime.now(timezone.utc)
with firewall_session.FirewallSessionLocal() as db:
    assert list_firewall_events(None, db, q="10.0.0.5").total == 1
    assert list_firewall_events(None, db, q="10.0.0.6").total == 0
    db.add(FirewallEvent(raw_log="old", received_at=now - timedelta(days=99))); db.commit()
assert storage.cleanup_expired_events() == 1
with session.SessionLocal() as db:
    db.add(Device(id=1, hostname="a", ip_address="192.0.2.1")); db.flush()
    db.add_all([DeviceMonitorHistory(device_id=1, status="online", port_results="[]", checked_at=now - timedelta(days=d)) for d in (0, 40, 50)])
    db.commit()
assert delete_rows_before("device_monitor_history", "checked_at", now - timedelta(days=30)) == 2
print("ok")
"""


@pytest.mark.skipif("NETMAP_TEST_POSTGRES_URL" not in os.environ, reason="needs PostgreSQL")
def test_app_starts_and_stores_data_on_postgres(tmp_path):
    from conftest import POSTGRES_URL, _real_create_engine
    from sqlalchemy.engine import make_url

    admin = _real_create_engine(POSTGRES_URL, isolation_level="AUTOCOMMIT")
    name = f"netmap_startup_{os.getpid()}"
    with admin.connect() as conn:
        conn.exec_driver_sql(f"CREATE DATABASE {name}")
    try:
        url = make_url(POSTGRES_URL).set(database=name).render_as_string(hide_password=False)
        env = {**os.environ, "DATABASE_URL": url, "DATA_DIR": str(tmp_path)}
        result = subprocess.run([sys.executable, "-c", SCRIPT], env=env, capture_output=True, text=True, timeout=60)
        assert result.stdout.strip().endswith("ok"), result.stderr[-3000:]
    finally:
        with admin.connect() as conn:
            conn.exec_driver_sql(f"DROP DATABASE {name} WITH (FORCE)")
        admin.dispose()
