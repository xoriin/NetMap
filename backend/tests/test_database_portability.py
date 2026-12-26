import pytest
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.schema import CreateIndex, CreateTable

from app.db.firewall_session import FirewallBase
from app.db.session import Base, import_all_models
from app.models import firewall_event  # noqa: F401

import_all_models()


def _ddl(dialect):
    for base in (Base, FirewallBase):
        for table in base.metadata.sorted_tables:
            yield str(CreateTable(table).compile(dialect=dialect))
            for index in table.indexes:
                if index._ddl_if is None or index._ddl_if.dialect == dialect.name:
                    yield str(CreateIndex(index).compile(dialect=dialect))


def test_postgres_schema_has_no_sqlite_syntax():
    ddl = "\n".join(_ddl(postgresql.dialect()))
    for word in ("GLOB", "AUTOINCREMENT", "DATETIME", "active = 1"):
        assert word not in ddl
    assert "slug ~ '^[a-z0-9-]+$'" in ddl
    assert "accent ~ '^#[0-9a-f]{6}$'" in ddl
    assert "WHERE active" in ddl


def test_sqlite_schema_keeps_its_own_checks():
    ddl = "\n".join(_ddl(sqlite.dialect()))
    assert "slug NOT GLOB '*[^a-z0-9-]*'" in ddl
    assert "accent GLOB '#" in ddl
    assert "WHERE active = 1" in ddl
    assert " ~ " not in ddl
    assert "tsvector" not in ddl


@pytest.mark.parametrize("name", ["sqlite", "postgresql"])
def test_upsert_uses_the_database_in_use(name):
    from app.db.dialects import upsert
    from app.models.chart_view import ChartView

    dialect = {"sqlite": sqlite, "postgresql": postgresql}[name].dialect()
    statement = upsert(name, ChartView).values(user_id=1, chart_id="a", options="{}")
    statement = statement.on_conflict_do_update(
        index_elements=["user_id", "chart_id"], set_={"options": statement.excluded.options}
    )
    assert "ON CONFLICT (user_id, chart_id) DO UPDATE" in str(statement.compile(dialect=dialect))
