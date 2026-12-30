"""A response that never ends must not hold up the other device checks (#74)."""

import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from app.services.monitoring import port_checker
from app.services.monitoring.port_checker import check_port, check_url


@pytest.fixture
def drip_server():
    stop = threading.Event()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            self.send_response(200)
            if self.path == "/headers":
                self.flush_headers()
            else:
                self.end_headers()
            chunks = 3 if self.path == "/slow" else 200
            try:
                for _ in range(chunks):
                    if stop.wait(0.05):
                        return
                    self.wfile.write(b"X-Smoke: still running\r\n" if self.path == "/headers" else b".")
                    self.wfile.flush()
            except OSError:
                pass

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server.server_address[1]
    stop.set()
    server.shutdown()
    server.server_close()


def test_device_check_gives_up_on_an_endless_response(drip_server, monkeypatch):
    monkeypatch.setattr(port_checker, "MIN_RESPONSE_SECONDS", 0.5, raising=False)
    started = time.monotonic()
    result = check_port("127.0.0.1", drip_server, 0.3, protocol="http")
    assert time.monotonic() - started < 3
    assert result.open is False
    assert "did not finish" in result.error


def test_longer_timeout_extends_the_response_limit(drip_server, monkeypatch):
    monkeypatch.setattr(port_checker, "MIN_RESPONSE_SECONDS", 0.1, raising=False)
    result = check_url(f"http://127.0.0.1:{drip_server}/slow", 2)
    assert result.open is True


def test_slow_response_that_finishes_still_passes(drip_server):
    result = check_url(f"http://127.0.0.1:{drip_server}/slow", 0.1)
    assert result.open is True
    assert result.response_size_bytes == 3


def test_whole_request_deadline_includes_response_headers(drip_server, monkeypatch):
    monkeypatch.setattr(port_checker, "MIN_RESPONSE_SECONDS", 0.5)
    started = time.monotonic()
    result = check_url(f"http://127.0.0.1:{drip_server}/headers", 0.3)
    assert time.monotonic() - started < 3
    assert not result.open
    assert "did not finish" in result.error
