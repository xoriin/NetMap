"""Country of an IP address, read from a file inside NetMap. No address leaves the install."""
import gzip
import logging
from functools import lru_cache
from ipaddress import IPv6Address, ip_address
from pathlib import Path
from typing import NamedTuple

import maxminddb

logger = logging.getLogger(__name__)

DATABASE = Path(__file__).resolve().parents[1] / "assets" / "ip-country.mmdb.gz"
LOCAL_PLACE = "your local network"
_WITH_THE = frozenset("AE BS CC CD CF CG CK DO FK FO GB GM IM KM KY MH MP MV PH SB SC TC UM US VG VI".split())


class Country(NamedTuple):
    code: str
    name: str


@lru_cache(maxsize=1)
def _reader() -> maxminddb.Reader | None:
    try:
        with gzip.open(DATABASE) as file:
            return maxminddb.open_database(file, maxminddb.MODE_FD)
    except (OSError, EOFError, maxminddb.InvalidDatabaseError):
        logger.warning("The country file could not be read; sign-in emails will not name a country", exc_info=True)
        return None


def _parse(ip: str | None):
    try:
        address = ip_address((ip or "").strip())
    except ValueError:
        return None
    return address.ipv4_mapped or address if isinstance(address, IPv6Address) else address


def country(ip: str | None) -> Country | None:
    address = _parse(ip)
    if address is None or not address.is_global:
        return None
    reader = _reader()
    try:
        found = ((reader.get(address) if reader else None) or {}).get("country") or {}
    except (ValueError, maxminddb.InvalidDatabaseError):
        logger.warning("Country lookup failed", exc_info=True)
        return None
    code, name = found.get("iso_code"), (found.get("names") or {}).get("en", "").strip()
    if not code or not name or code == "ZZ":
        return None
    name = name.removeprefix("The ")
    return Country(code, f"the {name}" if code in _WITH_THE or code == "NL" else name)


def place(ip: str | None) -> str:
    """Wording for "signed in from ...", empty when nothing is known."""
    found = country(ip)
    if found:
        return found.name
    address = _parse(ip)
    return LOCAL_PLACE if address is not None and not address.is_global else ""


def describe(ip: str | None) -> str:
    where = place(ip)
    label = "Local network" if where == LOCAL_PLACE else where.removeprefix("the ") or "Unknown"
    return f"{label} ({ip})" if ip else label
