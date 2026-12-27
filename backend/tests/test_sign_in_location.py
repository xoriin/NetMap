"""New-country sign-in emails and the "Sign out this device" link in them."""
from datetime import timedelta

import pytest
from sqlalchemy import select

from app.api.v1 import auth as auth_api
from app.core.config import settings
from app.core.security import create_token
from app.models.audit_log import AuditLog
from app.models.known_device import KnownDevice, SignInCountry
from app.models.system_setting import SystemSetting
from app.models.user import User
from app.services import geo, notifications
from tests.test_new_device_alerts import _sign_in, _user, env  # noqa: F401

GERMANY, AUSTRALIA, HOME = "88.198.0.1", "1.1.1.1", "192.168.1.20"


@pytest.fixture()
def at(env, monkeypatch):  # noqa: F811
    browsers, db, sent = env
    monkeypatch.setattr(settings, "app_url", "http://testserver/")
    where = {"ip": HOME}
    monkeypatch.setattr(auth_api, "request_client_ip", lambda _request: where["ip"])

    def sign_in(browser, ip, name="alice"):
        where["ip"] = ip
        return _sign_in(browsers[browser], name)

    return sign_in, browsers, db, sent


def _token(notice):
    return notice["sign_out_link"].split("signout_token=")[1]


@pytest.mark.parametrize(("ip", "code", "name"), [
    (GERMANY, "DE", "Germany"), ("2a01:4f8::1", "DE", "Germany"), ("::ffff:88.198.0.1", "DE", "Germany"), ("8.8.8.8", "US", "the United States"),
])
def test_country_is_read_from_the_bundled_file(ip, code, name):
    assert geo.country(ip) == geo.Country(code, name)


@pytest.mark.parametrize("ip", [HOME, "127.0.0.1", "100.64.3.2", "fe80::1", "::1", "testclient", "", None])
def test_own_network_and_unreadable_addresses_have_no_country(ip):
    assert geo.country(ip) is None


def test_location_is_described_with_its_address():
    assert geo.describe(GERMANY) == "Germany (88.198.0.1)"
    assert geo.describe("8.8.8.8") == "United States (8.8.8.8)"
    assert geo.describe(HOME) == "Local network (192.168.1.20)"
    assert geo.describe(None) == "Unknown"


def test_a_missing_country_file_never_blocks_sign_in(at, monkeypatch, tmp_path):
    sign_in, _browsers, _db, sent = at
    _user(_db)
    monkeypatch.setattr(geo, "DATABASE", tmp_path / "missing.gz")
    geo._reader.cache_clear()
    try:
        sign_in("firefox", GERMANY)
        sign_in("safari", AUSTRALIA)
    finally:
        geo._reader.cache_clear()
    assert [n["location"] for n in sent] == ["Unknown (1.1.1.1)"]


def test_a_known_browser_in_a_new_country_is_emailed_once(at):
    sign_in, _browsers, db, sent = at
    _user(db)
    sign_in("firefox", AUSTRALIA)
    sign_in("firefox", AUSTRALIA)
    assert sent == []
    sign_in("firefox", GERMANY)
    assert len(sent) == 1
    assert sent[0]["place"] == "Germany" and sent[0]["new_device"] is False
    sign_in("firefox", GERMANY)
    sign_in("firefox", AUSTRALIA)
    sign_in("firefox", HOME)
    assert len(sent) == 1
    assert sorted(db.scalars(select(SignInCountry.country))) == ["AU", "DE"]
    assert db.scalar(select(AuditLog.detail).where(AuditLog.action == "auth.new_country_notice")) == "device=Firefox on Windows ip=88.198.0.1 country=DE"


def test_a_new_browser_in_a_new_country_sends_one_email(at):
    sign_in, _browsers, db, sent = at
    _user(db)
    sign_in("firefox", AUSTRALIA)
    sign_in("safari", GERMANY)
    assert [(n["new_device"], n["location"]) for n in sent] == [(True, "Germany (88.198.0.1)")]


def test_the_first_sign_in_from_outside_is_emailed_when_the_account_only_signed_in_at_home(at):
    sign_in, _browsers, db, sent = at
    _user(db)
    sign_in("firefox", HOME)
    assert sent == []
    sign_in("firefox", GERMANY)
    assert [n["place"] for n in sent] == ["Germany"]


def test_countries_from_before_the_upgrade_count_as_known(at):
    sign_in, _browsers, db, sent = at
    _user(db)
    sign_in("firefox", GERMANY)
    db.query(SignInCountry).delete()
    db.commit()
    sign_in("firefox", GERMANY)
    assert sent == []


def test_countries_are_remembered_per_account_and_while_emails_are_off(at):
    sign_in, _browsers, db, sent = at
    user, _ = _user(db)
    _user(db, "bob", email="bob@example.com")
    sign_in("firefox", HOME, "bob")
    user.new_device_alerts = False
    db.commit()
    sign_in("firefox", HOME)
    sign_in("firefox", GERMANY)
    assert sent == []
    user.new_device_alerts = True
    db.commit()
    sign_in("firefox", GERMANY)
    assert sent == []
    sign_in("firefox", GERMANY, "bob")
    assert [n["username"] for n in sent] == ["bob"]


def _me(client, access):
    return client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {access}"}).status_code


def _link(client, token, action=""):
    return client.post(f"/api/v1/auth/sign-in-notice{action}", json={"token": token})


def test_the_link_signs_out_only_that_device_and_forgets_it(at):
    sign_in, browsers, db, sent = at
    _user(db)
    mine = sign_in("firefox", AUSTRALIA).json()["access_token"]
    theirs = sign_in("safari", GERMANY).json()["access_token"]
    token = _token(sent[0])
    assert sent[0]["sign_out_link"].startswith("http://testserver?signout_token=")
    details = _link(browsers["firefox"], token)
    assert details.status_code == 200
    assert {k: details.json()[k] for k in ("device", "place", "active", "has_password")} == {"device": "Safari on iPhone", "place": "Germany", "active": True, "has_password": True}
    assert _me(browsers["safari"], theirs) == 200, "opening the page must not sign anything out"

    assert _link(browsers["firefox"], token, "/sign-out").status_code == 204
    assert _me(browsers["safari"], theirs) == 401
    assert browsers["safari"].post("/api/v1/auth/refresh", json={}).status_code == 401
    assert _me(browsers["firefox"], mine) == 200
    assert db.scalars(select(KnownDevice.label)).all() == ["Firefox on Windows"]
    assert db.scalar(select(AuditLog.target).where(AuditLog.action == "auth.device_signed_out_by_link")) == "user:alice"

    assert _link(browsers["firefox"], token).json()["active"] is False
    assert _link(browsers["firefox"], token, "/sign-out").status_code == 204
    assert len(db.scalars(select(AuditLog.id).where(AuditLog.action == "auth.device_signed_out_by_link")).all()) == 1
    sign_in("safari", GERMANY)
    assert len(sent) == 2, "a forgotten device is new again"


def test_the_link_works_without_being_signed_in_and_only_with_its_own_token(at):
    sign_in, browsers, db, sent = at
    user, _ = _user(db)
    sign_in("firefox", AUSTRALIA)
    theirs = sign_in("safari", GERMANY)
    browsers["firefox"].cookies.clear()
    claims = {"sid": "x", "device": "d", "place": "p"}
    for bad in ("nonsense", theirs.json()["access_token"], create_token(str(user.id), "device_signout", timedelta(seconds=-5), claims), _token(sent[0])[:-3] + "abc"):
        for action in ("", "/sign-out"):
            assert _link(browsers["firefox"], bad, action).status_code == 400
    assert _me(browsers["safari"], theirs.json()["access_token"]) == 200
    assert browsers["safari"].get("/api/v1/auth/me", headers={"Authorization": f"Bearer {_token(sent[0])}"}).status_code == 401
    assert _link(browsers["firefox"], _token(sent[0]), "/sign-out").status_code == 204


def test_changing_the_password_leaves_nothing_for_the_link_to_sign_out(at):
    sign_in, browsers, db, sent = at
    user, _ = _user(db)
    sign_in("firefox", AUSTRALIA)
    sign_in("safari", GERMANY)
    from app.services.auth import revoke_all_user_refresh_tokens
    revoke_all_user_refresh_tokens(db, user_id=user.id, reason="password_changed")
    db.commit()
    assert _link(browsers["firefox"], _token(sent[0])).json()["active"] is False


def _email(monkeypatch, **changes):
    from tests.app_helpers import memory_factory

    db = memory_factory()()
    db.add_all([SystemSetting(key="smtp_host", value="smtp.example"), SystemSetting(key="smtp_to", value="ops@example.com")])
    db.commit()
    out = {}
    monkeypatch.setattr(notifications, "_send_smtp", lambda body, smtp, **kwargs: out.update(body=body, smtp=smtp, **kwargs) or "ok")
    fields = dict(username="alice", display_name="Alice", email="alice@example.com", when="27 Dec 2026, 09:14 UTC", device="Chrome on Android",
                  location="Germany (88.198.0.1)", place="Germany", country_known=True, new_device=True, method="password and authentication code",
                  sign_out_link="https://netmap.example?signout_token=abc")
    notifications.new_device_sign_in_email(db, **{**fields, **changes})()
    from app.services.email_templates import build_email_message
    message = build_email_message(out["body"], out["smtp"], subject=out["subject"], from_addr="a@example.com", to_addr="b@example.com", content=out["content"])
    return out["subject"], out["body"], message.get_body(("html",)).get_content()


def test_email_follows_the_approved_layout(monkeypatch):
    subject, body, html = _email(monkeypatch)
    assert subject == "NetMap — New sign-in from Germany"
    opening = "A new device just signed in to your NetMap account from Germany."
    for text in (body, html):
        assert opening in text
        assert "https://netmap.example?signout_token=abc" in text
        assert "VPN" in text and text.count("DB-IP.com") == 1
    for label, value in (("Sign-in type", "Password and authentication code"), ("Device type", "Chrome on Android"), ("Location", "Germany (88.198.0.1)"), ("Time", "27 Dec 2026, 09:14 UTC")):
        assert f"{label}: {value}" in body
        assert f"{label}:</strong> {value}" in html
    assert html.count("signout_token=abc") == 2 and "Sign out this device" in html and "click here" in html
    assert "Profile" not in body


def test_email_wording_for_a_known_device_a_local_sign_in_and_no_app_url(monkeypatch):
    _s, body, _h = _email(monkeypatch, new_device=False, place="the United States")
    assert "Your NetMap account was just signed in to from the United States, a country it has not been used in before." in body
    subject, body, html = _email(monkeypatch, place="your local network", location="Local network (10.0.0.24)", country_known=False)
    assert subject == "NetMap — New sign-in to your account"
    assert "signed in to your NetMap account from your local network." in body and "VPN" not in body and "db-ip" not in html.lower()
    _s, body, html = _email(monkeypatch, sign_out_link="")
    assert "Sign out this device" not in html and "click here" not in html
    assert "change your password, which signs out every device" in body


def test_email_for_a_single_sign_on_account_does_not_mention_a_password(monkeypatch):
    for link in ("", "https://netmap.example?signout_token=abc"):
        _s, body, html = _email(monkeypatch, has_password=False, method="single sign-on", sign_out_link=link)
        assert "your password" not in body and "your password" not in html
        assert "single sign-on provider" in body


def test_values_in_the_email_are_escaped(monkeypatch):
    _s, _b, html = _email(monkeypatch, device="<img src=x>")
    assert "<img src=x>" not in html


def test_no_link_is_made_without_an_app_url(at, monkeypatch):
    sign_in, _browsers, db, sent = at
    monkeypatch.setattr(settings, "app_url", "")
    _user(db)
    sign_in("firefox", AUSTRALIA)
    sign_in("safari", GERMANY)
    assert sent[0]["sign_out_link"] == ""
    assert db.scalar(select(User.username)) == "alice"
