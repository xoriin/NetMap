"""Write the nginx include that adds security headers to the app page and its assets."""

from __future__ import annotations

import sys

FALLBACK = (
    'add_header X-Content-Type-Options "nosniff" always;\n'
    'add_header X-Frame-Options "DENY" always;\n'
)


def _header_value(name: str, value: str) -> str | None:
    value = " ".join(value.split())
    if not value or any(ch in value for ch in '"$\\{}'):
        print(f"netmap: WARNING: ignoring {name} for the app page: empty or contains \" $ \\ {{ }}", file=sys.stderr)
        return None
    return value


def render(settings) -> str:
    if not settings.secure_headers_enabled:
        return ""
    lines = [
        'add_header X-Content-Type-Options "nosniff" always;',
        'add_header X-Frame-Options "DENY" always;',
    ]
    for header, name, value in (
        ("Content-Security-Policy", "SECURE_APP_CONTENT_SECURITY_POLICY", settings.secure_app_content_security_policy),
        ("Referrer-Policy", "SECURE_REFERRER_POLICY", settings.secure_referrer_policy),
        ("Permissions-Policy", "SECURE_PERMISSIONS_POLICY", settings.secure_permissions_policy),
    ):
        safe = _header_value(name, value)
        if safe is not None:
            lines.append(f'add_header {header} "{safe}" always;')
    return "\n".join(lines) + "\n"


def main() -> int:
    try:
        from app.core.config import settings

        sys.stdout.write(render(settings))
    except Exception as exc:  # noqa: BLE001
        print(f"netmap: WARNING: could not read security header settings ({exc}); using minimal headers", file=sys.stderr)
        sys.stdout.write(FALLBACK)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
