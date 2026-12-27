import pytest
from datetime import datetime, timedelta, timezone
from contextlib import contextmanager

from sqlalchemy import create_engine, inspect, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.v1.admin import get_app_settings, update_settings
from app.api.v1.monitoring import _build_device_summaries, _parse_port_results, device_analysis, get_device_summary, list_device_summaries
from app.db.session import Base, _migrate_device_expected_status, _migrate_monitor_history_uptime_index
from app.models.alert_snooze import AlertSnooze
from app.models.device import Device
from app.models.monitor_history import DeviceMonitorHistory
from app.models.site import Site
from app.models.system_setting import SystemSetting
from app.models.topology_group import TopologyGroup
from app.schemas.admin import SystemSettingsUpdate
from app.services.alerting import service as alerting_service
from app.services.monitoring.health import observed_health, observed_is_healthy


def test_latest_service_results_are_sorted_case_insensitively():
    results = _parse_port_results('[{"target_id":3,"port":443,"label":"Web","check_type":"tcp","open":true},{"target_id":2,"port":53,"label":"dns","check_type":"udp","open":true},{"target_id":1,"port":22,"label":"SSH","check_type":"tcp","open":true}]')
    assert [result.label for result in results] == ["dns", "SSH", "Web"]


def _session():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(
        engine,
        tables=[
            Site.__table__,
            TopologyGroup.__table__,
            Device.__table__,
            AlertSnooze.__table__, DeviceMonitorHistory.__table__,
            SystemSetting.__table__,
        ],
    )
    return sessionmaker(bind=engine, autoflush=False, autocommit=False)()


def test_monitoring_delta_includes_monitor_and_metadata_changes():
    db = _session()
    now = datetime.now(timezone.utc)
    cursor = now - timedelta(minutes=10)
    old = now - timedelta(hours=1)

    monitored = Device(
        display_name="Monitored",
        ip_address="10.0.0.10",
        status="online",
        monitor_status="online",
        last_monitored_at=now,
        updated_at=old,
    )
    edited = Device(
        display_name="Edited",
        ip_address="10.0.0.11",
        status="online",
        monitor_status="unknown",
        last_monitored_at=old,
        updated_at=now,
    )
    unchanged = Device(
        display_name="Unchanged",
        ip_address="10.0.0.12",
        status="online",
        monitor_status="unknown",
        last_monitored_at=old,
        updated_at=old,
    )
    db.add_all([monitored, edited, unchanged])
    db.commit()

    rows = list_device_summaries(None, db, changed_since=cursor)  # type: ignore[arg-type]

    assert {row.display_name for row in rows} == {"Monitored", "Edited"}


def test_monitoring_heartbeat_is_capped_but_uptime_uses_full_24h_window():
    db = _session()
    now = datetime.now(timezone.utc)
    device = Device(
        display_name="Switch",
        ip_address="10.0.0.20",
        device_type="switch",
        icon="switch",
        status="online",
        monitor_status="online",
        last_monitored_at=now,
        updated_at=now,
    )
    db.add(device)
    db.commit()
    db.refresh(device)

    rows = []
    for idx in range(60):
        rows.append(
            DeviceMonitorHistory(
                device_id=device.id,
                checked_at=now - timedelta(minutes=idx),
                status="online" if idx < 30 else "offline",
                rtt_ms=float(idx),
                port_results="[]",
            )
        )
    db.add_all(rows)
    db.commit()

    summary = _build_device_summaries(db, [device])[0]

    assert len(summary.heartbeat) == 50
    assert summary.device_type == "switch"
    assert summary.icon == "switch"
    assert summary.uptime_24h == 0.5
    assert summary.avg_rtt_24h == 29.5


def test_expected_offline_device_reports_health_without_hiding_reachability():
    db = _session()
    now = datetime.now(timezone.utc)
    device = Device(
        display_name="Archive Server",
        ip_address="10.0.0.25",
        status="offline",
        monitor_status="offline",
        expected_status="offline",
        last_monitored_at=now,
        updated_at=now,
    )
    db.add(device)
    db.commit()
    db.refresh(device)
    db.add_all([
        DeviceMonitorHistory(
            device_id=device.id,
            checked_at=now - timedelta(minutes=idx),
            status=status,
            expected_status="offline",
            is_healthy=status == "offline",
            port_results="[]",
        )
        for idx, status in enumerate(("offline", "offline", "online", "offline"))
    ])
    db.commit()

    summary = _build_device_summaries(db, [device])[0]

    assert summary.status == "offline"
    assert summary.expected_status == "offline"
    assert summary.health_status == "healthy"
    assert summary.uptime_24h == 0.25
    assert summary.compliance_24h == 0.75
    assert summary.heartbeat_health.count("healthy") == 3
    assert summary.heartbeat_health.count("unhealthy") == 1


def test_single_device_monitoring_summary_supports_inventory_detail():
    db = _session()
    now = datetime.now(timezone.utc)
    device = Device(
        display_name="Selected switch",
        ip_address="10.0.0.26",
        status="online",
        monitor_status="online",
        expected_status="online",
        last_monitored_at=now,
        updated_at=now,
    )
    db.add(device)
    db.commit()
    db.refresh(device)
    db.add(DeviceMonitorHistory(
        device_id=device.id,
        checked_at=now,
        status="online",
        expected_status="online",
        is_healthy=True,
        rtt_ms=18.6,
        port_results="[]",
    ))
    db.commit()

    summary = get_device_summary(device.id, None, db)  # type: ignore[arg-type]

    assert summary.device_id == device.id
    assert summary.status == "online"
    assert summary.health_status == "healthy"
    assert summary.rtt_sparkline[-1] == 18.6


def test_expected_state_health_truth_table():
    assert observed_health("online", "online") == "healthy"
    assert observed_health("offline", "online") == "unhealthy"
    assert observed_health("offline", "offline") == "healthy"
    assert observed_health("online", "offline") == "unhealthy"
    assert observed_health("unknown", "offline") == "unknown"
    assert observed_is_healthy("unknown", "online") is None


def test_monitoring_service_results_parse_legacy_and_rich_history_rows():
    db = _session()
    now = datetime.now(timezone.utc)
    legacy = Device(
        display_name="Legacy",
        ip_address="10.0.0.30",
        status="online",
        monitor_status="online",
        last_monitored_at=now,
        updated_at=now,
    )
    rich = Device(
        display_name="Rich",
        ip_address="10.0.0.31",
        status="online",
        monitor_status="online",
        last_monitored_at=now,
        updated_at=now,
    )
    db.add_all([legacy, rich])
    db.commit()
    db.refresh(legacy)
    db.refresh(rich)

    db.add_all([
        DeviceMonitorHistory(
            device_id=legacy.id,
            checked_at=now,
            status="online",
            rtt_ms=1.0,
            port_results='[{"port": 443, "label": "HTTPS", "open": true}]',
        ),
        DeviceMonitorHistory(
            device_id=rich.id,
            checked_at=now,
            status="online",
            rtt_ms=1.0,
            port_results='[{"target_id": 7, "port": 8443, "label": "Admin UI", "check_type": "tcp", "open": false, "status": "closed"}]',
        ),
    ])
    db.commit()

    summaries = {row.display_name: row for row in _build_device_summaries(db, [legacy, rich])}

    legacy_result = summaries["Legacy"].latest_port_results[0]
    assert legacy_result.target_id is None
    assert legacy_result.check_type == "tcp"
    assert legacy_result.status is None

    rich_result = summaries["Rich"].latest_port_results[0]
    assert rich_result.target_id == 7
    assert rich_result.label == "Admin UI"
    assert rich_result.status == "closed"


def test_device_analysis_handles_sqlite_naive_checked_at_values():
    db = _session()
    now = datetime.now(timezone.utc)
    device = Device(
        display_name="Router",
        ip_address="10.0.0.40",
        status="online",
        monitor_status="online",
        last_monitored_at=now,
        updated_at=now,
    )
    db.add(device)
    db.commit()
    db.refresh(device)

    rows = []
    for idx in range(12):
        rows.append(
            DeviceMonitorHistory(
                device_id=device.id,
                checked_at=(now - timedelta(hours=idx)).replace(tzinfo=None),
                status="offline" if 3 <= idx <= 4 else "online",
                rtt_ms=float(10 + idx),
                port_results="[]",
            )
        )
    db.add_all(rows)
    db.commit()

    analysis = device_analysis(device.id, None, db)  # type: ignore[arg-type]

    assert analysis.device_id == device.id
    assert analysis.anomaly_level in {"normal", "elevated", "anomalous"}
    assert analysis.flap_count_24h == 2
    assert analysis.longest_outage_minutes == 120


def test_alert_monitor_reads_interval_and_live_ping_settings(monkeypatch):
    db = _session()
    db.add_all([
        SystemSetting(key="monitor_interval_seconds", value="10"),
        SystemSetting(key="live_ping_enabled", value="false"),
    ])
    db.commit()

    factory = sessionmaker(bind=db.get_bind(), autoflush=False, autocommit=False)
    monkeypatch.setattr(alerting_service, "SessionLocal", factory)

    monitor = alerting_service.AlertMonitorService()

    assert monitor._get_interval() == 30
    assert monitor._live_ping_enabled() is False

    db.get(SystemSetting, "monitor_interval_seconds").value = "7200"  # type: ignore[union-attr]
    db.get(SystemSetting, "live_ping_enabled").value = "true"  # type: ignore[union-attr]
    db.commit()

    assert monitor._get_interval() == 3600
    assert monitor._live_ping_enabled() is True


def test_alert_monitor_tcp_fallback_marks_device_online_when_icmp_unavailable(monkeypatch):
    device = Device(
        id=1,
        display_name="Router",
        ip_address="10.0.0.1",
        status="online",
    )
    monitor = alerting_service.AlertMonitorService()

    def fail_ping(*_args, **_kwargs):
        raise RuntimeError("icmp unavailable")

    @contextmanager
    def fake_connection(*_args, **_kwargs):
        yield object()

    monkeypatch.setattr(alerting_service, "ping_host", fail_ping)
    monkeypatch.setattr(alerting_service.socket, "create_connection", fake_connection)

    status, rtt_ms = monitor._probe_device_status(device)

    assert status == "online"
    assert rtt_ms is not None


def test_alert_monitor_tcp_fallback_marks_device_offline_when_all_probes_fail(monkeypatch):
    device = Device(
        id=1,
        display_name="Router",
        ip_address="10.0.0.1",
        status="online",
    )
    monitor = alerting_service.AlertMonitorService()

    def fail_ping(*_args, **_kwargs):
        raise RuntimeError("icmp unavailable")

    def fail_connection(*_args, **_kwargs):
        raise OSError("closed")

    monkeypatch.setattr(alerting_service, "ping_host", fail_ping)
    monkeypatch.setattr(alerting_service.socket, "create_connection", fail_connection)

    status, rtt_ms = monitor._probe_device_status(device)

    assert status == "offline"
    assert rtt_ms is None


def _only_port_open(open_port):
    @contextmanager
    def connect(address, *_args, **_kwargs):
        if address[1] != open_port:
            raise OSError("closed")
        yield object()

    return connect


def _silent_ping(*_args, **_kwargs):
    raise RuntimeError("icmp unavailable")


@pytest.mark.parametrize(("port", "expected"), [(53, "offline"), (443, "online")])
def test_an_open_dns_port_alone_is_not_online(monkeypatch, port, expected):
    # A firewall that redirects DNS answers port 53 for every address, used or not.
    monkeypatch.setattr(alerting_service, "ping_host", _silent_ping)
    monkeypatch.setattr(alerting_service.socket, "create_connection", _only_port_open(port))
    device = Device(id=1, ip_address="10.0.0.1")
    assert alerting_service.AlertMonitorService()._probe_device_status(device)[0] == expected


@pytest.mark.parametrize(("port", "expected"), [(53, "offline"), (443, "online")])
def test_live_status_ignores_an_open_dns_port(monkeypatch, port, expected):
    from app.api.v1 import topology
    from app.schemas.topology import DeviceLiveStatusRequest

    monkeypatch.setattr(topology, "ping_host", _silent_ping)
    monkeypatch.setattr(topology.socket, "create_connection", _only_port_open(port))
    with _session() as db:
        db.add(Device(id=1, ip_address="10.0.0.1"))
        db.commit()
        result = topology.list_live_device_status(DeviceLiveStatusRequest(device_ids=[1]), object(), db)
    assert result.statuses[0].status == expected


def test_admin_settings_persist_monitor_interval_seconds():
    db = _session()

    updated = update_settings(
        SystemSettingsUpdate(monitor_interval_seconds=45),
        None,  # type: ignore[arg-type]
        db,
    )

    assert updated.monitor_interval_seconds == 45
    assert get_app_settings(None, db).monitor_interval_seconds == 45


def _uptime_aggregate_plans(db):
    """Explain every per-device uptime rollup /monitoring/devices actually runs.

    The statements are captured from a real _build_device_summaries call rather
    than restated here, so the assertion can't drift away from the query the
    endpoint issues.
    """
    from sqlalchemy import event

    captured: list[tuple[str, tuple]] = []

    def record(_conn, _cursor, statement, parameters, _context, _executemany):
        captured.append((statement, parameters))

    engine = db.get_bind()
    event.listen(engine, "before_cursor_execute", record)
    try:
        _build_device_summaries(db, list(db.scalars(select(Device)).all()))
    finally:
        event.remove(engine, "before_cursor_execute", record)

    plans = []
    for statement, parameters in captured:
        # The two GROUP BY device_id rollups (24 h and 7 d), not the heartbeat
        # window query or the site/group lookups.
        if "GROUP BY device_monitor_history.device_id" not in statement:
            continue
        # exec_driver_sql, not execute(text(...)): these are the driver's own
        # positional parameters, not named bindparams.
        rows = db.connection().exec_driver_sql("EXPLAIN QUERY PLAN " + statement, parameters).all()
        plans.append(" ".join(str(row[-1]) for row in rows))
    return plans


@pytest.mark.sqlite_only
def test_uptime_rollups_are_covered_by_an_index():
    """The 24 h/7 d rollups must not fall back to a table lookup per row.

    ix_monitor_history_device_checked_at narrows to the right rows but omits
    status/rtt_ms, so without the wider index every matching row costs a
    scattered page read — hundreds of thousands of them across a week of fleet
    history on each uncached load.
    """
    db = _session()
    now = datetime.now(timezone.utc)
    device = Device(
        display_name="Indexed",
        ip_address="10.0.0.40",
        status="online",
        monitor_status="online",
        last_monitored_at=now,
        updated_at=now,
    )
    db.add(device)
    db.commit()
    db.refresh(device)
    db.add_all([
        DeviceMonitorHistory(
            device_id=device.id,
            checked_at=now - timedelta(minutes=idx),
            status="online",
            rtt_ms=float(idx),
            port_results="[]",
        )
        for idx in range(20)
    ])
    db.commit()

    before = _uptime_aggregate_plans(db)
    assert len(before) == 2, f"expected the 24h and 7d rollups, got {before}"

    _migrate_monitor_history_uptime_index(db.connection(), inspect(db.get_bind()))
    _migrate_device_expected_status(db.connection(), inspect(db.get_bind()))
    db.commit()

    after = _uptime_aggregate_plans(db)
    assert len(after) == 2
    for plan in after:
        assert "COVERING INDEX" in plan, plan


def _fail_network(*_args, **_kwargs):
    raise AssertionError("a device without an address must not be probed")


def test_alert_monitor_does_not_probe_device_without_ip(monkeypatch):
    monitor = alerting_service.AlertMonitorService()
    monkeypatch.setattr(alerting_service, "ping_host", _fail_network)
    monkeypatch.setattr(alerting_service.socket, "create_connection", _fail_network)

    for blank in ("", "   "):
        device = Device(id=1, display_name="No address", ip_address=blank, status="online")
        assert monitor._probe_device_status(device) == ("unknown", None)


def test_alert_monitor_skips_service_checks_for_device_without_ip(monkeypatch):
    from app.db.session import import_all_models
    from app.models.port_target import DevicePortTarget

    import_all_models()
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    with factory() as db:
        db.add(Device(id=1, display_name="No address", ip_address="", status="online", lifecycle="active"))
        db.add(DevicePortTarget(id=1, device_id=None, port=443, label="HTTPS", check_type="tcp"))
        db.commit()

    calls: list[str] = []
    record = lambda name: lambda *_a, **_k: calls.append(name)  # noqa: E731
    monkeypatch.setattr(alerting_service, "SessionLocal", factory)
    monkeypatch.setattr(alerting_service, "ping_host", record("ping"))
    monkeypatch.setattr(alerting_service.socket, "create_connection", record("tcp"))
    monkeypatch.setattr(alerting_service, "check_port", record("service"))

    alerting_service.AlertMonitorService()._check_devices()

    assert calls == []
    with factory() as db:
        assert db.get(Device, 1).monitor_status == "unknown"


def test_device_monitor_keeps_configured_cadence_when_a_batch_is_slow(monkeypatch):
    from app.services.status_pages.sources import CurrentState, SourceRef, freshness_deadline, item_state

    service = alerting_service.AlertMonitorService()
    clock = {"seconds": 0.0}
    starts, waits = [], []
    published = {"at": None}
    ref = SourceRef("device", device_id=1)
    base = datetime(2026, 1, 1, tzinfo=timezone.utc)

    class Stop:
        def wait(self, seconds):
            waits.append(seconds)
            clock["seconds"] += seconds
            return len(starts) == 3

    def check():
        start = clock["seconds"]
        starts.append(start)
        clock["seconds"] += 75  # Ping + service checks finish after the batch timestamp.
        if published["at"] is not None:
            # A still-online result must not age out just before the next batch is persisted.
            observed = base + timedelta(seconds=published["at"])
            state = CurrentState(ref, "healthy", observed, freshness_deadline(observed, 120), 2, 120)
            assert item_state(state, False, False, base + timedelta(seconds=clock["seconds"])) == "operational"
        published["at"] = start

    monkeypatch.setattr(service, "_stop", Stop())
    monkeypatch.setattr(service, "_live_ping_enabled", lambda: True)
    monkeypatch.setattr(service, "_get_interval", lambda: 120)
    monkeypatch.setattr(service, "_check", check)
    monkeypatch.setattr(alerting_service.time, "monotonic", lambda: clock["seconds"])
    service._run()
    assert starts == [5, 125, 245]
    assert waits == [5, 45, 45, 45]


def test_device_monitor_overrun_starts_next_batch_without_extra_delay(monkeypatch):
    service = alerting_service.AlertMonitorService()
    clock = {"seconds": 0.0}
    starts, waits = [], []

    class Stop:
        def wait(self, seconds):
            waits.append(seconds)
            assert seconds >= 0
            clock["seconds"] += seconds
            return len(starts) == 2

    def check():
        starts.append(clock["seconds"])
        clock["seconds"] += 150

    monkeypatch.setattr(service, "_stop", Stop())
    monkeypatch.setattr(service, "_live_ping_enabled", lambda: True)
    monkeypatch.setattr(service, "_get_interval", lambda: 120)
    monkeypatch.setattr(service, "_check", check)
    monkeypatch.setattr(alerting_service.time, "monotonic", lambda: clock["seconds"])
    service._run()
    assert starts == [5, 155]
    assert waits == [5, 0, 0]


def test_monitoring_vlan_inheritance_by_group_id_and_legacy_name():
    with _session() as db:
        group = TopologyGroup(name="Servers", vlan_id=" 120 ")
        other = TopologyGroup(name="Other", vlan_id="999")
        db.add_all([group, other])
        db.flush()
        devices = [
            Device(display_name="By id", ip_address="10.0.0.1", topology_group_id=group.id),
            Device(display_name="By name", ip_address="10.0.0.2", topology_group=" servers "),
            Device(display_name="Own VLAN", ip_address="10.0.0.3", topology_group_id=group.id, vlan_id=" 42 "),
            Device(display_name="Id wins", ip_address="10.0.0.4", topology_group_id=group.id, topology_group="Other"),
            Device(display_name="Blank VLAN", ip_address="10.0.0.5", topology_group_id=group.id, vlan_id=" "),
            Device(display_name="No group", ip_address="10.0.0.6"),
        ]
        db.add_all(devices)
        db.commit()
        rows = {row.display_name: row.vlan_id for row in _build_device_summaries(db, devices)}
        assert rows == {"By id": "120", "By name": "120", "Own VLAN": "42", "Id wins": "120", "Blank VLAN": "120", "No group": None}


def _down_since(history: list[tuple[int, str]], **device):
    """`history` is (minutes ago, status), oldest first."""
    db = _session()
    now = datetime.now(timezone.utc)
    device = Device(**{"display_name": "AP", "ip_address": "10.0.0.9", "status": "online", "monitor_status": history[-1][1], **device})
    db.add(device)
    db.flush()
    expected = device.expected_status or "online"
    db.add_all(DeviceMonitorHistory(
        device_id=device.id, checked_at=now - timedelta(minutes=minutes), status=status,
        expected_status=expected, is_healthy=observed_is_healthy(status, expected),
    ) for minutes, status in history)
    db.commit()
    since = _build_device_summaries(db, [device])[0].down_since
    return None if since is None else round((now - since).total_seconds() / 60)


def test_down_since_is_the_first_failed_check_of_the_current_outage():
    assert _down_since([(300, "offline"), (240, "online"), (75, "offline"), (70, "offline"), (5, "offline")]) == 75


def test_down_since_reaches_past_the_recent_checks():
    history = [(4000, "online"), *((minutes, "offline") for minutes in range(3900, 0, -30))]
    assert _down_since(history) == 3900


def test_down_since_without_a_good_check_uses_the_oldest_one_kept():
    assert _down_since([(90, "offline"), (30, "offline")]) == 90


def test_down_since_is_empty_unless_the_device_is_down():
    assert _down_since([(90, "offline"), (30, "online")]) is None
    assert _down_since([(90, "offline"), (30, "offline")], expected_status="offline") is None
    assert _down_since([(90, "online"), (30, "offline")], monitoring_paused=True) is None


def test_down_since_follows_the_expected_state():
    assert _down_since([(90, "offline"), (40, "online"), (10, "online")], expected_status="offline") == 40
