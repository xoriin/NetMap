FROM --platform=$BUILDPLATFORM node:22-alpine AS frontend-builder

WORKDIR /app
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci
COPY frontend ./
RUN npm run build

FROM python:3.12-slim AS runtime

ARG APP_VERSION=dev
ARG APP_CHANNEL=
ENV APP_VERSION=$APP_VERSION
ENV APP_CHANNEL=$APP_CHANNEL

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
ENV APP_ENV=production
ENV APP_PORT=8080
ENV DATA_DIR=/app/data
ENV DATABASE_URL=sqlite:////app/data/netmap.db
ENV SYSLOG_HOST=0.0.0.0
ENV SYSLOG_UDP_PORT=1514
ENV SYSLOG_TCP_PORT=1514

RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && apt-get install -y --no-install-recommends \
       bash \
       ca-certificates \
       gettext-base \
       iproute2 \
       iputils-ping \
       libcap2-bin \
       nginx \
       nmap \
       sudo \
       tini \
       traceroute \
       tzdata \
       util-linux \
  && rm -rf /var/lib/apt/lists/* \
  && setcap cap_net_raw+ep /bin/ping \
  && printf '%s\n' "netmap ALL=(root) NOPASSWD: /usr/bin/nmap" "netmap-legacy ALL=(root) NOPASSWD: /usr/bin/nmap" > /etc/sudoers.d/netmap-nmap \
  && chmod 440 /etc/sudoers.d/netmap-nmap

# Fixed 1000:1000 matches the documented PUID/PGID default, so the usual setup
# never rewrites /etc/passwd at startup and runs with a read-only root filesystem.
RUN addgroup --system --gid 1000 netmap && adduser --system --uid 1000 --ingroup netmap netmap
# Installs from before 1.8.2 ran as 100:101. Keep that identity as an account
# so existing data keeps its owner, and sudo/nmap work, without re-owning it.
RUN addgroup --system --gid 101 netmap-legacy \
  && adduser --system --uid 100 --ingroup netmap-legacy --no-create-home netmap-legacy \
  && test "$(id -u netmap):$(id -g netmap) $(id -u netmap-legacy):$(id -g netmap-legacy)" = "1000:1000 100:101"

WORKDIR /app

COPY backend/pyproject.toml .
RUN pip install --no-cache-dir --upgrade pip \
  && pip install --no-cache-dir \
       "fastapi>=0.115.0" \
       "uvicorn[standard]~=0.30.0" \
       "pydantic-settings~=2.4" \
       "sqlalchemy~=2.0" \
       "alembic~=1.13" \
       "mako>=1.4.2" \
       "argon2-cffi~=25.1" \
       "cryptography>=50.0.0" \
       "defusedxml~=0.7.1" \
       "pillow>=13.0.0" \
       "certifi>=2026.10.19" \
       "oauthlib>=4.0.1" \
       "PyJWT~=2.10" \
       "starlette>=1.3.1" \
       "dnspython>=2.9.2,<3" \
       "reportlab~=4.4" \
       "apprise~=1.9" \
       "httpx>=0.27.0" \
       "pyotp~=2.9" \
       "tinycss2~=1.4" \
       "maxminddb>=3.0.0" \
  && python -m pip uninstall -y pip setuptools

COPY backend/app ./app
COPY VERSION /app/VERSION
COPY CHANGELOG.md /app/CHANGELOG.md
COPY --from=frontend-builder /app/dist /usr/share/nginx/html
COPY docker/aio-nginx.conf.template /etc/netmap/aio-nginx.conf.template
COPY docker/aio-entrypoint.sh /usr/local/bin/netmap-aio-entrypoint
COPY docker/netmap-admin /usr/local/bin/netmap-admin

RUN mkdir -p /app/data /tmp/nginx \
  && chown -R netmap:netmap /app /tmp/nginx /usr/share/nginx/html \
  && setcap cap_net_bind_service+ep "$(readlink -f "$(command -v python3)")" \
  && chmod +x /usr/local/bin/netmap-aio-entrypoint \
  && chmod 0755 /usr/local/bin/netmap-admin \
  && mkdir -p /app/docker \
  && ln -sf /usr/local/bin/netmap-aio-entrypoint /app/docker/aio-entrypoint.sh \
  && test -x /usr/local/bin/netmap-aio-entrypoint \
  && test -x /app/docker/aio-entrypoint.sh \
  && test -f /etc/netmap/aio-nginx.conf.template \
  && setpriv --reuid=netmap --regid=netmap --init-groups true

EXPOSE 8080 1514/tcp 1514/udp
VOLUME ["/app/data"]

HEALTHCHECK --interval=20s --timeout=5s --retries=3 --start-period=5m \
  CMD sh -c 'python3 -c "import urllib.request; urllib.request.urlopen(\"http://127.0.0.1:${APP_PORT}/api/health\", timeout=5)"'

ENTRYPOINT ["tini", "--", "/usr/local/bin/netmap-aio-entrypoint"]
