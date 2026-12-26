"""The few places where SQLite and PostgreSQL need different SQL."""

from sqlalchemy.dialects import postgresql, sqlite


def upsert(dialect_name: str, model):
    """An INSERT that supports ``on_conflict_do_update`` / ``on_conflict_do_nothing``."""
    return (postgresql if dialect_name == "postgresql" else sqlite).insert(model)
