#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
FIXTURE_DIR="$(mktemp -d)"
NGINX_IMAGE="${NGINX_TEST_IMAGE:-nginx:1.28-alpine}"
CONTAINER_NAME="storefront-nginx-preview-test-$$-${RANDOM}"

cleanup() {
  docker stop --time 1 "$CONTAINER_NAME" >/dev/null 2>&1 || true
  rm -rf "$FIXTURE_DIR"
}

trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

cat >"$FIXTURE_DIR/nginx.conf" <<'EOF'
worker_processes 1;
error_log /dev/stderr warn;
pid /tmp/nginx.pid;
events {
  worker_connections 64;
}
http {
  include /etc/nginx/mime.types;
  access_log /dev/null;
  client_body_temp_path /tmp/client_body;
  proxy_temp_path /tmp/proxy;
  fastcgi_temp_path /tmp/fastcgi;
  uwsgi_temp_path /tmp/uwsgi;
  scgi_temp_path /tmp/scgi;
  include /etc/nginx/conf.d/*.conf;
}
EOF

cat >"$FIXTURE_DIR/upstream.conf" <<'EOF'
proxy_pass http://127.0.0.1:39023;
EOF

cat >"$FIXTURE_DIR/test-upstream.conf" <<'EOF'
server {
  listen 127.0.0.1:39023;
  server_name _;

  location / {
    default_type text/plain;
    add_header X-Test-Upstream "preview fixture" always;
    return 200 "preview fixture\n";
  }
}
EOF

docker run \
  --detach \
  --rm \
  --name "$CONTAINER_NAME" \
  --pull=never \
  --network none \
  --read-only \
  --tmpfs /tmp \
  --entrypoint nginx \
  --mount "type=bind,source=$ROOT_DIR/ops/nginx/yug-postel.ru.conf.example,target=/etc/nginx/conf.d/default.conf,readonly" \
  --mount "type=bind,source=$FIXTURE_DIR/upstream.conf,target=/etc/nginx/includes/eshop-storefront-upstream.conf,readonly" \
  --mount "type=bind,source=$FIXTURE_DIR/test-upstream.conf,target=/etc/nginx/conf.d/test-upstream.conf,readonly" \
  --mount "type=bind,source=$FIXTURE_DIR/nginx.conf,target=/etc/nginx/nginx.conf,readonly" \
  "$NGINX_IMAGE" -g 'daemon off;' >/dev/null

docker exec "$CONTAINER_NAME" nginx -t

ready=0
for _ in $(seq 1 50); do
  if docker exec "$CONTAINER_NAME" busybox wget -q -O /dev/null --header 'Host: yug-postel.ru' http://127.0.0.1/ >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.2
done
[ "$ready" -eq 1 ] || fail "nginx did not become ready"

fetch_headers() {
  local path="$1"
  docker exec "$CONTAINER_NAME" \
    busybox wget -S -O /dev/null \
    --header 'Host: yug-postel.ru' \
    "http://127.0.0.1$path" 2>&1
}

assert_preview_allowed() {
  local path="$1"
  local headers
  headers="$(fetch_headers "$path")"
  printf '%s\n' "$headers" | grep -qi 'content-security-policy:.*frame-ancestors https://cms\.yug-postel\.ru' \
    || fail "$path missing frame-ancestors https://cms.yug-postel.ru"
  if printf '%s\n' "$headers" | grep -qi 'x-frame-options'; then
    fail "$path unexpectedly has X-Frame-Options"
  fi
  local csp_count
  csp_count="$(printf '%s\n' "$headers" | grep -ci '^[[:space:]]*content-security-policy:' || true)"
  [ "$csp_count" -eq 1 ] || fail "$path expected exactly one CSP header, got $csp_count"
  printf '%s\n' "$headers" | grep -qi 'content-security-policy:.*img-src[^;]*https://cms\.yug-postel\.ru' \
    || fail "$path CSP img-src missing https://cms.yug-postel.ru"
}

assert_preview_denied() {
  local path="$1"
  local headers
  headers="$(fetch_headers "$path")"
  printf '%s\n' "$headers" | grep -qi "content-security-policy:.*frame-ancestors 'none'" \
    || fail "$path missing frame-ancestors 'none'"
  printf '%s\n' "$headers" | grep -qi 'x-frame-options: *DENY' \
    || fail "$path missing X-Frame-Options DENY"
  local csp_count
  csp_count="$(printf '%s\n' "$headers" | grep -ci '^[[:space:]]*content-security-policy:' || true)"
  [ "$csp_count" -eq 1 ] || fail "$path expected exactly one CSP header, got $csp_count"
}

assert_preview_allowed '/__cms-preview/view'
assert_preview_allowed '/__cms-preview/view?draft=1'

assert_preview_denied '/'
if ! fetch_headers / | grep -qi 'content-security-policy:.*img-src[^;]*https://cms[.]yug-postel[.]ru[ ;]'; then
  fail "public image policy does not allow the CMS origin"
fi
assert_preview_denied '/__cms-preview/media/id'
assert_preview_denied '/__cms-preview/accept'
assert_preview_denied '/__cms-preview/view-extra'
assert_preview_denied '/__cms-preview/VIEW'

echo "storefront nginx preview test passed"
