import time

import pytest

from app.services.syslog.parser import parse_syslog_line

TCP = (
    "input: in:ether1 out:(unknown 0), connection-state:new src-mac aa:bb:cc:dd:ee:ff, "
    "proto TCP (SYN), 203.0.113.5:51514->192.0.2.10:22, len 60"
)


@pytest.mark.parametrize(("header", "source_host"), [
    ("firewall,info ", "192.0.2.1"),
    ("<30>Dec 21 22:40:01 router1 ", "router1"),
    ("<30>Dec 21 22:40:01 router1 firewall,info ", "router1"),
    ("<30>2026-12-21T22:40:01+0000 router1 ", "192.0.2.1"),
    ("CEF:0|MikroTik|RB5009|7.18.2 (stable)|10|firewall,info|Low|dvchost=router1 dvc=192.0.2.1 msg=", "192.0.2.1"),
    ("Dec 21 22:40:01 router1 CEF:0|MikroTik|RB5009|7.25.1|10|firewall,info|Low|dvchost=router1 dvc=192.0.2.1 msg=", "router1"),
])
@pytest.mark.parametrize(("prefix", "action"), [("", None), ("DROP ", "drop"), ("drop-wan ", "drop"), ("FD_INVALID ", None)])
def test_mikrotik_firewall_line_in_each_remote_format(header, source_host, prefix, action):
    parsed = parse_syslog_line(header + prefix + TCP, "192.0.2.1")

    assert parsed.source_host == source_host
    assert (parsed.src_ip, parsed.src_port) == ("203.0.113.5", 51514)
    assert (parsed.dst_ip, parsed.dst_port) == ("192.0.2.10", 22)
    assert parsed.protocol == "tcp"
    assert parsed.action == action
    assert (parsed.interface, parsed.direction) == ("ether1", "in")
    assert parsed.rule_id == (prefix.strip() or None)
    assert parsed.reason == "input"


def test_mikrotik_nat_line_keeps_the_original_addresses():
    parsed = parse_syslog_line(
        "firewall,info forward: in:bridge(ether2) out:pppoe-out1, connection-state:established,snat proto UDP, "
        "192.168.88.2:5000->198.51.100.9:443, NAT (192.168.88.2:5000->203.0.113.7:5000)->198.51.100.9:443, len 52"
    )

    assert (parsed.src_ip, parsed.src_port) == ("192.168.88.2", 5000)
    assert (parsed.dst_ip, parsed.dst_port) == ("198.51.100.9", 443)
    assert (parsed.protocol, parsed.interface) == ("udp", "bridge(ether2)")


def test_mikrotik_icmp_output_line_has_no_ports():
    parsed = parse_syslog_line(
        "firewall,info output: in:(unknown 0) out:ether1, proto ICMP (type 8, code 0), 192.0.2.10->203.0.113.5, len 84"
    )

    assert (parsed.src_ip, parsed.src_port) == ("192.0.2.10", None)
    assert (parsed.dst_ip, parsed.dst_port) == ("203.0.113.5", None)
    assert parsed.protocol == "icmp"
    assert (parsed.interface, parsed.direction) == ("ether1", "out")


@pytest.mark.parametrize(("pair", "ports"), [
    ("[2001:db8::1]:5000->[2001:db8::2]:443", (5000, 443)),
    ("2001:db8::1->2001:db8::2", (None, None)),
])
def test_mikrotik_ipv6_line(pair, ports):
    parsed = parse_syslog_line(f"firewall,info forward: in:ether1 out:ether2, proto TCP (SYN), {pair}, len 60")

    assert (parsed.src_ip, parsed.dst_ip) == ("2001:db8::1", "2001:db8::2")
    assert (parsed.src_port, parsed.dst_port) == ports


def test_mikrotik_non_firewall_line_is_still_unparsed():
    parsed = parse_syslog_line("system,info,account user admin logged in from 192.0.2.20 via winbox")

    assert (parsed.src_ip, parsed.dst_ip, parsed.protocol, parsed.action) == (None, None, None, None)


@pytest.mark.parametrize("line", ["a: in:b out:" * 700, "a: in:b out:c, " + "proto X, 1:" * 700, "x" * 8192, "a: in:" * 1300])
def test_hostile_lines_parse_quickly(line):
    started = time.perf_counter()
    parse_syslog_line(line)
    assert time.perf_counter() - started < 0.5
