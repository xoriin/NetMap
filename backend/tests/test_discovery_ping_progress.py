import sys
from ipaddress import ip_network

import pytest

from app.services.discovery import scanner
from app.services.discovery.scanner import DiscoveryTarget

TASK = '<taskprogress task="{task}" time="1" percent="{percent}" remaining="9" etc="2"/>'


def run_fake_nmap(lines: list[str], batch_size) -> list[int]:
    seen: list[int] = []
    script = f"print({chr(10).join(lines)!r}, flush=True)"
    scanner._run_nmap_process([sys.executable, "-c", script], 10, seen.append, batch_size=batch_size)
    return seen


def test_ping_sweep_counts_from_nmap_percentages() -> None:
    lines = [TASK.format(task="Ping Scan", percent=p) for p in ("5.86", "50.00")] + ['<host><status state="down"/>'] * 2
    assert run_fake_nmap(lines, lambda done: 256) == [15, 128]


def test_count_never_goes_backwards_or_past_the_batch() -> None:
    lines = [
        TASK.format(task="Ping Scan", percent="90.00"),
        '<host><status state="up"/></host>' * 4,
        TASK.format(task="ARP Ping Scan", percent="50.00"),
    ]
    assert run_fake_nmap(lines, {0: 4, 4: 10}.__getitem__) == [3, 4, 9]


def test_other_nmap_tasks_do_not_count() -> None:
    assert run_fake_nmap([TASK.format(task="Connect Scan", percent="50.00")], lambda done: 256) == []


def test_batches_end_where_the_local_network_starts_and_stops(monkeypatch) -> None:
    monkeypatch.setattr(scanner, "local_networks", lambda: [ip_network("10.30.30.0/24")])
    size = scanner.ping_batch_sizer(DiscoveryTarget("10.30.28.0/22", 1024))
    assert [size(0), size(512), size(768), size(1024)] == [512, 256, 256, 0]


def test_batch_covers_the_rest_when_nothing_is_local(monkeypatch) -> None:
    monkeypatch.setattr(scanner, "local_networks", list)
    size = scanner.ping_batch_sizer(DiscoveryTarget("x", 3, ("10.0.0.1/32", "10.0.0.2/31")))
    assert [size(0), size(1)] == [3, 2]


@pytest.mark.skipif(scanner.shutil.which("setsid") is None, reason="setsid is not installed")
def test_ping_sweep_gives_nmap_a_terminal() -> None:
    # nmap only reports its progress every few seconds when it can open /dev/tty.
    script = f"open('/dev/tty').close(); print({TASK.format(task='Ping Scan', percent='50.00')!r}, flush=True)"
    seen: list[int] = []
    completed = scanner._run_nmap_process([sys.executable, "-c", script], 10, seen.append, batch_size=lambda done: 10)
    assert (completed.returncode, seen) == (0, [5])
