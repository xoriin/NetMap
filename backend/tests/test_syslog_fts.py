import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.exc import DatabaseError
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.v1.syslog import apply_event_filters
from app.db.firewall_session import (
    FirewallBase,
    _is_malformed_fts_error,
    _sync_firewall_fts,
    setup_firewall_fts,
)
from app.models.firewall_event import FirewallEvent


@pytest.mark.sqlite_only
def test_firewall_event_search_uses_fts_for_raw_log_matches():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    FirewallBase.metadata.create_all(bind=engine, tables=[FirewallEvent.__table__])
    with engine.begin() as conn:
        setup_firewall_fts(conn)

    with Session(engine) as db:
        db.add_all(
            [
                FirewallEvent(raw_log="pf block tcp from 10.0.0.5 to 10.0.0.10", action="block"),
                FirewallEvent(raw_log="pf pass udp from 10.0.0.6 to 10.0.0.11", action="pass"),
            ]
        )
        db.commit()

        query = apply_event_filters(
            select(FirewallEvent),
            q="block tcp",
            src_ip=None,
            dst_ip=None,
            src_port=None,
            dst_port=None,
            action=None,
            protocol=None,
            interface=None,
            start_time=None,
            end_time=None,
        )
        events = db.scalars(query).all()

        count_query = apply_event_filters(
            select(func.count()).select_from(FirewallEvent),
            q="block tcp",
            src_ip=None,
            dst_ip=None,
            src_port=None,
            dst_port=None,
            action=None,
            protocol=None,
            interface=None,
            start_time=None,
            end_time=None,
        )

        assert [event.raw_log for event in events] == ["pf block tcp from 10.0.0.5 to 10.0.0.10"]
        assert db.scalar(count_query) == 1


@pytest.mark.sqlite_only
def test_firewall_event_search_matches_raw_log_prefix_terms():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    FirewallBase.metadata.create_all(bind=engine, tables=[FirewallEvent.__table__])
    with engine.begin() as conn:
        setup_firewall_fts(conn)

    with Session(engine) as db:
        db.add_all(
            [
                FirewallEvent(
                    raw_log="banIP/inp-wan/drp/firehol1v4: SRC=66.132.172.154 DPT=55720",
                    action="drop",
                    rule_id="firehol1v4",
                    reason="banIP inp-wan",
                ),
                FirewallEvent(
                    raw_log="banIP/inp-lan/drp/testing3221: SRC=192.0.2.44 DPT=443",
                    action="drop",
                    rule_id="testing3221",
                    reason="banIP inp-lan",
                ),
            ]
        )
        db.commit()

        partial_feed_query = apply_event_filters(
            select(FirewallEvent),
            q="fire",
            src_ip=None,
            dst_ip=None,
            src_port=None,
            dst_port=None,
            action=None,
            protocol=None,
            interface=None,
            start_time=None,
            end_time=None,
        )
        multi_term_query = apply_event_filters(
            select(FirewallEvent),
            q="inp wan",
            src_ip=None,
            dst_ip=None,
            src_port=None,
            dst_port=None,
            action=None,
            protocol=None,
            interface=None,
            start_time=None,
            end_time=None,
        )
        custom_feed_query = apply_event_filters(
            select(FirewallEvent),
            q="testing3221",
            src_ip=None,
            dst_ip=None,
            src_port=None,
            dst_port=None,
            action=None,
            protocol=None,
            interface=None,
            start_time=None,
            end_time=None,
        )

        assert [event.rule_id for event in db.scalars(partial_feed_query).all()] == ["firehol1v4"]
        assert [event.rule_id for event in db.scalars(multi_term_query).all()] == ["firehol1v4"]
        assert [event.rule_id for event in db.scalars(custom_feed_query).all()] == ["testing3221"]


@pytest.mark.sqlite_only
def test_firewall_fts_setup_recovers_from_malformed_index():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    FirewallBase.metadata.create_all(bind=engine, tables=[FirewallEvent.__table__])
    with engine.begin() as conn:
        setup_firewall_fts(conn)
        conn.execute(
            FirewallEvent.__table__.insert(),
            [{"raw_log": "pf block tcp from 10.0.0.5 to 10.0.0.10", "action": "block"}],
        )

    with engine.begin() as conn:
        conn.exec_driver_sql("DROP TABLE firewall_events_fts_data")
        setup_firewall_fts(conn)
        _sync_firewall_fts(conn, force_rebuild=True)

    with Session(engine) as db:
        query = apply_event_filters(
            select(FirewallEvent),
            q="block tcp",
            src_ip=None,
            dst_ip=None,
            src_port=None,
            dst_port=None,
            action=None,
            protocol=None,
            interface=None,
            start_time=None,
            end_time=None,
        )

        assert [event.raw_log for event in db.scalars(query).all()] == [
            "pf block tcp from 10.0.0.5 to 10.0.0.10"
        ]


@pytest.mark.parametrize(("message", "damaged"), [
    ("database disk image is malformed", True),
    ('fts5: corruption found reading blob 10 from table "firewall_events_fts"', True),  # SQLite 3.53+
    ("database is locked", False),
])
def test_damaged_search_index_is_recognised_in_old_and_new_sqlite_wording(message, damaged):
    assert _is_malformed_fts_error(DatabaseError("SELECT 1", {}, Exception(message))) is damaged


def test_firewall_fts_force_rebuild_does_not_query_damaged_index():
    class Conn:
        def __init__(self):
            self.statements: list[str] = []

        def execute(self, statement, _params=None):
            sql = str(statement)
            self.statements.append(sql)
            if "SELECT count(*) FROM firewall_events_fts" in sql:
                raise AssertionError("force rebuild must not count a damaged FTS index")
            return self

    conn = Conn()

    _sync_firewall_fts(conn, force_rebuild=True)

    assert conn.statements == ["INSERT INTO firewall_events_fts(firewall_events_fts) VALUES ('rebuild')"]


def test_firewall_fts_setup_does_not_count_existing_large_indexes():
    class Conn:
        def __init__(self):
            self.statements: list[str] = []

        def execute(self, statement, _params=None):
            sql = str(statement)
            self.statements.append(sql)
            if "SELECT count(*) FROM firewall_events_fts" in sql:
                raise AssertionError("startup setup must not count existing FTS rows")
            if "SELECT count(*) FROM firewall_events" in sql:
                raise AssertionError("startup setup must not count firewall events")
            return self

        def fetchone(self):
            return (1,)

        def fetchall(self):
            return []

    conn = Conn()

    setup_firewall_fts(conn)

    assert not any("SELECT count(*)" in statement for statement in conn.statements)
