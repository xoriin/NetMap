import json
import logging
import math
import os
import pty
import re
import shutil
import socket
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor, wait
from dataclasses import dataclass
from functools import lru_cache
from ipaddress import ip_address, ip_network, summarize_address_range
from pathlib import Path
from typing import Callable
from xml.etree.ElementTree import Element

from defusedxml import ElementTree

from app.core.capabilities import (
    ActiveNetworkToolUnavailable,
    RAW_NETWORKING_UNAVAILABLE,
    raw_networking_error,
    require_command,
)
from app.core.config import settings
from app.schemas.discovery import DiscoveryHost

logger = logging.getLogger(__name__)

CANCEL_POLL_SECONDS = 0.5
STOP_GRACE_SECONDS = 5
# Firewalled hosts drop probes silently, so a subnet needs many probes in flight (#73).
PORT_SCAN_MIN_PARALLELISM = 64
PORT_SCAN_SUBNET_HOST_TIMEOUT_SECONDS = 90
# nmap writes hosts one batch at a time; smaller batches leave results behind at a deadline.
PORT_SCAN_MAX_HOSTGROUP = 64
# A ping sweep lists its hosts only when a whole batch ends, so count from nmap's percentage until then.
PING_PROGRESS_INTERVAL = "3s"
PING_PROGRESS = re.compile(r'<taskprogress task="(?:ARP )?Ping Scan"[^>]* percent="([\d.]+)"')


class ScanCancelled(Exception):
    pass


class ScanTimedOut(RuntimeError):
    """The scan hit its deadline; `hosts` holds the hosts nmap had finished."""

    def __init__(self, message: str, hosts: list[DiscoveryHost]) -> None:
        super().__init__(message)
        self.hosts = hosts


# Reverse DNS runs after nmap (-n), in parallel and within its own budget, so a
# subnet with no PTR zone no longer eats the nmap process timeout (#36).
PTR_LOOKUP_WORKERS = 16
PTR_LOOKUP_BUDGET_SECONDS = 20.0
# Cap for the whole nmap process (~4h). DISCOVERY_SCAN_TIMEOUT_SECONDS remains
# the floor/base; raising it above this also raises the cap (override).
DISCOVERY_PROCESS_TIMEOUT_CAP_SECONDS = 14400
# Bound the post-sweep PTR budget so a /16 of unanswered names cannot hang forever.
PTR_LOOKUP_BUDGET_CAP_SECONDS = 600.0


@dataclass(frozen=True)
class DiscoveryTarget:
    nmap_target: str
    host_count: int
    nmap_args: tuple[str, ...] | None = None

    def command_targets(self) -> tuple[str, ...]:
        return self.nmap_args or (self.nmap_target,)


PRIVATE_SCAN_NETWORKS = [
    ip_network("10.0.0.0/8"),
    ip_network("172.16.0.0/12"),
    ip_network("192.168.0.0/16"),
    ip_network("127.0.0.0/8"),
    ip_network("169.254.0.0/16"),
    ip_network("fc00::/7"),
    ip_network("fe80::/10"),
    ip_network("::1/128"),
]

MAC_PREFIX_FILES = (
    Path("/usr/share/nmap/nmap-mac-prefixes"),
    Path("/usr/local/share/nmap/nmap-mac-prefixes"),
)
MAC_NORMALIZE_RE = re.compile(r"[^0-9A-Fa-f]")


def validate_target(raw_target: str, confirm_large_scan: bool) -> DiscoveryTarget:
    target = raw_target.strip()
    if not target:
        raise ValueError("Scan target is required")

    if "-" in target and "/" not in target:
        return validate_range(target, confirm_large_scan)

    if "/" in target:
        try:
            network = ip_network(target, strict=False)
        except ValueError as exc:
            raise ValueError("Use a private single IP, IP range, or CIDR target") from exc
        host_count = network.num_addresses
        ensure_private_network(network)
        ensure_scan_size(host_count, confirm_large_scan)
        return DiscoveryTarget(str(network), host_count)

    try:
        address = ip_address(target)
    except ValueError as exc:
        raise ValueError("Use a private single IP, IP range, or CIDR target") from exc
    ensure_private_address(address)
    return DiscoveryTarget(str(address), 1)


def validate_range(target: str, confirm_large_scan: bool) -> DiscoveryTarget:
    start_raw, end_raw = [part.strip() for part in target.split("-", 1)]
    try:
        start = ip_address(start_raw)
        end = ip_address(end_raw)
    except ValueError as exc:
        raise ValueError("Use a private single IP, IP range, or CIDR target") from exc
    if start.version != end.version:
        raise ValueError("IP range must use one address family")
    if int(end) < int(start):
        raise ValueError("IP range end must be greater than start")
    host_count = int(end) - int(start) + 1
    range_networks = tuple(summarize_address_range(start, end))
    ensure_private_range(range_networks)
    ensure_scan_size(host_count, confirm_large_scan)
    return DiscoveryTarget(f"{start}-{end}", host_count, tuple(str(network) for network in range_networks))


def is_private_network(network) -> bool:
    """True only when the whole network lies inside one private scan range."""
    return any(
        network.version == private.version and network.subnet_of(private)
        for private in PRIVATE_SCAN_NETWORKS
    )


def ensure_private_network(network) -> None:
    if not is_private_network(network):
        raise ValueError("Public IP scanning is blocked by default")


def ensure_private_range(networks) -> None:
    if not all(is_private_network(network) for network in networks):
        raise ValueError("Public IP scanning is blocked by default")


def ensure_private_address(address) -> None:
    if not any(address in private for private in PRIVATE_SCAN_NETWORKS):
        raise ValueError("Public IP scanning is blocked by default")


SUDO_NO_ACCOUNT_MARKER = "you do not exist in the passwd database"
SUDO_NO_ACCOUNT_MESSAGE = (
    "Discovery scans are unavailable: the NetMap container user has no account, so sudo refused "
    "to run nmap. This happens when PUID/PGID is not 1000 on a read-only root filesystem. Use "
    "PUID=1000 and PGID=1000 (chown the data directory to 1000:1000) or remove read_only."
)
NMAP_ERROR_DETAIL_CHARS = 300


def ensure_scan_size(host_count: int, confirm_large_scan: bool) -> None:
    if host_count > settings.discovery_max_hosts:
        raise ValueError(f"Scan target is too large; maximum is {settings.discovery_max_hosts} addresses")
    if host_count > settings.discovery_max_hosts_without_confirmation and not confirm_large_scan:
        raise ValueError("Large scan requires explicit confirmation")


def run_nmap_scan(
    target: DiscoveryTarget,
    scan_type: str,
    on_progress: Callable[[int], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> list[DiscoveryHost]:
    nmap_path = require_command("nmap", "Nmap discovery")

    # -v lists every address in the XML, up or down, so each <status> counts as one done.
    command = [
        "sudo",
        nmap_path,
        "-oX",
        "-",
        "-n",
        "-v",
        "--max-retries",
        "1",
    ]

    if scan_type == "ping":
        command.extend(
            [
                "-sn",
                "-PR",
                "-PE",
                "-T3",
                "--stats-every",
                PING_PROGRESS_INTERVAL,
                "--host-timeout",
                f"{ping_host_timeout_seconds(target)}s",
            ]
        )
    elif scan_type == "basic_ports":
        command.extend(
            [
                "-T3",
                "--max-rtt-timeout",
                "1s",
                "--min-parallelism",
                str(PORT_SCAN_MIN_PARALLELISM),
                "--max-hostgroup",
                str(PORT_SCAN_MAX_HOSTGROUP),
                "--host-timeout",
                f"{port_scan_host_timeout_seconds(target)}s",
                "-sT",
                "--top-ports",
                "20",
            ]
        )
    else:
        raise ValueError("Unsupported scan type")

    command.extend(target.command_targets())
    timeout_seconds = discovery_process_timeout_seconds(target, scan_type)
    options = {"batch_size": ping_batch_sizer(target)} if scan_type == "ping" and on_progress is not None else {}

    try:
        completed = _run_nmap_process(command, timeout_seconds, on_progress, cancel_event, **options)
    except subprocess.TimeoutExpired as exc:
        hosts = enrich_hosts_from_neighbor_table(resolve_hostnames(parse_partial_nmap_xml(exc.output or "")))
        raise ScanTimedOut(discovery_timeout_message(timeout_seconds, target.host_count), hosts) from exc
    complete_xml = "</nmaprun>" in completed.stdout
    # nmap can exit 1 after writing complete results; only a run without them failed.
    if completed.returncode not in {0, 1} or (completed.returncode != 0 and not complete_xml):
        output = f"{completed.stdout}\n{completed.stderr}"
        if SUDO_NO_ACCOUNT_MARKER in completed.stderr.lower():
            raise RuntimeError(SUDO_NO_ACCOUNT_MESSAGE)
        if raw_networking_error(output):
            raise ActiveNetworkToolUnavailable(RAW_NETWORKING_UNAVAILABLE)
        detail = " ".join(completed.stderr.split())[:NMAP_ERROR_DETAIL_CHARS]
        raise RuntimeError(f"Nmap scan failed: {detail}" if detail else f"Nmap scan failed (exit code {completed.returncode})")
    if not completed.stdout.strip():
        raise RuntimeError("Nmap scan failed: no scan results were returned")
    try:
        hosts = parse_nmap_xml(completed.stdout)
    except ElementTree.ParseError as exc:
        raise RuntimeError("Nmap scan failed: the scan results could not be read") from exc
    if cancel_event is not None and cancel_event.is_set():
        raise ScanCancelled()
    return enrich_hosts_from_neighbor_table(resolve_hostnames(hosts))


def _run_nmap_process(
    command: list[str],
    timeout_seconds: float,
    on_progress: Callable[[int], None] | None = None,
    cancel_event: threading.Event | None = None,
    *,
    batch_size: Callable[[int], int] | None = None,
) -> subprocess.CompletedProcess:
    """Run nmap. ``batch_size`` gives the size of the ping batch that starts after N finished hosts."""
    if cancel_event is not None and cancel_event.is_set():
        raise ScanCancelled()
    if batch_size is None:
        return _follow_nmap_process(command, timeout_seconds, on_progress, cancel_event, None, None)
    terminal = _open_terminal()
    if terminal is None:
        return _follow_nmap_process(command, timeout_seconds, on_progress, cancel_event, batch_size, None)
    controller, stdin = terminal
    try:
        return _follow_nmap_process(
            ["setsid", "--ctty", *command], timeout_seconds, on_progress, cancel_event, batch_size, stdin
        )
    finally:
        os.close(stdin)
        os.close(controller)


def _open_terminal() -> tuple[int, int] | None:
    """Without a terminal nmap reports a ping sweep's progress only every 30 seconds."""
    if shutil.which("setsid") is None:
        return None
    try:
        return pty.openpty()
    except OSError:
        return None


def _follow_nmap_process(
    command: list[str],
    timeout_seconds: float,
    on_progress: Callable[[int], None] | None,
    cancel_event: threading.Event | None,
    batch_size: Callable[[int], int] | None,
    stdin: int | None,
) -> subprocess.CompletedProcess:
    process = subprocess.Popen(command, stdin=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    stdout_lines: list[str] = []
    stderr_chunks: list[str] = []

    def read_stdout() -> None:
        done = 0
        reported = 0
        for line in process.stdout:
            stdout_lines.append(line)
            if on_progress is None:
                continue
            done += line.count("<status state=")
            current = done
            progress = PING_PROGRESS.search(line) if batch_size is not None else None
            if progress:
                current += int(batch_size(done) * min(float(progress[1]), 100) / 100)
            if current > reported:
                reported = current
                try:
                    on_progress(current)
                except Exception:
                    logger.exception("Discovery progress callback failed")

    def read_stderr() -> None:
        stderr_chunks.append(process.stderr.read())

    readers = [threading.Thread(target=read_stdout, daemon=True), threading.Thread(target=read_stderr, daemon=True)]
    for reader in readers:
        reader.start()
    deadline = time.monotonic() + timeout_seconds
    while True:
        remaining = deadline - time.monotonic()
        try:
            process.wait(timeout=max(0, min(CANCEL_POLL_SECONDS, remaining)))
            break
        except subprocess.TimeoutExpired:
            if cancel_event is not None and cancel_event.is_set():
                # SIGTERM, not SIGKILL: sudo relays it to nmap, a killed sudo would orphan nmap.
                _stop_process(process)
                raise ScanCancelled() from None
            if remaining <= 0:
                _stop_process(process)
                for reader in readers:
                    reader.join(timeout=STOP_GRACE_SECONDS)
                raise subprocess.TimeoutExpired(command, timeout_seconds, output="".join(stdout_lines)) from None
    for reader in readers:
        reader.join()
    return subprocess.CompletedProcess(command, process.returncode, "".join(stdout_lines), "".join(stderr_chunks))


def local_networks() -> list:
    ip_path = shutil.which("ip")
    if ip_path is None:
        return []
    try:
        completed = subprocess.run(
            [ip_path, "-j", "-4", "addr", "show"], capture_output=True, check=False, text=True, timeout=5
        )
        return [
            ip_network(f"{address['local']}/{address['prefixlen']}", strict=False)
            for link in json.loads(completed.stdout)
            for address in link.get("addr_info", [])
        ]
    except (OSError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError, AttributeError):
        return []


def ping_batch_sizer(target: DiscoveryTarget) -> Callable[[int], int]:
    """nmap sweeps local (ARP) and routed addresses in separate batches; size the one after N hosts."""
    try:
        addresses = [address for item in target.command_targets() for address in ip_network(item, strict=False)]
    except ValueError:
        addresses = []
    if len(addresses) != target.host_count:
        return lambda done: max(0, target.host_count - done)
    networks = local_networks()
    local = [any(address in network for network in networks) for address in addresses]

    def size(done: int) -> int:
        end = done
        while end < len(local) and local[end] == local[done]:
            end += 1
        return end - done

    return size


def _stop_process(process: subprocess.Popen) -> None:
    process.terminate()
    try:
        process.wait(timeout=STOP_GRACE_SECONDS)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def _reverse_lookup(ip_value: str) -> str | None:
    try:
        name = socket.gethostbyaddr(ip_value)[0]
    except (OSError, UnicodeError):
        return None
    name = name.rstrip(".")
    # systemd-resolved answers "_gateway", "_outbound" and similar for addresses
    # it knows locally; a leading underscore is never a device's hostname.
    return None if not name or name.startswith("_") else name


def ptr_lookup_budget_seconds(pending_count: int) -> float:
    """Scale the reverse-DNS budget with unanswered hosts; floor 20s, cap 10 min."""
    if pending_count <= 0:
        return 0.0
    # ~50 ms per host on top of the small-scan floor, without letting a /16 hang.
    return min(PTR_LOOKUP_BUDGET_CAP_SECONDS, max(PTR_LOOKUP_BUDGET_SECONDS, 10.0 + pending_count * 0.05))


def resolve_hostnames(
    hosts: list[DiscoveryHost],
    *,
    workers: int = PTR_LOOKUP_WORKERS,
    budget_seconds: float | None = None,
) -> list[DiscoveryHost]:
    pending = [host for host in hosts if not host.hostname]
    if not pending:
        return hosts
    if budget_seconds is None:
        budget_seconds = ptr_lookup_budget_seconds(len(pending))
    executor = ThreadPoolExecutor(max_workers=min(workers, len(pending)), thread_name_prefix="discovery-ptr")
    futures = {executor.submit(_reverse_lookup, host.ip_address): host for host in pending}
    finished, _ = wait(futures, timeout=budget_seconds)
    # Lookups still waiting on the resolver finish on their own; nobody waits for them.
    executor.shutdown(wait=False, cancel_futures=True)
    for future in finished:
        name = future.result()
        if name:
            futures[future].hostname = name
    return hosts


def ping_host_timeout_seconds(target: DiscoveryTarget) -> int:
    base_timeout = max(5, settings.discovery_scan_timeout_seconds)
    if target.host_count <= 1:
        return base_timeout
    return min(base_timeout, 12)


def port_scan_host_timeout_seconds(target: DiscoveryTarget) -> int:
    base_timeout = max(10, settings.discovery_scan_timeout_seconds)
    if target.host_count <= 1:
        return base_timeout
    return max(base_timeout, PORT_SCAN_SUBNET_HOST_TIMEOUT_SECONDS)


def discovery_timeout_message(timeout_seconds: float, host_count: int) -> str:
    """Clear copy for the scan dialog when nmap hits the process deadline."""
    minutes = max(1, int(round(timeout_seconds / 60.0)))
    return (
        f"Scan timed out after {minutes}m for {host_count} hosts; "
        "try a smaller range or raise DISCOVERY_SCAN_TIMEOUT_SECONDS"
    )


def discovery_process_timeout_seconds(target: DiscoveryTarget, scan_type: str) -> int:
    """Whole-process deadline for nmap.

    ``DISCOVERY_SCAN_TIMEOUT_SECONDS`` is the base (and floor). The deadline then
    scales with host count:

    * ping: ``max(base + 10, 30 + ceil(hosts / 32) * 20)``
    * port: ``max(host limit + 30, 45 + ceil(hosts / 16) * 25)``

    The result is capped at about 4 hours (14400s). Raising
    ``DISCOVERY_SCAN_TIMEOUT_SECONDS`` above that also raises the cap, so the
    env var remains a usable override.
    """
    base_timeout = max(15, settings.discovery_scan_timeout_seconds)
    cap = max(DISCOVERY_PROCESS_TIMEOUT_CAP_SECONDS, base_timeout)
    if target.host_count <= 1:
        return min(cap, base_timeout + 10)

    if scan_type == "ping":
        parallel_groups = max(1, math.ceil(target.host_count / 32))
        scaled = max(base_timeout + 10, 30 + (parallel_groups * 20))
    else:
        parallel_groups = max(1, math.ceil(target.host_count / 16))
        scaled = max(port_scan_host_timeout_seconds(target) + 30, 45 + (parallel_groups * 25))
    return min(cap, scaled)


def parse_partial_nmap_xml(xml_output: str) -> list[DiscoveryHost]:
    """Hosts nmap had fully written before it was stopped."""
    finished = re.findall(r"<host[ >].*?</host>", xml_output, re.DOTALL)
    try:
        return parse_nmap_xml(f"<nmaprun>{''.join(finished)}</nmaprun>")
    except ElementTree.ParseError:
        logger.exception("Could not read the partial results of a timed-out scan")
        return []


def parse_nmap_xml(xml_output: str) -> list[DiscoveryHost]:
    root = ElementTree.fromstring(xml_output)
    hosts: list[DiscoveryHost] = []
    for host in root.findall("host"):
        status_node = host.find("status")
        if status_node is not None and status_node.attrib.get("state") != "up":
            continue

        ip_value = find_address(host, "ipv4") or find_address(host, "ipv6")
        if not ip_value:
            continue

        hostname = None
        hostname_node = host.find("hostnames/hostname")
        if hostname_node is not None:
            hostname = hostname_node.attrib.get("name")

        mac_node = find_address_node(host, "mac")
        open_ports = [
            int(port.attrib["portid"])
            for port in host.findall("ports/port")
            if port.find("state") is not None and port.find("state").attrib.get("state") == "open"
        ]
        hosts.append(
            DiscoveryHost(
                ip_address=ip_value,
                hostname=hostname,
                mac_address=mac_node.attrib.get("addr") if mac_node is not None else None,
                vendor=mac_node.attrib.get("vendor") if mac_node is not None else None,
                status="online",
                open_ports=open_ports,
                ports_timed_out=host.attrib.get("timedout") == "true",
            )
        )
    return hosts


def enrich_hosts_from_neighbor_table(hosts: list[DiscoveryHost]) -> list[DiscoveryHost]:
    if not any(host.mac_address is None for host in hosts):
        return [host_with_vendor(host) for host in hosts]

    neighbors = read_neighbor_table()
    if not neighbors:
        return [host_with_vendor(host) for host in hosts]

    enriched: list[DiscoveryHost] = []
    for host in hosts:
        mac_address = host.mac_address or neighbors.get(host.ip_address)
        enriched.append(
            host.model_copy(
                update={
                    "mac_address": mac_address,
                    "vendor": host.vendor or vendor_for_mac(mac_address),
                }
            )
        )
    return enriched


def enrich_hosts_from_snmp_arp(
    hosts: list[DiscoveryHost],
    snmp_targets: list[str],
    community: str,
    *,
    port: int = 161,
    timeout_seconds: int = 3,
    retries: int = 1,
) -> list[DiscoveryHost]:
    if not hosts or not snmp_targets:
        return hosts

    from concurrent.futures import ThreadPoolExecutor
    from app.services.snmp import snmp_arp_map, SnmpClient, OID_SYS_DESCR, value_to_text

    arp_entries = snmp_arp_map(
        snmp_targets,
        community,
        port=port,
        timeout_seconds=timeout_seconds,
        retries=retries,
    )
    if not arp_entries:
        return hosts

    enriched: list[DiscoveryHost] = []
    for host in hosts:
        entry = arp_entries.get(host.ip_address)
        if entry is None or host.mac_address:
            enriched.append(host_with_vendor(host))
            continue
        enriched.append(
            host.model_copy(
                update={
                    "mac_address": entry.mac_address,
                    "vendor": host.vendor or entry.vendor or vendor_for_mac(entry.mac_address),
                }
            )
        )

    # Probe each discovered host for sysDescr (OS string) using the same community.
    # Best-effort: 1-second timeout, no retries, parallel across all hosts.
    def _probe_host_os(host: DiscoveryHost) -> tuple[str, str | None]:
        try:
            client = SnmpClient(host.ip_address, community, port=port, timeout_seconds=1, retries=0)
            return host.ip_address, value_to_text(client.get(OID_SYS_DESCR))
        except Exception:
            return host.ip_address, None

    os_map: dict[str, str] = {}
    with ThreadPoolExecutor(max_workers=min(20, len(enriched))) as executor:
        for ip, sys_descr in executor.map(_probe_host_os, enriched):
            if sys_descr:
                os_map[ip] = sys_descr

    if os_map:
        enriched = [
            host.model_copy(update={"os": os_map[host.ip_address]})
            if host.ip_address in os_map
            else host
            for host in enriched
        ]

    return enriched


def read_neighbor_table() -> dict[str, str]:
    ip_path = shutil.which("ip")
    if ip_path is None:
        return {}

    try:
        completed = subprocess.run(
            [ip_path, "-j", "neigh", "show"],
            capture_output=True,
            check=False,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.TimeoutExpired):
        return {}
    if completed.returncode != 0:
        return {}

    try:
        rows = json.loads(completed.stdout)
    except json.JSONDecodeError:
        return {}
    if not isinstance(rows, list):
        return {}

    neighbors: dict[str, str] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        destination = row.get("dst")
        mac_address = row.get("lladdr")
        state = row.get("state")
        if not isinstance(destination, str) or not isinstance(mac_address, str):
            continue
        if neighbor_state_is_unusable(state):
            continue
        neighbors[destination] = mac_address.upper()
    return neighbors


def neighbor_state_is_unusable(state) -> bool:
    if isinstance(state, str):
        return state in {"FAILED", "INCOMPLETE"}
    if isinstance(state, list):
        return any(item in {"FAILED", "INCOMPLETE"} for item in state if isinstance(item, str))
    return False


def host_with_vendor(host: DiscoveryHost) -> DiscoveryHost:
    if host.vendor or not host.mac_address:
        return host
    return host.model_copy(update={"vendor": vendor_for_mac(host.mac_address)})


def vendor_for_mac(mac_address: str | None) -> str | None:
    if not mac_address:
        return None
    prefix = MAC_NORMALIZE_RE.sub("", mac_address).upper()[:6]
    if len(prefix) != 6:
        return None
    return mac_prefixes().get(prefix)


@lru_cache(maxsize=1)
def mac_prefixes() -> dict[str, str]:
    for path in MAC_PREFIX_FILES:
        try:
            lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
        except OSError:
            continue
        prefixes: dict[str, str] = {}
        for line in lines:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.split(maxsplit=1)
            if len(parts) != 2:
                continue
            prefix, vendor = parts
            normalized = MAC_NORMALIZE_RE.sub("", prefix).upper()
            if len(normalized) == 6 and vendor:
                prefixes[normalized] = vendor.strip()
        return prefixes
    return {}


def find_address(host: Element, address_type: str) -> str | None:
    node = find_address_node(host, address_type)
    return node.attrib.get("addr") if node is not None else None


def find_address_node(host: Element, address_type: str) -> Element | None:
    for address in host.findall("address"):
        if address.attrib.get("addrtype") == address_type:
            return address
    return None


def serialize_results(results: list[DiscoveryHost]) -> str:
    return json.dumps([result.model_dump() for result in results])


def deserialize_results(raw_results: str | None) -> list[DiscoveryHost]:
    if not raw_results:
        return []
    try:
        values = json.loads(raw_results)
    except json.JSONDecodeError:
        return []
    return [DiscoveryHost(**value) for value in values if isinstance(value, dict)]
