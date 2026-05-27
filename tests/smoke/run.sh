#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
source tests/smoke/helpers.sh

trap cleanup EXIT

echo "==> Building image"
build_image

echo "==> Test: /healthz returns 200 OK"
start_container -e NEW_DOMAIN=https://example.com
assert_status "${BASE_URL}/healthz" "200" "healthz status"
assert_body_contains "${BASE_URL}/healthz" "OK" "healthz body"

echo "==> Test: /sw.js served correctly"
assert_status "${BASE_URL}/sw.js" "200" "sw.js status"
assert_header "${BASE_URL}/sw.js" "Content-Type" "application/javascript" "sw.js content-type"
assert_header "${BASE_URL}/sw.js" "Cache-Control" "no-store" "sw.js cache-control"
assert_header "${BASE_URL}/sw.js" "Service-Worker-Allowed" "/" "sw.js scope header"
assert_body_contains "${BASE_URL}/sw.js" "https://example.com" "sw.js env substitution"
assert_body_contains "${BASE_URL}/sw.js" "self.skipWaiting" "sw.js install handler"
assert_body_contains "${BASE_URL}/sw.js" "registration.unregister" "sw.js unregister call"

echo "==> Test: notice page served on arbitrary paths"
assert_status "${BASE_URL}/" "200" "root path status"
assert_status "${BASE_URL}/some/deep/path" "200" "deep path status"
assert_header "${BASE_URL}/some/deep/path" "Content-Type" "text/html" "notice content-type"
assert_body_contains "${BASE_URL}/" "This site has moved" "default notice title"
assert_body_contains "${BASE_URL}/" "https://example.com" "notice env substitution"
assert_body_contains "${BASE_URL}/" "__sw_buster" "notice sentinel constant"

echo "==> Test: env validation"
trap - EXIT  # We will re-set trap; tests below shut down the running container
cleanup

# Missing NEW_DOMAIN
assert_container_exits_nonzero "missing NEW_DOMAIN"

# Malformed NEW_DOMAIN
assert_container_exits_nonzero "malformed NEW_DOMAIN (no scheme)" -e NEW_DOMAIN=example.com
assert_container_exits_nonzero "malformed NEW_DOMAIN (path)" -e NEW_DOMAIN=https://example.com/foo

# Invalid SW_PATH
assert_container_exits_nonzero "SW_PATH without leading slash" -e NEW_DOMAIN=https://example.com -e SW_PATH=sw.js

# Invalid REDIRECT_MODE
assert_container_exits_nonzero "invalid REDIRECT_MODE" -e NEW_DOMAIN=https://example.com -e REDIRECT_MODE=foo

# Invalid PRESERVE_PATH
assert_container_exits_nonzero "invalid PRESERVE_PATH" -e NEW_DOMAIN=https://example.com -e PRESERVE_PATH=yes

trap cleanup EXIT

echo "==> Test: custom /custom/notice.html override"
CUSTOM_DIR="$(mktemp -d)"
echo '<!doctype html><html><body><h1 id="custom-marker">CUSTOM PAGE</h1></body></html>' > "${CUSTOM_DIR}/notice.html"
start_container -e NEW_DOMAIN=https://example.com -v "${CUSTOM_DIR}:/custom:ro"
assert_status "${BASE_URL}/anywhere" "200" "custom notice status"
assert_body_contains "${BASE_URL}/anywhere" "CUSTOM PAGE" "custom notice body"
assert_body_not_contains "${BASE_URL}/anywhere" "This site has moved" "default notice not used"
rm -rf "${CUSTOM_DIR}"

echo
echo "All smoke tests passed."
