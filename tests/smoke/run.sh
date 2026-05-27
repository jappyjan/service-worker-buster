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

echo
echo "All smoke tests passed."
