#!/bin/bash
# Helpers for smoke tests. Sourced by run.sh.

IMAGE_TAG="sw-buster:smoke"
CONTAINER_NAME="sw-buster-smoke"
PORT="18080"
BASE_URL="http://127.0.0.1:${PORT}"

fail() {
  echo "FAIL: $1" >&2
  cleanup
  exit 1
}

pass() {
  echo "PASS: $1"
}

cleanup() {
  docker rm -f "${CONTAINER_NAME}" >/dev/null 2>&1 || true
}

build_image() {
  docker build -t "${IMAGE_TAG}" -f docker/Dockerfile . >/dev/null || fail "image build failed"
}

start_container() {
  # Args: extra docker run flags then env vars
  cleanup
  docker run -d --name "${CONTAINER_NAME}" -p "${PORT}:80" "$@" "${IMAGE_TAG}" >/dev/null \
    || fail "container failed to start"
  # Wait up to 10s for /healthz
  for i in $(seq 1 20); do
    if curl -sf "${BASE_URL}/healthz" >/dev/null 2>&1; then return 0; fi
    sleep 0.5
  done
  docker logs "${CONTAINER_NAME}" >&2
  fail "container did not become healthy within 10s"
}

assert_status() {
  local url="$1" expected="$2" label="$3"
  local actual
  actual="$(curl -s -o /dev/null -w "%{http_code}" "${url}")"
  [ "${actual}" = "${expected}" ] || fail "${label}: expected status ${expected}, got ${actual}"
  pass "${label}: status ${expected}"
}

assert_header() {
  local url="$1" header="$2" expected="$3" label="$4"
  local actual
  actual="$(curl -sI "${url}" | tr -d '\r' | awk -F': ' -v h="${header}" 'tolower($1)==tolower(h){print $2; exit}')"
  case "${actual}" in
    *"${expected}"*) pass "${label}: ${header} contains '${expected}'" ;;
    *) fail "${label}: ${header} expected to contain '${expected}', got '${actual}'" ;;
  esac
}

assert_body_contains() {
  local url="$1" expected="$2" label="$3"
  local body
  body="$(curl -s "${url}")"
  case "${body}" in
    *"${expected}"*) pass "${label}: body contains '${expected}'" ;;
    *) fail "${label}: body did not contain '${expected}'" ;;
  esac
}

assert_body_not_contains() {
  local url="$1" forbidden="$2" label="$3"
  local body
  body="$(curl -s "${url}")"
  case "${body}" in
    *"${forbidden}"*) fail "${label}: body contained forbidden '${forbidden}'" ;;
    *) pass "${label}: body does not contain '${forbidden}'" ;;
  esac
}

assert_container_exits_nonzero() {
  local label="$1"
  shift
  cleanup
  # Run synchronously, capture exit
  if docker run --rm "$@" "${IMAGE_TAG}" >/dev/null 2>/dev/null; then
    fail "${label}: container started but should have failed"
  else
    pass "${label}: container exited non-zero as expected"
  fi
}
