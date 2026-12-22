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


CEF = "Dec 22 09:06:55 rtr-02 CEF: 0|MikroTik|RB3011UiAS|7.24.8 (long-term)|"
CEF_FLOW = (
    "in:vrrp15/virtual servers out:vrrp122/plot 22, connection-state:new src-mac 7A:F9:BE:00:00:00, "
    "proto TCP (SYN), 10.0.15.132:35572->10.0.122.64:53, len 60"
)
CEF_FIELDS = (
    " act={act} deviceInboundInterface=vrrp15/virtual servers deviceOutboundInterface=vrrp122/plot 22 dpt=53 "
    "dst=10.0.122.64 in=60 proto=tcp smac=7A:F9:BE:00:00:00 spt=35572 src=10.0.15.132 "
)


@pytest.mark.parametrize(("label", "act", "action", "rule_id", "chain"), [
    ("Drop all not explicitly allowed: ", "drop", "drop", "Drop all not explicitly allowed", None),
    (
        "Drop all not explicitly allowed: in:vlan134/plot 34 out:vlan3/insecure lan: Drop all not explicitly allowed: ",
        "drop", "drop", "Drop all not explicitly allowed", None,
    ),
    ("P: in:a out:b: P: ", "drop", "drop", "P", None),
    ("Block list hit forward: ", "accept", "accept", "Block list hit", "forward"),
    ("forward: ", "reject", "reject", None, "forward"),
])
def test_mikrotik_cef_line_uses_its_own_fields(label, act, action, rule_id, chain):
    parsed = parse_syslog_line(
        f"{CEF}8|firewall,info|Low|dvchost=rtr-02 dvc=10.0.1.1 msg={label}{CEF_FLOW}{CEF_FIELDS.format(act=act)}"
    )

    assert parsed.source_host == "rtr-02"
    assert (parsed.src_ip, parsed.src_port) == ("10.0.15.132", 35572)
    assert (parsed.dst_ip, parsed.dst_port) == ("10.0.122.64", 53)
    assert parsed.protocol == "tcp"
    assert parsed.action == action
    assert (parsed.interface, parsed.direction) == ("vrrp15/virtual servers", "in")
    assert (parsed.rule_id, parsed.reason) == (rule_id, chain)


def test_mikrotik_prefix_without_a_chain_is_kept_whole():
    parsed = parse_syslog_line(f"firewall,info Drop all not explicitly allowed: {CEF_FLOW}")

    assert (parsed.rule_id, parsed.reason, parsed.action) == ("Drop all not explicitly allowed", None, "drop")


@pytest.mark.parametrize("message", [
    "vlan138/plot 38 dhcp received request id 730481305 from 10.0.138.126 '1:28:87:ba:0:0:0'",
    "lease bound, extending",
    "vlan138/plot 38 dhcp on vrrp138/plot 38 sending ack with id 730481305 from 10.0.138.1:67 "
    "(00:00:5E:00:01:8A) to 10.0.138.126:68 (28:87:BA:00:00:00) (network only)",
])
def test_mikrotik_cef_dhcp_line_is_still_unparsed(message):
    parsed = parse_syslog_line(f"{CEF}16|dhcp,debug|Low|dvchost=rtr-02 dvc=10.0.7.3 msg={message}")

    assert (parsed.src_ip, parsed.dst_ip, parsed.protocol, parsed.action) == (None, None, None, None)


@pytest.mark.parametrize("line", ["CEF:0|MikroTik|a|b|1|firewall|Low|" + " a=" * 2600, "CEF:0|MikroTik|a|b|1|firewall|Low|" + " " * 8000, "a: in:b out:" * 700, "a: in:b out:c, " + "proto X, 1:" * 700, "x" * 8192, "a: in:" * 1300])
def test_hostile_lines_parse_quickly(line):
    started = time.perf_counter()
    parse_syslog_line(line)
    assert time.perf_counter() - started < 0.5
