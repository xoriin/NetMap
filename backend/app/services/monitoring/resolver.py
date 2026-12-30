"""Turns a monitored hostname into the addresses to check."""

from __future__ import annotations

import asyncio
import socket
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import dataclass
from datetime import datetime, timezone
from ipaddress import ip_address

CACHE_SECONDS = 30
CACHE_MAX_NAMES = 2000
LOOKUP_TIMEOUT_SECONDS = 5.0
MAX_ADDRESSES = 3

NOT_FOUND = "No address found"
UNAVAILABLE = "DNS did not answer"
BLOCKED = "Address not allowed"


@dataclass(frozen=True)
class Lookup:
    addresses: tuple[str, ...]
    error: str | None
    looked_up_at: datetime


_cache: dict[str, tuple[float, Lookup]] = {}
_cache_lock = threading.Lock()
# getaddrinfo cannot be cancelled, so a hung lookup is left behind in this pool.
_DNS_WORKERS = 24
_pool = ThreadPoolExecutor(max_workers=_DNS_WORKERS, thread_name_prefix="monitor-dns")
_dns_slots = threading.BoundedSemaphore(_DNS_WORKERS)


def _start_lookup(*args, **kwargs) -> Future:
    if not _dns_slots.acquire(blocking=False):
        raise socket.gaierror(socket.EAI_AGAIN, UNAVAILABLE)
    try:
        future = _pool.submit(socket.getaddrinfo, *args, **kwargs)
    except BaseException:
        _dns_slots.release()
        raise
    future.add_done_callback(lambda _: _dns_slots.release())
    return future


class MonitoringEventLoop(asyncio.SelectorEventLoop):
    """Keep uninterruptible system DNS calls inside the shared bounded pool."""

    async def getaddrinfo(self, host, port, *, family=0, type=0, proto=0, flags=0):
        return await asyncio.wrap_future(_start_lookup(host, port, family, type, proto, flags))


def clear_cache() -> None:
    with _cache_lock:
        _cache.clear()


def resolve_hostname(hostname: str, *, fresh: bool = False) -> Lookup:
    key = hostname.strip().lower()
    now = time.monotonic()
    if not fresh:
        with _cache_lock:
            entry = _cache.get(key)
        if entry is not None and entry[0] > now:
            return entry[1]
    lookup = _lookup(key)
    with _cache_lock:
        if len(_cache) >= CACHE_MAX_NAMES:
            _cache.clear()
        _cache[key] = (time.monotonic() + CACHE_SECONDS, lookup)
    return lookup


def _lookup(hostname: str) -> Lookup:
    def failed(error: str) -> Lookup:
        return Lookup((), error, datetime.now(timezone.utc))

    try:
        infos = _start_lookup(hostname, None, type=socket.SOCK_STREAM).result(LOOKUP_TIMEOUT_SECONDS)
    except FutureTimeout:
        return failed(UNAVAILABLE)
    except socket.gaierror as exc:
        return failed(UNAVAILABLE if exc.errno == socket.EAI_AGAIN else NOT_FOUND)
    except (OSError, UnicodeError):
        return failed(NOT_FOUND)

    found = list(dict.fromkeys(info[4][0] for info in infos))
    if not found:
        return failed(NOT_FOUND)
    allowed = [address for address in found if address_allowed(address)]
    if not allowed:
        return failed(BLOCKED)
    allowed.sort(key=lambda address: ip_address(address).version)
    return Lookup(tuple(allowed[:MAX_ADDRESSES]), None, datetime.now(timezone.utc))


def address_allowed(address: str) -> bool:
    ip = ip_address(address)
    return not (ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified or ip.is_reserved)
