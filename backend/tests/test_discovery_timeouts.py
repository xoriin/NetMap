"""Port scans finish on firewalled subnets, and a timed-out scan keeps what it found (#73)."""
from __future__ import annotations

import subprocess
import sys
import time

import pytest

from app.services.discovery import scanner
from app.services.discovery.scanner import DiscoveryTarget

SUBNET = DiscoveryTarget(nmap_target="10.30.20.0/24", host_count=256)
UP = '<host><status state="up"/><address addr="{ip}" addrtype="ipv4"/><ports><port portid="22"><state state="open"/></port></ports></host>'
FIREWALLED = '<host timedout="true"><status state="up"/><address addr="10.30.20.9" addrtype="ipv4"/></host>'


@pytest.fixture
def offline(monkeypatch):
    monkeypatch.setattr(scanner, "require_command", lambda *args: "/usr/bin/nmap")
    monkeypatch.setattr(scanner, "resolve_hostnames", lambda hosts: hosts)
    monkeypatch.setattr(scanner, "read_neighbor_table", lambda: {})


def test_subnet_port_scan_probes_firewalled_hosts_in_parallel(offline, monkeypatch) -> None:
    commands: list[list[str]] = []

    def fake_process(command, *args):
        commands.append(command)
        return subprocess.CompletedProcess(command, 0, "<nmaprun></nmaprun>", "")

    monkeypatch.setattr(scanner, "_run_nmap_process", fake_process)
    scanner.run_nmap_scan(SUBNET, "basic_ports")
    command = commands[0]
    assert "-T2" not in command
    assert command[command.index("--max-rtt-timeout") + 1] == "1s"
    assert command[command.index("--min-parallelism") + 1] == "64"
    assert command[command.index("--host-timeout") + 1] == "90s"
    assert command[command.index("--max-hostgroup") + 1] == "64"


def test_a_raised_base_timeout_also_raises_the_subnet_host_limit(monkeypatch) -> None:
    monkeypatch.setattr(scanner.settings, "discovery_scan_timeout_seconds", 200)
    assert scanner.port_scan_host_timeout_seconds(SUBNET) == 200


@pytest.mark.parametrize("hosts", [2, 16, 64, 256, 4096])
def test_port_scan_deadline_leaves_room_for_the_slowest_host(hosts: int) -> None:
    target = DiscoveryTarget(nmap_target="10.0.0.0/20", host_count=hosts)
    assert scanner.discovery_process_timeout_seconds(target, "basic_ports") >= scanner.port_scan_host_timeout_seconds(target) + 30


def test_a_host_that_hit_its_limit_is_marked(offline) -> None:
    timed_out, checked = scanner.parse_nmap_xml(f"<nmaprun>{FIREWALLED}{UP.format(ip='10.30.20.10')}</nmaprun>")
    assert timed_out.ports_timed_out is True
    assert checked.ports_timed_out is False


def test_a_timed_out_scan_keeps_the_hosts_it_finished(offline, monkeypatch) -> None:
    partial = f'<?xml version="1.0"?><nmaprun>\n{UP.format(ip="10.30.20.5")}\n{FIREWALLED}\n<host><status state="up"/><addr'

    def fake_process(command, timeout_seconds, *args):
        raise subprocess.TimeoutExpired(command, timeout_seconds, output=partial)

    monkeypatch.setattr(scanner, "_run_nmap_process", fake_process)
    with pytest.raises(scanner.ScanTimedOut) as caught:
        scanner.run_nmap_scan(SUBNET, "basic_ports")
    assert [host.ip_address for host in caught.value.hosts] == ["10.30.20.5", "10.30.20.9"]
    assert caught.value.hosts[0].open_ports == [22]
    assert str(caught.value).startswith("Scan timed out after")


def test_a_timed_out_process_is_stopped_gently_and_returns_its_output(tmp_path) -> None:
    marker = tmp_path / "stopped"
    script = (
        "import signal,sys,time\n"
        f"signal.signal(signal.SIGTERM, lambda *a: (open({str(marker)!r}, 'w').close(), sys.exit(0)))\n"
        "print('<host>found</host>', flush=True)\n"
        "time.sleep(30)\n"
    )
    started = time.monotonic()
    with pytest.raises(subprocess.TimeoutExpired) as caught:
        scanner._run_nmap_process([sys.executable, "-c", script], 1.5)
    assert "<host>found</host>" in caught.value.output
    assert marker.exists()
    assert time.monotonic() - started < 10
