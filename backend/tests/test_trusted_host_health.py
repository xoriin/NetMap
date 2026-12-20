from fastapi.testclient import TestClient
import pytest

from app.core.config import settings
from app.main import create_app


@pytest.fixture
def strict_host_client(monkeypatch):
    monkeypatch.setattr(settings, "trusted_hosts", ["netmap.example.com"])
    app = create_app()
    return TestClient(app, base_url="http://127.0.0.1:8080")


@pytest.mark.parametrize("host", ["127.0.0.1:8080", "localhost:8080", "[::1]:8080"])
def test_loopback_health_probe_succeeds_with_strict_trusted_hosts(strict_host_client, host):
    response = strict_host_client.get("/api/health", headers={"Host": host})

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_health_probe_does_not_allow_non_loopback_hosts(strict_host_client):
    response = strict_host_client.get("/api/health", headers={"Host": "evil.example.com"})

    assert response.status_code == 400


def test_loopback_host_still_requires_trusted_host_on_other_routes(strict_host_client):
    response = strict_host_client.get("/api/v1/health", headers={"Host": "127.0.0.1:8080"})

    assert response.status_code == 400