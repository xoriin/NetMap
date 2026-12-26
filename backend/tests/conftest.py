"""Opt-in PostgreSQL run: set NETMAP_TEST_POSTGRES_URL to a throwaway database.

Each in-memory SQLite engine a test creates becomes an engine on its own empty
PostgreSQL schema. Without the variable nothing here does anything.
"""

import os
import uuid

import pytest
import sqlalchemy
from sqlalchemy.engine import make_url

POSTGRES_URL = os.environ.get("NETMAP_TEST_POSTGRES_URL")
_real_create_engine = sqlalchemy.create_engine
_opened: list = []


def pytest_configure(config):
    config.addinivalue_line("markers", "sqlite_only: covers SQLite itself; skipped on PostgreSQL")


def pytest_collection_modifyitems(items):
    if POSTGRES_URL:
        for item in items:
            if item.get_closest_marker("sqlite_only"):
                item.add_marker(pytest.mark.skip(reason="SQLite only"))


def new_postgres_engine(**kwargs):
    schema = f"t_{uuid.uuid4().hex}"
    admin = _real_create_engine(POSTGRES_URL, poolclass=sqlalchemy.pool.NullPool)
    with admin.begin() as conn:
        conn.exec_driver_sql(f"CREATE SCHEMA {schema}")
    engine = _real_create_engine(
        POSTGRES_URL, connect_args={"options": f"-csearch_path={schema} -clock_timeout=5000"}, **kwargs
    )
    _opened.append((admin, schema, engine))
    return engine


def _create_engine(url, **kwargs):
    if make_url(url).get_backend_name() != "sqlite" or make_url(url).database not in (None, "", ":memory:"):
        return _real_create_engine(url, **kwargs)
    kwargs.pop("connect_args", None)
    kwargs.pop("poolclass", None)
    return new_postgres_engine(**kwargs)


if POSTGRES_URL:
    import app.db.firewall_session  # noqa: F401  (the app's own engines stay as configured)
    from app.db.session import import_all_models

    import_all_models()

    sqlalchemy.create_engine = _create_engine
    _create_all = sqlalchemy.MetaData.create_all

    def _create_every_table(self, bind, tables=None, checkfirst=True):
        # Tests often create only the tables they use. PostgreSQL also needs the ones those refer to.
        _create_all(self, bind, None if bind.dialect.name == "postgresql" else tables, checkfirst)

    sqlalchemy.MetaData.create_all = _create_every_table

    @pytest.fixture(autouse=True)
    def _drop_postgres_schemas():
        yield
        while _opened:
            admin, schema, engine = _opened.pop()
            engine.dispose()
            with admin.begin() as conn:
                conn.exec_driver_sql(
                    "SELECT pg_terminate_backend(l.pid) FROM pg_locks l JOIN pg_class c ON c.oid = l.relation "
                    f"JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '{schema}' AND l.pid <> pg_backend_pid()"
                )
                conn.exec_driver_sql(f"DROP SCHEMA {schema} CASCADE")
