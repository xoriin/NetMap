"""Port 465 speaks TLS from the first byte; other ports start plain and upgrade with STARTTLS."""
import pytest

from app.services import notifications


@pytest.fixture()
def used(monkeypatch):
    calls: list = []

    def server(name):
        class Fake:
            def __init__(self, host, port, timeout=None, context=None):
                calls.append((name, port, context is not None))

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return None

            def ehlo(self):
                pass

            def starttls(self, context=None):
                calls.append("starttls")

            def login(self, *_args):
                calls.append("login")

            def send_message(self, _message):
                calls.append("sent")

        return Fake

    monkeypatch.setattr(notifications.smtplib, "SMTP", server("plain"))
    monkeypatch.setattr(notifications.smtplib, "SMTP_SSL", server("tls"))
    monkeypatch.setattr(notifications, "_validate_smtp_host", lambda _host: None)
    return calls


@pytest.mark.parametrize(("port", "tls", "expected"), [
    ("465", "true", [("tls", 465, True), "login", "sent"]),
    ("465", "false", [("tls", 465, True), "login", "sent"]),
    ("587", "true", [("plain", 587, False), "starttls", "login", "sent"]),
    ("25", "false", [("plain", 25, False), "login", "sent"]),
])
def test_encryption_follows_the_port(used, port, tls, expected):
    settings = {"smtp_host": "mail.example.com", "smtp_port": port, "smtp_tls": tls, "smtp_to": "a@example.com", "smtp_user": "u", "smtp_password": "p"}
    assert notifications._send_smtp("Hello", settings) == "ok"
    assert used == expected


@pytest.mark.parametrize("message, subject, body", [
    ("NetMap Alert\n\n⚠️ nas (10.0.0.2) is now OFFLINE", "⚠️ nas (10.0.0.2) is now OFFLINE", ()),
    ("[TEST] Home Lab Alert\n\n✅ nas (10.0.0.2) is back ONLINE", "[TEST] ✅ nas (10.0.0.2) is back ONLINE", ()),
    ("NetMap Alert\n\n📅 1 IP reservation(s) expiring soon:\n• printer", "📅 1 IP reservation(s) expiring soon", ("• printer",)),
    ("NetMap Alert", "NetMap Alert", ()),
    ("", "Notification", ()),
])
def test_alert_emails_are_titled_with_what_happened(message, subject, body):
    from app.services.email_templates import split_headline

    assert split_headline(message) == (subject, body)
    assert notifications._alert_subject(message) == subject


def test_a_long_alert_title_is_shortened():
    assert len(notifications._alert_subject("x" * 500)) == 150
