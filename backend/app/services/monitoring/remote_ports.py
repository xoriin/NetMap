"""Finds out whether a device answers on its SSH and RDP ports."""

from __future__ import annotations

import socket
from concurrent.futures import ThreadPoolExecutor
from ipaddress import ip_address

from app.models.device import Device
from app.services.monitoring.resolver import address_allowed, resolve_hostname

PORTS = {"ssh": 22, "rdp": 3389}
CONNECT_TIMEOUT_SECONDS = 1.5


def open_remote_ports(device: Device) -> dict[str, bool]:
    result = dict.fromkeys(PORTS, False)
    ports = _ports(device)
    addresses = _addresses(device) if ports else ()
    if not addresses:
        return result
    with ThreadPoolExecutor(max_workers=len(ports) * len(addresses)) as pool:
        checks = {name: [pool.submit(_is_open, address, port) for address in addresses] for name, port in ports.items()}
        return result | {name: any(check.result() for check in found) for name, found in checks.items()}


def _ports(device: Device) -> dict[str, int]:
    """The ports to try: the saved ones that are turned on, or both standard ports when nothing is saved."""
    saved = device.remote_access
    if saved is None:
        return PORTS
    return {name: saved[f"{name}_port"] for name in PORTS if saved.get(name)}


def _addresses(device: Device) -> tuple[str, ...]:
    if hostname := device.monitored_hostname:
        return resolve_hostname(hostname).addresses
    address = (device.ip_address or "").strip()
    try:
        ip_address(address)
    except ValueError:
        return ()
    return (address,) if address_allowed(address) else ()


def _is_open(address: str, port: int) -> bool:
    try:
        with socket.create_connection((address, port), timeout=CONNECT_TIMEOUT_SECONDS):
            return True
    except OSError:
        return False
