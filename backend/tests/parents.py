"""Rows that test data refers to. SQLite never checks foreign keys here; PostgreSQL does."""

from sqlalchemy import text

from app.models.device import Device
from app.models.user import User


def add_parents(db, users=(1, 2), devices=(1, 2, 3)) -> None:
    if db.get_bind().dialect.name != "postgresql":
        return
    db.add_all([User(id=i, username=f"parent-{i}", password_hash="x", role="Viewer") for i in users])
    db.add_all([Device(id=i, hostname=f"parent-{i}", ip_address=f"192.0.2.{i}") for i in devices])
    db.flush()
    for table in ("users", "devices"):
        db.execute(text(f"SELECT setval(pg_get_serial_sequence('{table}', 'id'), 100)"))
    db.commit()
