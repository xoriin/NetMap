import pytest
from pydantic import ValidationError

from app.api.v1.ipam import create_external_addresses, list_external_addresses
from app.models.external_ip import ExternalIpAddress
from app.schemas.ipam import ExternalIpAddressCreate, ExternalIpAddressUpdate
from tests.test_external_ipam import _session, _writer


@pytest.mark.parametrize(
    "url",
    [
        "javascript:alert(document.domain)",
        " JavaScript:alert(1)",
        "java\tscript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)",
        "//evil.example/x",
        "https://",
        "ftp://files.example.com/",
    ],
)
def test_unsafe_urls_are_rejected(url):
    with pytest.raises(ValidationError):
        ExternalIpAddressCreate(ip_address="203.0.113.5", url=url)
    with pytest.raises(ValidationError):
        ExternalIpAddressUpdate(url=url)


@pytest.mark.parametrize("url", ["https://portal.example.com/ip/5", "http://10.0.0.1:8080/", "HTTPS://Example.com"])
def test_http_urls_are_accepted(url):
    assert ExternalIpAddressCreate(ip_address="203.0.113.5", url=url).url == url


def test_blank_url_becomes_none():
    assert ExternalIpAddressCreate(ip_address="203.0.113.5", url="  ").url is None
    assert ExternalIpAddressUpdate(url="").url is None


def test_stored_unsafe_url_is_not_returned():
    session = _session()
    session.add(ExternalIpAddress(ip_address="203.0.113.9", status="in_use", url="javascript:alert(1)"))
    session.add(ExternalIpAddress(ip_address="203.0.113.10", status="in_use", url="https://ok.example/"))
    session.commit()
    listed = {row.ip_address: row.url for row in list_external_addresses(db=session, user=_writer(), status=None, location_id=None)}
    assert listed == {"203.0.113.9": None, "203.0.113.10": "https://ok.example/"}


def test_create_keeps_a_safe_url():
    session = _session()
    created = create_external_addresses(
        ExternalIpAddressCreate(ip_address="203.0.113.11", url="https://ok.example/"), db=session, user=_writer()
    )
    assert created[0].url == "https://ok.example/"
