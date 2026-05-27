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

echo
echo "All smoke tests passed."
