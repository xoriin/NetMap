from __future__ import annotations

from urllib.parse import urlsplit

from starlette.datastructures import Headers
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.types import Receive, Scope, Send

_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
_HEALTH_PATH = "/api/health"


def _is_loopback_health_probe(scope: Scope) -> bool:
    if scope.get("type") != "http" or scope.get("path") != _HEALTH_PATH:
        return False

    host = Headers(scope=scope).get("host", "")
    if not host:
        return False
    try:
        hostname = urlsplit(f"//{host}").hostname
    except ValueError:
        return False
    return hostname in _LOOPBACK_HOSTS


class HealthCheckTrustedHostMiddleware(TrustedHostMiddleware):
    """Let loopback health probes pass while enforcing TRUSTED_HOSTS elsewhere."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if _is_loopback_health_probe(scope):
            await self.app(scope, receive, send)
            return
        await super().__call__(scope, receive, send)