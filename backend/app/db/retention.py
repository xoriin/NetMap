"""Shared helpers for time-based history pruning.

Retention tables (device_monitor_history, monitor_check_history, …) grow to
millions of rows on a busy install. A single unbounded ``DELETE`` holds the
SQLite write lock for as long as it takes to remove them, which starves every
other writer — a 5 s ``busy_timeout`` is easily exceeded and unrelated requests
fail with "database is locked". Deleting in committed batches keeps each write
lock hold short so other writers can interleave.
"""

from __future__ import annotations

from datetime import datetime, timezone
import logging

from sqlalchemy import delete, select

from app.db.session import Base, SessionLocal

logger = logging.getLogger(__name__)

DEFAULT_BATCH_SIZE = 2000
# Bound the work per pruning run so a very large backlog is spread over several
# days rather than blocking writes for minutes on the first pass.
MAX_ROWS_PER_RUN = 500_000


def delete_rows_before(
    table: str,
    timestamp_column: str,
    cutoff: datetime,
    batch_size: int = DEFAULT_BATCH_SIZE,
    max_rows: int = MAX_ROWS_PER_RUN,
) -> int:
    """Delete rows older than ``cutoff`` in committed batches. Returns rows deleted."""
    model_table = Base.metadata.tables.get(table)
    if model_table is None or timestamp_column not in model_table.c:
        raise ValueError(f"Unknown table or column: {table}.{timestamp_column}")
    # SQLite stores UTC without an offset, so the cutoff has to be UTC too.
    cutoff = cutoff.astimezone(timezone.utc) if cutoff.tzinfo else cutoff.replace(tzinfo=timezone.utc)
    expired = select(model_table.c.id).where(model_table.c[timestamp_column] < cutoff).limit(batch_size)
    statement = delete(model_table).where(model_table.c.id.in_(expired))

    deleted = 0
    while deleted < max_rows:
        with SessionLocal() as db:
            removed = int(db.execute(statement).rowcount or 0)
            db.commit()
        deleted += removed
        if removed < batch_size:
            break
    if deleted:
        logger.info("Pruned %d rows from %s older than %s", deleted, table, cutoff.isoformat())
    return deleted
