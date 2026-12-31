#!/usr/bin/env python3
"""Boot real AIO images on disposable storage before publishing them (stdlib only)."""
from __future__ import annotations

import argparse
import base64
from contextlib import contextmanager
import json
from pathlib import Path
import secrets
import subprocess
import time
import uuid


def docker(*args: str, check: bool = True) -> str:
    result = subprocess.run(["docker", *args], capture_output=True, text=True, timeout=180)
    if check and result.returncode:
        raise RuntimeError(f"docker {args[0]} failed: {result.stderr.strip()}")
    return (result.stdout + (result.stderr if args[0] == "logs" else "")).strip()


def execute(container: str, code: str) -> str:
    return docker("exec", container, "python3", "-c", code)


def wait_ready(container: str, timeout: float = 180) -> None:
    deadline = time.monotonic() + timeout
    last_error = ""
    while time.monotonic() < deadline:
        state = json.loads(docker("inspect", "--format", "{{json .State}}", container))
        if not state["Running"]:
            raise RuntimeError(f"container exited ({state['ExitCode']}):\n{docker('logs', '--tail', '60', container)}")
        try:
            execute(container, "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/health', timeout=3)")
            return
        except RuntimeError as error:
            last_error = str(error)
            time.sleep(1)
    raise RuntimeError(f"API did not become healthy: {last_error}\n{docker('logs', '--tail', '60', container)}")


@contextmanager
def volume():
    name = "netmap-upgrade-smoke-" + uuid.uuid4().hex
    docker("volume", "create", name)
    try:
        yield name
    finally:
        # Only the unique volume created by this invocation is removed.
        docker("volume", "rm", name)


@contextmanager
def running(image: str, storage: str, environment: dict[str, str], platform: str, network: str | None = None):
    name = "netmap-image-smoke-" + uuid.uuid4().hex
    arguments = ["run", "--detach", "--name", name, "--platform", platform,
                 "--mount", f"type=volume,src={storage},dst=/app/data"]
    if network:
        arguments.extend(["--network", network])
    for key, value in environment.items():
        arguments.extend(["--env", f"{key}={value}"])
    # No host ports, host network, live storage or restart policy.
    try:
        docker(*arguments, image)
        wait_ready(name)
        yield name
    finally:
        docker("rm", "--force", "--volumes", name, check=False)


def scenarios() -> list[tuple[str, dict[str, str], bool, int]]:
    return [
        ("fresh-http", {"APP_URL": "http://smoke.invalid"}, False, 0),
        ("https-flags-unset", {"APP_URL": "https://smoke.invalid"}, True, 1),
        ("https-legacy-false", {"APP_URL": "https://smoke.invalid", "AUTH_COOKIE_SECURE": "false",
                               "SECURE_HSTS_ENABLED": "false"}, False, 2),
        ("https-headers-disabled", {"APP_URL": "https://smoke.invalid", "SECURE_HEADERS_ENABLED": "false",
                                   "SECURE_HSTS_ENABLED": "true"}, True, 1),
        ("https-compliant", {"APP_URL": "https://smoke.invalid", "AUTH_COOKIE_SECURE": "true",
                             "SECURE_HSTS_ENABLED": "true"}, True, 0),
    ]


def verify_security(container: str, secure: bool, warning_count: int) -> None:
    result = json.loads(execute(container, """
import json
from app.core.config import settings
from app.core.runtime_security import https_security_warnings
from app.api.v1.auth import _set_auth_cookies
from fastapi import Response
response = Response()
_set_auth_cookies(response, 'smoke-access', 'smoke-refresh')
print(json.dumps({'secure': settings.auth_cookies_secure,
                  'warnings': https_security_warnings(),
                  'cookies': response.headers.getlist('set-cookie')}))
"""))
    if result["secure"] != secure or len(result["warnings"]) != warning_count:
        raise RuntimeError(f"unexpected runtime security configuration: {result}")
    if not result["cookies"] or any(("; secure" in cookie.lower()) != secure for cookie in result["cookies"]):
        raise RuntimeError("effective Secure cookie flags do not match the configuration")
    logs = docker("logs", container)
    if any(warning not in logs for warning in result["warnings"]):
        raise RuntimeError("a runtime warning was not emitted at startup")
    # Catch post-readiness exits rather than accepting a momentary health response.
    time.sleep(3)
    wait_ready(container, timeout=15)


def seed(container: str, marker: str) -> list[str]:
    return json.loads(execute(container, f"""
import json, sqlite3
from datetime import datetime, timezone
from app.core.security import hash_password
db = sqlite3.connect('/app/data/netmap.db')
now = datetime.now(timezone.utc).isoformat()
# Use the released database schema, not a current-only ORM initialization helper.
values = dict(username='image_smoke_user', password_hash=hash_password({marker!r}),
              role='SuperAdmin', is_active=0, created_at=now, updated_at=now,
              entity_colors_enabled=1)
columns = [row[1] for row in db.execute('PRAGMA table_info(users)') if row[1] in values]
db.execute('INSERT INTO users (' + ','.join(columns) + ') VALUES (' + ','.join('?' for _ in columns) + ')',
           [values[column] for column in columns])
db.execute('INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)',
           ('image_smoke_preservation', {marker!r}, datetime.now(timezone.utc).isoformat()))
db.commit()
print(json.dumps([row[0] for row in db.execute('SELECT name FROM schema_migrations ORDER BY name')]))
"""))


def verify_upgrade(container: str, marker: str, old_migrations: list[str]) -> None:
    result = json.loads(execute(container, """
import json, sqlite3
db = sqlite3.connect('/app/data/netmap.db')
print(json.dumps({'integrity': db.execute('PRAGMA integrity_check').fetchone()[0],
 'marker': db.execute("SELECT value FROM system_settings WHERE key='image_smoke_preservation'").fetchone()[0],
 'user': db.execute("SELECT username, role, is_active FROM users WHERE username='image_smoke_user'").fetchone(),
 'migrations': [row[0] for row in db.execute('SELECT name FROM schema_migrations ORDER BY name')]}))
"""))
    if result["integrity"] != "ok" or result["marker"] != marker:
        raise RuntimeError("upgrade corrupted or lost persisted data")
    if result["user"] != ["image_smoke_user", "SuperAdmin", 0]:
        raise RuntimeError("upgrade lost or changed the existing user")
    if not set(old_migrations).issubset(result["migrations"]):
        raise RuntimeError("upgrade lost migration history")
    # Compare against the actual candidate registry, not a stale hard-coded high-water mark.
    expected = json.loads(execute(container, r"""
import json, re
from pathlib import Path
print(json.dumps(re.findall(r'_run_migration\(conn, inspector, "([^"]+)"', Path('app/db/session.py').read_text())))
"""))
    if not expected or not set(expected).issubset(result["migrations"]):
        raise RuntimeError("candidate did not record all registered migrations")


@contextmanager
def monitoring_peer(image: str, platform: str):
    network = "netmap-monitoring-smoke-" + uuid.uuid4().hex
    name = network + "-peer"
    docker("network", "create", "--internal", network)
    try:
        fixture = Path(__file__).with_name("monitoring-smoke-fixture.py").read_text()
        docker("run", "--detach", "--name", name, "--platform", platform, "--network", network,
               "--entrypoint", "python3", image, "-u", "-c", fixture)
        address = docker("inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", name)
        wait_for("monitoring peer", lambda: execute(name, """
import urllib.request
print(urllib.request.urlopen('http://127.0.0.1:8081/', timeout=2).status)
""") == "200", timeout=20)
        yield network, name, address
    finally:
        docker("rm", "--force", "--volumes", name, check=False)
        docker("network", "rm", network)


def wait_for(description, condition, *, timeout):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            if value := condition():
                return value
        except RuntimeError as error:
            last_error = error
        time.sleep(0.5)
    raise RuntimeError(f"Timed out waiting for {description}: {last_error or 'condition never became true'}")


def seed_monitoring(image: str, storage: str, address: str, platform: str) -> None:
    # The released image writes its own schema on the stopped app's volume.
    docker("run", "--rm", "--network", "none", "--platform", platform,
           "--mount", f"type=volume,src={storage},dst=/app/data",
           "--user", "1000:1000", "--entrypoint", "python3", image, "-c", f"""
import json
from datetime import datetime, timedelta, timezone
from app.db.session import SessionLocal, import_all_models
from app.models.device import Device
from app.models.monitor import Monitor, MonitorCheckHistory
from app.models.monitor_history import DeviceMonitorHistory
from app.models.port_target import DevicePortTarget
from app.models.status_page import StatusPage, StatusPageGroup, StatusPageItem
from app.models.system_setting import SystemSetting

import_all_models()
now = datetime.now(timezone.utc)
earlier = now - timedelta(seconds=37)
delayed = now - timedelta(seconds=52)
address = {address!r}
with SessionLocal() as db:
    for key, value in {{
        'monitor_interval_seconds': '30', 'smtp_host': address, 'smtp_port': '2525',
        'smtp_tls': 'false', 'smtp_from': 'netmap@smoke.invalid', 'smtp_to': 'operator@smoke.invalid',
    }}.items():
        db.merge(SystemSetting(key=key, value=value))
    device = Device(ip_address=address, status='online', monitor_status='online', last_monitored_at=earlier)
    page = StatusPage(slug='upgrade-monitoring', name='Upgrade monitoring')
    endpoint = Monitor(name='Healthy endpoint', url=f'http://{{address}}:8081/', check_interval_seconds=30,
                       last_checked_at=earlier, last_status='online')
    slow_endpoint = Monitor(name='Delayed endpoint', url=f'http://{{address}}:8081/slow-endpoint',
                            check_interval_seconds=30, last_checked_at=delayed, last_status='online')
    db.add_all([device, page, endpoint, slow_endpoint])
    db.flush()
    group = StatusPageGroup(page_id=page.id, name='NetMap checks')
    healthy = DevicePortTarget(device_id=device.id, port=8081, label='Healthy service', check_type='http', http_path='/')
    slow = DevicePortTarget(device_id=device.id, port=8081, label='Slow headers', check_type='http', http_path='/slow-headers')
    db.add_all([group, healthy, slow])
    db.flush()
    items = (
        ('Healthy IP', 'device', device.id, None, None),
        ('Healthy service', 'service_check', device.id, healthy.id, None),
        ('Slow headers', 'service_check', device.id, slow.id, None),
        ('Healthy endpoint', 'monitor', None, None, endpoint.id),
        ('Delayed endpoint', 'monitor', None, None, slow_endpoint.id),
    )
    db.add_all(StatusPageItem(page_id=page.id, group_id=group.id, display_name=name, kind=kind,
                             device_id=device_id, port_target_id=port_id, monitor_id=monitor_id)
               for name, kind, device_id, port_id, monitor_id in items)
    db.add(DeviceMonitorHistory(device_id=device.id, checked_at=earlier, status='online', is_healthy=True,
                               rtt_ms=1.0, port_results=json.dumps([
                                   {{'target_id': healthy.id, 'open': True}},
                                   {{'target_id': slow.id, 'open': True}},
                               ])))
    db.add_all(MonitorCheckHistory(monitor_id=monitor.id, checked_at=at, status='online', response_time_ms=1.0)
               for monitor, at in ((endpoint, earlier), (slow_endpoint, delayed)))
    db.commit()
""")


def monitoring_snapshot(container: str) -> dict:
    return json.loads(execute(container, """
import json, sqlite3, urllib.request
from urllib.error import HTTPError
url = 'http://127.0.0.1:8080/api/v1/public/status-pages/upgrade-monitoring'
try:
    with urllib.request.urlopen(url, timeout=3) as response:
        page = json.load(response)
except HTTPError as error:
    if error.code != 503:
        raise
    print('{}')
else:
    with sqlite3.connect('/app/data/netmap.db') as db:
        device_samples = db.execute('SELECT count(*) FROM device_monitor_history').fetchone()[0]
        monitor_samples = db.execute(
            "SELECT count(*) FROM monitor_check_history h JOIN monitors m ON h.monitor_id=m.id WHERE m.name='Healthy endpoint'"
        ).fetchone()[0]
        services = [entry for (raw,) in db.execute('SELECT port_results FROM device_monitor_history') for entry in json.loads(raw)]
        service_samples = sum(entry.get('label') == 'Healthy service' for entry in services)
    print(json.dumps({
        'label': page['summary']['label'],
        'states': {item['name']: item['state'] for group in page['groups'] for item in group['items']},
        'samples': [device_samples, service_samples, monitor_samples],
    }))
"""))


def verify_monitoring_upgrade(image: str, previous: str, environment: dict[str, str], platform: str) -> None:
    healthy = ("Healthy IP", "Healthy service", "Healthy endpoint")
    with monitoring_peer(image, platform) as (network, peer, address), volume() as storage:
        config = environment | {"APP_URL": "http://smoke.invalid"}
        with running(previous, storage, config, platform, network):
            pass
        seed_monitoring(previous, storage, address, platform)
        execute(peer, "from pathlib import Path; Path('/tmp/monitoring-smoke-armed').touch()")
        with running(image, storage, config, platform, network) as candidate:
            def updated_while_stuck():
                snapshot = monitoring_snapshot(candidate)
                if not snapshot or not all(n >= minimum for n, minimum in zip(snapshot["samples"], (2, 1, 2), strict=True)):
                    return None
                logs = docker("logs", peer)
                if "started /slow-headers" not in logs or "started /slow-endpoint" not in logs:
                    return None
                if "closed /slow-headers" in logs or "closed /slow-endpoint" in logs:
                    raise ValueError("Healthy observations only advanced after a stalled connection closed")
                return snapshot if all(snapshot["states"].get(name) == "operational" for name in healthy) else None

            try:
                initial = wait_for("fresh public results while both requests are still stuck", updated_while_stuck, timeout=20)
            except (RuntimeError, ValueError) as error:
                raise RuntimeError(
                    f"{error}\nLast public snapshot: {monitoring_snapshot(candidate)}\n"
                    f"Fixture log:\n{docker('logs', '--tail', '20', peer)}\n"
                    f"NetMap log:\n" + "\n".join(
                        line for line in docker("logs", candidate).splitlines()
                        if "GET /" not in line and "POST /" not in line
                    )
                ) from error

            def delayed_status():
                snapshot = monitoring_snapshot(candidate)
                return snapshot and snapshot["states"].get("Delayed endpoint") == "unknown" and (
                    "Monitoring updates delayed" in snapshot["label"]
                    and all(snapshot["states"].get(name) == "operational" for name in healthy)
                )

            wait_for("public monitoring-delay warning beside healthy items", delayed_status, timeout=20)
            if execute(peer, "from pathlib import Path; print(Path('/tmp/monitoring-smoke-email').exists())") != "False":
                raise RuntimeError("A short monitoring delay sent an email")
            execute(candidate, """
import app.main
from app.services.monitoring.loop_health import LateItem, _email_operators
assert _email_operators([], [LateItem('Delayed endpoint', 'Upgrade monitoring', None)])
""")
            wait_for("SMTP monitoring warning", lambda: "Checks have stopped for Delayed endpoint" in execute(peer, """
from email import policy
from email.parser import BytesParser
from pathlib import Path
path = Path('/tmp/monitoring-smoke-email')
print(BytesParser(policy=policy.default).parsebytes(path.read_bytes())['subject'] if path.exists() else '')
"""), timeout=20)
            wait_for("both stalled HTTP connections to close", lambda: all(
                f"closed {path}" in docker("logs", peer) for path in ("/slow-headers", "/slow-endpoint")
            ), timeout=32)
            stalled = monitoring_snapshot(candidate)
            if not all(stalled["states"].get(name) == "operational" for name in healthy):
                raise RuntimeError(f"Healthy public states went stale: {stalled}")
            if stalled["states"].get("Slow headers") != "down":
                wait_for("resolved timeout reflected as down", lambda: monitoring_snapshot(candidate).get(
                    "states", {}).get("Slow headers") == "down", timeout=8)
            execute(peer, "from pathlib import Path; Path('/tmp/monitoring-smoke-armed').unlink()")

            def recovered():
                snapshot = monitoring_snapshot(candidate)
                return snapshot and len(snapshot["states"]) == 5 and set(snapshot["states"].values()) == {"operational"} and all(
                    n > before for n, before in zip(snapshot["samples"], initial["samples"], strict=True)
                )

            wait_for("public page to recover and all healthy histories to advance again", recovered, timeout=55)
    print(f"PASS {platform}: public status upgrade, stuck probes, timeout, delay warning, email and recovery", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image")
    parser.add_argument("--previous-image", required=True, help="Previously published stable image (normally :latest)")
    parser.add_argument("--platform", default="linux/amd64")
    parser.add_argument("--local-previous-image", action="store_true", help="Use an already available baseline image")
    args = parser.parse_args()
    environment = {"APP_ENV": "production", "APP_PORT": "8080",
                   "SECRET_KEY": secrets.token_urlsafe(48),
                   "MASTER_KEY": base64.urlsafe_b64encode(secrets.token_bytes(32)).decode(),
                   "TRUSTED_HOSTS": '["127.0.0.1","localhost","smoke.invalid"]'}
    for label, settings, secure, warnings in scenarios():
        with volume() as storage, running(args.image, storage, environment | settings, args.platform) as container:
            verify_security(container, secure, warnings)
        print(f"PASS {args.platform}: {label}", flush=True)
    if not args.local_previous_image:
        docker("pull", "--platform", args.platform, args.previous_image)
    print(f"Upgrade baseline: {docker('image', 'inspect', '--format', '{{json .RepoDigests}}', args.previous_image)}", flush=True)
    legacy = environment | {"APP_URL": "https://smoke.invalid", "AUTH_COOKIE_SECURE": "false", "SECURE_HSTS_ENABLED": "false"}
    marker = secrets.token_hex(16)
    with volume() as storage:
        with running(args.previous_image, storage, legacy, args.platform) as previous:
            old_migrations = seed(previous, marker)
        with running(args.image, storage, legacy, args.platform) as candidate:
            verify_security(candidate, False, 2)
            verify_upgrade(candidate, marker, old_migrations)
        # Restart tests migration idempotence against the already upgraded database.
        with running(args.image, storage, legacy, args.platform) as candidate:
            verify_upgrade(candidate, marker, old_migrations)
    print(f"PASS {args.platform}: stable-image upgrade, preserved data, integrity and restart", flush=True)
    verify_monitoring_upgrade(args.image, args.previous_image, environment, args.platform)


if __name__ == "__main__":
    main()
