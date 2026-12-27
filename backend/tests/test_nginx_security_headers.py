import re
import subprocess
import sys
from pathlib import Path

from app.core.config import Settings
from app.core.nginx_headers import render

ROOT = Path(__file__).resolve().parents[2]
DOCKER = ROOT / "docker"
HEARTBEAT = ROOT / "frontend" / "src" / "features" / "status-pages" / "renderer" / "heartbeatScript.ts"


def _csp(conf: str) -> str:
    return re.search(r'add_header Content-Security-Policy "([^"]*)" always;', conf).group(1)


def _sources(csp: str, directive: str) -> set[str]:
    return set(csp.split(f"{directive} ", 1)[1].split(";", 1)[0].split())


def test_default_app_page_headers():
    conf = render(Settings())
    assert 'add_header X-Frame-Options "DENY" always;' in conf
    assert 'add_header X-Content-Type-Options "nosniff" always;' in conf
    assert 'add_header Referrer-Policy "strict-origin-when-cross-origin" always;' in conf
    csp = _csp(conf)
    assert "frame-ancestors 'none'" in csp
    assert "object-src 'none'" in csp
    assert "unsafe-inline" not in csp.split("script-src", 1)[1].split(";", 1)[0]


def test_app_csp_allows_the_status_page_heartbeat_hash():
    digest = re.search(r'HEARTBEAT_SCRIPT_CSP = "(sha256-[^"]+)"', HEARTBEAT.read_text()).group(1)
    script_src = _csp(render(Settings())).split("script-src", 1)[1].split(";", 1)[0]
    assert f"'{digest}'" in script_src


def test_app_csp_allows_the_locations_map():
    csp = _csp(render(Settings()))
    assert {"https://nominatim.openstreetmap.org"} <= _sources(csp, "connect-src")
    assert {"https://www.openstreetmap.org"} <= _sources(csp, "frame-src")


def test_custom_app_csp_is_used(monkeypatch):
    monkeypatch.setenv("SECURE_APP_CONTENT_SECURITY_POLICY", "default-src 'self'")
    assert _csp(render(Settings())) == "default-src 'self'"


def test_unsafe_header_value_is_dropped_not_fatal(monkeypatch, capsys):
    monkeypatch.setenv("SECURE_APP_CONTENT_SECURITY_POLICY", 'default-src "self"; $evil')
    conf = render(Settings())
    assert "Content-Security-Policy" not in conf
    assert 'add_header X-Frame-Options "DENY" always;' in conf
    assert "SECURE_APP_CONTENT_SECURITY_POLICY" in capsys.readouterr().err


def test_headers_disabled(monkeypatch):
    monkeypatch.setenv("SECURE_HEADERS_ENABLED", "false")
    assert render(Settings()) == ""


def test_module_runs_as_script():
    result = subprocess.run(
        [sys.executable, "-m", "app.core.nginx_headers"],
        cwd=ROOT / "backend", capture_output=True, text=True, check=True,
    )
    assert "Content-Security-Policy" in result.stdout


def test_template_and_entrypoint_include_the_headers():
    template = (DOCKER / "aio-nginx.conf.template").read_text()
    for location in ("location /assets/ {", "location / {"):
        block = template.split(location, 1)[1].split("}", 1)[0]
        assert "include /tmp/nginx-security-headers.conf;" in block
    api_block = template.split("location /api/ {", 1)[1].split("}", 1)[0]
    assert "nginx-security-headers" not in api_block
    script = (DOCKER / "aio-entrypoint.sh").read_text()
    assert "python3 -m app.core.nginx_headers) > /tmp/nginx-security-headers.conf" in script
