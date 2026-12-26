"""The syslog search must find the same events on SQLite (FTS5) and PostgreSQL (tsvector)."""

import os

import pytest
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Session

from app.api.v1.syslog import apply_event_filters
from app.db.firewall_session import FirewallBase, setup_firewall_fts
from app.models.firewall_event import FirewallEvent
from app.services.syslog.parser import ParsedFirewallEvent
from app.services.syslog.storage import event_from_parsed

LOGS = [
    "pf block tcp from 10.0.0.5 to 10.0.0.10",
    "banIP/inp-wan/drp/firehol1v4: SRC=66.132.172.154 DPT=55720",
    "filterlog[123]: 5,,,1000000103,igb0,match,block,in,4,0x0,,64,0,0,DF,6,tcp,60,10.1.2.3,1.1.1.1,-5,+7,1e5,3.14",
    "CEF:0|MikroTik|RB5009|7.16|12|firewall,info|Low|src_zone=LAN_guest act=drop url=https://a.example.com/x?y=1",
    "user@example.com /var/log/messages 007 v1.2.3-rc4 AA:BB:cc:00:11:22 fe80::1",
]
QUERIES = [
    "block", "BLOCK tcp", "fire", "10.0.0.5", "10.1", "66.132", "55720", "igb", "1000000103", "-5", "1e5", "3.14",
    "example", "a.example.com", "example.com", "https", "src_zone", "zone", "LAN_gu", "guest", "firewall info",
    "messages", "007", "7", "rc4", "bb:cc", "fe80", "0x0", "nothinghere", "RB50", "x?y", "log",
]
NO_FILTERS = dict.fromkeys(
    ("src_ip", "dst_ip", "src_port", "dst_port", "action", "protocol", "interface", "start_time", "end_time")
)


def _search(db, q, dialect):
    query = apply_event_filters(select_ids(), q=q, dialect_name=dialect, **NO_FILTERS)
    return set(db.scalars(query))


def select_ids():
    return sa.select(FirewallEvent.id)


def _seed(engine):
    with Session(engine) as db:
        db.add_all([FirewallEvent(id=i, raw_log=log) for i, log in enumerate(LOGS, 1)])
        db.commit()


def test_postgres_search_uses_the_indexed_expression():
    index = next(i for i in FirewallEvent.__table__.indexes if i.name == "ix_firewall_events_raw_log_search")
    dialect = postgresql.dialect()
    ddl = str(sa.schema.CreateIndex(index).compile(dialect=dialect))
    assert "USING gin" in ddl
    expression = ddl.split("USING gin (", 1)[1].rsplit(")", 1)[0]
    query = apply_event_filters(select_ids(), q="block tcp", dialect_name="postgresql", **NO_FILTERS)
    sql = str(query.compile(dialect=dialect, compile_kwargs={"literal_binds": True}))
    assert "fts" not in sql and "rowid" not in sql
    assert expression.replace("raw_log", "firewall_events_1.raw_log") in sql or expression in sql


@pytest.mark.skipif("NETMAP_TEST_POSTGRES_URL" not in os.environ, reason="needs PostgreSQL")
def test_both_databases_find_the_same_events():
    from conftest import _real_create_engine, new_postgres_engine

    sqlite = _real_create_engine("sqlite://", poolclass=sa.pool.StaticPool)
    postgres = new_postgres_engine()
    for engine in (sqlite, postgres):
        FirewallBase.metadata.create_all(engine)
    with sqlite.begin() as conn:
        setup_firewall_fts(conn)
    for engine in (sqlite, postgres):
        _seed(engine)
    with Session(sqlite) as old, Session(postgres) as new:
        found = {q: (_search(old, q, "sqlite"), _search(new, q, "postgresql")) for q in QUERIES}
    assert {q: pair for q, pair in found.items() if pair[0] != pair[1]} == {}
    assert sum(1 for pair in found.values() if pair[0]) > 25


def test_events_fit_their_columns():
    fields = dict.fromkeys(ParsedFirewallEvent.__dataclass_fields__)
    fields.update(raw_log="ab", source_host="h" * 300, interface="i" * 200, reason="r" * 400)
    parsed = ParsedFirewallEvent(**fields)
    event = event_from_parsed(parsed)
    assert (len(event.source_host), len(event.interface), len(event.reason)) == (255, 80, 255)
    assert event.raw_log == "ab"
