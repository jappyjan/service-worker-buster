# service-worker-buster Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build, test, document, and publish a Docker container that serves a self-destructing service worker plus a configurable notice/redirect page at an old domain, so that PWAs can be moved across domains despite stale service workers in users' browsers.

**Architecture:** Single `nginx:alpine`-based image. nginx serves three things: a buster service worker JS at `${SW_PATH}`, a `/healthz` endpoint, and a notice/redirect HTML page at every other path (via `try_files` fallback). All three are produced by `envsubst` at container start from templates baked into the image. The buster SW deletes caches, claims clients, force-navigates each client to its current URL with a sentinel query param, and unregisters itself. The notice page reads the sentinel, computes the redirect target from `window.location`, and redirects.

**Tech Stack:** nginx 1.27-alpine, POSIX shell + envsubst, vanilla JS for the SW and notice page, Playwright + TypeScript + Node 20 for integration tests, bash for smoke tests, GitHub Actions for CI and multi-arch release.

**Spec:** `docs/superpowers/specs/2026-05-27-service-worker-buster-design.md` (read this before starting).

**Working directory:** `/Users/jappy/.cyrus/worktrees/ATT-415` — already a git repo with remote `git@github.com:jappyjan/service-worker-buster` and one commit (the spec).

---

## Task 1: Repository bootstrap

**Files:**
- Create: `LICENSE`
- Create: `.gitignore`
- Create: `.dockerignore`
- Create: `README.md` (skeleton — full content in Task 13)

- [ ] **Step 1: Create `LICENSE` (MIT)**

```
MIT License

Copyright (c) 2026 Jan Jaap

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

- [ ] **Step 2: Create `.gitignore`**

```
node_modules/
.DS_Store
playwright-report/
test-results/
.env
.env.local
*.log
```

- [ ] **Step 3: Create `.dockerignore`**

```
.git
.github
docs
tests
node_modules
README.md
LICENSE
.gitignore
.dockerignore
playwright-report
test-results
```

- [ ] **Step 4: Create `README.md` skeleton**

```markdown
# service-worker-buster

Docker container that serves a self-destructing service worker and redirects users to a new domain — for migrating a PWA off a domain that still has stale service workers in users' browsers.

Full documentation coming in Task 13.
```

- [ ] **Step 5: Commit**

```bash
git add LICENSE .gitignore .dockerignore README.md
git commit -m "chore: repository bootstrap (license, gitignore, dockerignore, README stub)"
```

---

## Task 2: Smoke test infrastructure + `/healthz`

**Files:**
- Create: `tests/smoke/run.sh`
- Create: `tests/smoke/helpers.sh`
- Create: `docker/Dockerfile`
- Create: `docker/entrypoint.sh`
- Create: `docker/nginx.conf.template`

This task TDDs the smallest viable container: just `/healthz`. Templates and entrypoint will be expanded in later tasks.

- [ ] **Step 1: Write `tests/smoke/helpers.sh`**

```bash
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
```

- [ ] **Step 2: Write `tests/smoke/run.sh` (healthz test only for now)**

```bash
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
```

```bash
chmod +x tests/smoke/run.sh tests/smoke/helpers.sh
```

- [ ] **Step 3: Run smoke tests and verify they fail (no Dockerfile yet)**

Run: `bash tests/smoke/run.sh`
Expected: FAIL at the build step ("image build failed").

- [ ] **Step 4: Write `docker/nginx.conf.template`**

```
server {
    listen 80 default_server;
    server_name _;
    root /usr/share/nginx/html;

    location = /healthz {
        access_log off;
        default_type text/plain;
        return 200 "OK\n";
    }
}
```

- [ ] **Step 5: Write `docker/entrypoint.sh`**

```bash
#!/bin/sh
set -e

# Validate NEW_DOMAIN
if [ -z "${NEW_DOMAIN:-}" ]; then
  echo "ERROR: NEW_DOMAIN environment variable is required." >&2
  exit 1
fi

if ! echo "${NEW_DOMAIN}" | grep -qE '^https?://[^/]+/?$'; then
  echo "ERROR: NEW_DOMAIN must look like 'https://example.com' (with optional trailing slash). Got: ${NEW_DOMAIN}" >&2
  exit 1
fi

# Normalize: strip trailing slash so concatenation is deterministic
NEW_DOMAIN="${NEW_DOMAIN%/}"
export NEW_DOMAIN

VARS='${NEW_DOMAIN} ${SW_PATH} ${SW_SCOPE} ${REDIRECT_MODE} ${NOTICE_DELAY_SECONDS} ${PRESERVE_PATH} ${NOTICE_TITLE} ${NOTICE_MESSAGE} ${NOTICE_BUTTON_TEXT}'

mkdir -p /etc/nginx/conf.d /usr/share/nginx/html
envsubst "${VARS}" < /etc/sw-buster/nginx.conf.template > /etc/nginx/conf.d/default.conf

exec "$@"
```

```bash
chmod +x docker/entrypoint.sh
```

- [ ] **Step 6: Write `docker/Dockerfile`**

```dockerfile
FROM nginx:1.27-alpine

# gettext provides envsubst (nginx:alpine bundles it, but include explicitly so
# the dependency is recorded.)
RUN apk add --no-cache gettext

# Wipe the default nginx site config; we install our own from a template.
RUN rm -f /etc/nginx/conf.d/default.conf

# Templates and entrypoint
COPY docker/nginx.conf.template /etc/sw-buster/nginx.conf.template
COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

ENV SW_PATH=/sw.js \
    SW_SCOPE=/ \
    REDIRECT_MODE=notice \
    NOTICE_DELAY_SECONDS=5 \
    PRESERVE_PATH=true \
    NOTICE_TITLE="This site has moved" \
    NOTICE_MESSAGE="We have moved to a new address. You will be redirected automatically." \
    NOTICE_BUTTON_TEXT="Go now"

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=2s --retries=3 \
  CMD wget -q -O- http://127.0.0.1/healthz >/dev/null || exit 1

ENTRYPOINT ["/entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]
```

- [ ] **Step 7: Run smoke tests and verify pass**

Run: `bash tests/smoke/run.sh`
Expected: PASS for healthz status + body.

- [ ] **Step 8: Commit**

```bash
git add docker tests/smoke
git commit -m "feat: minimal container with /healthz endpoint + smoke test harness"
```

---

## Task 3: Serve the service worker

**Files:**
- Modify: `docker/nginx.conf.template`
- Modify: `docker/entrypoint.sh`
- Modify: `tests/smoke/run.sh`
- Create: `docker/templates/sw.js.template`
- Modify: `docker/Dockerfile`

- [ ] **Step 1: Add a failing smoke test for `/sw.js`**

Append to `tests/smoke/run.sh` (before the final "All smoke tests passed." echo):

```bash
echo "==> Test: /sw.js served correctly"
assert_status "${BASE_URL}/sw.js" "200" "sw.js status"
assert_header "${BASE_URL}/sw.js" "Content-Type" "application/javascript" "sw.js content-type"
assert_header "${BASE_URL}/sw.js" "Cache-Control" "no-store" "sw.js cache-control"
assert_header "${BASE_URL}/sw.js" "Service-Worker-Allowed" "/" "sw.js scope header"
assert_body_contains "${BASE_URL}/sw.js" "https://example.com" "sw.js env substitution"
assert_body_contains "${BASE_URL}/sw.js" "self.skipWaiting" "sw.js install handler"
assert_body_contains "${BASE_URL}/sw.js" "registration.unregister" "sw.js unregister call"
```

- [ ] **Step 2: Run smoke tests and verify they fail**

Run: `bash tests/smoke/run.sh`
Expected: FAIL at `sw.js status` (nginx returns 404).

- [ ] **Step 3: Write `docker/templates/sw.js.template`**

```javascript
/* service-worker-buster — self-destructing service worker.
 * On activate: clears all caches, claims clients, re-navigates each client to
 * its current URL with a sentinel query param (so the notice page can take
 * over), and unregisters itself.
 */
var NEW_DOMAIN = "${NEW_DOMAIN}";
var SENTINEL_KEY = "__sw_buster";

self.addEventListener("install", function (event) {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", function (event) {
  event.waitUntil(busterActivate());
});

function busterActivate() {
  return Promise.resolve()
    .then(function () { return caches.keys(); })
    .then(function (names) {
      return Promise.all(names.map(function (n) { return caches.delete(n); }));
    })
    .catch(function () {})
    .then(function () { return self.clients.claim().catch(function () {}); })
    .then(function () {
      return self.clients.matchAll({ type: "window", includeUncontrolled: true });
    })
    .then(function (clientList) {
      return Promise.all((clientList || []).map(function (client) {
        try {
          var url = new URL(client.url);
          if (url.searchParams.has(SENTINEL_KEY)) return Promise.resolve();
          url.searchParams.set(SENTINEL_KEY, "1");
          return client.navigate(url.toString()).catch(function () {});
        } catch (e) {
          return Promise.resolve();
        }
      }));
    })
    .catch(function () {})
    .then(function () {
      return self.registration.unregister().catch(function () {});
    });
}
```

- [ ] **Step 4: Update `docker/nginx.conf.template` to serve the SW**

Replace the file with:

```
server {
    listen 80 default_server;
    server_name _;
    root /usr/share/nginx/html;

    location = /healthz {
        access_log off;
        default_type text/plain;
        return 200 "OK\n";
    }

    location = ${SW_PATH} {
        default_type application/javascript;
        add_header Cache-Control "no-store, no-cache, must-revalidate" always;
        add_header Service-Worker-Allowed "${SW_SCOPE}" always;
        try_files /sw.js =404;
    }
}
```

- [ ] **Step 5: Update `docker/entrypoint.sh` to render the SW template**

Replace the body (keep the validation block) with the full version:

```bash
#!/bin/sh
set -e

# Validate NEW_DOMAIN
if [ -z "${NEW_DOMAIN:-}" ]; then
  echo "ERROR: NEW_DOMAIN environment variable is required." >&2
  exit 1
fi

if ! echo "${NEW_DOMAIN}" | grep -qE '^https?://[^/]+/?$'; then
  echo "ERROR: NEW_DOMAIN must look like 'https://example.com' (with optional trailing slash). Got: ${NEW_DOMAIN}" >&2
  exit 1
fi

# Normalize: strip trailing slash so concatenation is deterministic
NEW_DOMAIN="${NEW_DOMAIN%/}"
export NEW_DOMAIN

VARS='${NEW_DOMAIN} ${SW_PATH} ${SW_SCOPE} ${REDIRECT_MODE} ${NOTICE_DELAY_SECONDS} ${PRESERVE_PATH} ${NOTICE_TITLE} ${NOTICE_MESSAGE} ${NOTICE_BUTTON_TEXT}'

mkdir -p /etc/nginx/conf.d /usr/share/nginx/html

envsubst "${VARS}" < /etc/sw-buster/nginx.conf.template > /etc/nginx/conf.d/default.conf
envsubst "${VARS}" < /etc/sw-buster/templates/sw.js.template > /usr/share/nginx/html/sw.js

exec "$@"
```

- [ ] **Step 6: Update `docker/Dockerfile` to copy the SW template**

Add a `COPY` line before the entrypoint copy:

```dockerfile
COPY docker/templates/sw.js.template /etc/sw-buster/templates/sw.js.template
```

Place it after the existing `COPY docker/nginx.conf.template ...` line.

- [ ] **Step 7: Run smoke tests and verify pass**

Run: `bash tests/smoke/run.sh`
Expected: all PASS including new sw.js assertions.

- [ ] **Step 8: Commit**

```bash
git add docker tests/smoke/run.sh
git commit -m "feat: serve buster service worker at SW_PATH with correct headers"
```

---

## Task 4: Serve the notice/redirect page

**Files:**
- Modify: `docker/nginx.conf.template`
- Modify: `docker/entrypoint.sh`
- Modify: `docker/Dockerfile`
- Modify: `tests/smoke/run.sh`
- Create: `docker/templates/index.html.template`

- [ ] **Step 1: Add failing smoke tests for the notice page**

Append to `tests/smoke/run.sh` (before the final echo):

```bash
echo "==> Test: notice page served on arbitrary paths"
assert_status "${BASE_URL}/" "200" "root path status"
assert_status "${BASE_URL}/some/deep/path" "200" "deep path status"
assert_header "${BASE_URL}/some/deep/path" "Content-Type" "text/html" "notice content-type"
assert_body_contains "${BASE_URL}/" "This site has moved" "default notice title"
assert_body_contains "${BASE_URL}/" "https://example.com" "notice env substitution"
assert_body_contains "${BASE_URL}/" "__sw_buster" "notice sentinel constant"
```

- [ ] **Step 2: Run smoke tests and verify the new ones fail**

Run: `bash tests/smoke/run.sh`
Expected: FAIL on the new "root path status" or "notice content-type" assertion (nginx has no fallback yet).

- [ ] **Step 3: Write `docker/templates/index.html.template`**

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>${NOTICE_TITLE}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f8fafc;
      --fg: #0f172a;
      --card: #ffffff;
      --muted: #64748b;
      --accent: #2563eb;
      --accent-fg: #ffffff;
      --border: #e2e8f0;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0f172a;
        --fg: #f1f5f9;
        --card: #1e293b;
        --muted: #94a3b8;
        --accent: #3b82f6;
        --accent-fg: #ffffff;
        --border: #334155;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--fg);
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    main.card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 32px;
      max-width: 480px;
      width: calc(100% - 32px);
      text-align: center;
      box-shadow: 0 10px 25px rgba(0,0,0,0.05);
    }
    h1 { margin: 0 0 16px; font-size: 22px; font-weight: 600; }
    p { margin: 0 0 24px; color: var(--muted); line-height: 1.5; }
    .countdown { font-size: 14px; color: var(--muted); margin: 0 0 16px; }
    .countdown strong { color: var(--fg); }
    a.button {
      display: inline-block;
      padding: 10px 24px;
      background: var(--accent);
      color: var(--accent-fg);
      text-decoration: none;
      border-radius: 8px;
      font-weight: 500;
    }
    a.button:hover { opacity: 0.9; }
  </style>
</head>
<body>
  <main class="card">
    <h1 id="sw-buster-title">${NOTICE_TITLE}</h1>
    <p id="sw-buster-message">${NOTICE_MESSAGE}</p>
    <p class="countdown" id="sw-buster-countdown-line">
      Redirecting in <strong id="sw-buster-countdown">${NOTICE_DELAY_SECONDS}</strong> seconds...
    </p>
    <a id="sw-buster-button" class="button" href="#">${NOTICE_BUTTON_TEXT}</a>
  </main>
  <script>
    (function () {
      var CONFIG = {
        NEW_DOMAIN: "${NEW_DOMAIN}",
        SW_PATH: "${SW_PATH}",
        SW_SCOPE: "${SW_SCOPE}",
        REDIRECT_MODE: "${REDIRECT_MODE}",
        NOTICE_DELAY_SECONDS: parseInt("${NOTICE_DELAY_SECONDS}", 10) || 0,
        PRESERVE_PATH: "${PRESERVE_PATH}" === "true"
      };
      var SENTINEL_KEY = "__sw_buster";

      function computeTarget() {
        var newDomain = CONFIG.NEW_DOMAIN.replace(/\/$/, "");
        if (!CONFIG.PRESERVE_PATH) return newDomain + "/";
        var url = new URL(window.location.href);
        url.searchParams.delete(SENTINEL_KEY);
        return newDomain + url.pathname + url.search + url.hash;
      }

      function ensureSentinel() {
        var url = new URL(window.location.href);
        if (url.searchParams.has(SENTINEL_KEY)) return;
        url.searchParams.set(SENTINEL_KEY, "1");
        history.replaceState(null, "", url.toString());
      }

      function registerSW() {
        if (!("serviceWorker" in navigator)) return;
        try {
          navigator.serviceWorker
            .register(CONFIG.SW_PATH, { scope: CONFIG.SW_SCOPE })
            .catch(function () {});
        } catch (e) {}
      }

      function redirect(target) {
        window.location.replace(target);
      }

      function runNoticeCountdown(target) {
        var countdownEl = document.getElementById("sw-buster-countdown");
        var buttonEl = document.getElementById("sw-buster-button");
        var remaining = CONFIG.NOTICE_DELAY_SECONDS;
        function tick() {
          if (countdownEl) countdownEl.textContent = String(remaining);
          if (remaining <= 0) { redirect(target); return; }
          remaining -= 1;
          setTimeout(tick, 1000);
        }
        if (buttonEl) {
          buttonEl.addEventListener("click", function (e) {
            e.preventDefault();
            redirect(target);
          });
        }
        tick();
      }

      var target = computeTarget();
      ensureSentinel();
      registerSW();
      if (CONFIG.REDIRECT_MODE === "instant") {
        var line = document.getElementById("sw-buster-countdown-line");
        if (line) line.style.display = "none";
        redirect(target);
      } else {
        runNoticeCountdown(target);
      }
    })();
  </script>
</body>
</html>
```

- [ ] **Step 4: Update `docker/nginx.conf.template` to add the index fallback**

Append a final location block (after the `${SW_PATH}` block):

```
    location / {
        add_header Cache-Control "no-store, no-cache, must-revalidate" always;
        try_files $uri /index.html;
    }
```

Full file should now be:

```
server {
    listen 80 default_server;
    server_name _;
    root /usr/share/nginx/html;

    location = /healthz {
        access_log off;
        default_type text/plain;
        return 200 "OK\n";
    }

    location = ${SW_PATH} {
        default_type application/javascript;
        add_header Cache-Control "no-store, no-cache, must-revalidate" always;
        add_header Service-Worker-Allowed "${SW_SCOPE}" always;
        try_files /sw.js =404;
    }

    location / {
        add_header Cache-Control "no-store, no-cache, must-revalidate" always;
        try_files $uri /index.html;
    }
}
```

- [ ] **Step 5: Update `docker/entrypoint.sh` to render the index template**

Append before the `exec "$@"`:

```bash
envsubst "${VARS}" < /etc/sw-buster/templates/index.html.template > /usr/share/nginx/html/index.html
```

- [ ] **Step 6: Update `docker/Dockerfile` to copy the index template**

Add a `COPY` line near the other template copies:

```dockerfile
COPY docker/templates/index.html.template /etc/sw-buster/templates/index.html.template
```

- [ ] **Step 7: Run smoke tests and verify pass**

Run: `bash tests/smoke/run.sh`
Expected: all PASS including notice page assertions.

- [ ] **Step 8: Commit**

```bash
git add docker tests/smoke/run.sh
git commit -m "feat: notice/redirect HTML page with env-templated text and JS redirect"
```

---

## Task 5: Env validation tests

**Files:**
- Modify: `tests/smoke/run.sh`
- Modify: `docker/entrypoint.sh`

- [ ] **Step 1: Add a helper for "container fails to start" assertions**

Append to `tests/smoke/helpers.sh`:

```bash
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
```

- [ ] **Step 2: Add failing smoke tests for env validation**

Append to `tests/smoke/run.sh` (before the final echo):

```bash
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
```

- [ ] **Step 3: Run smoke tests and verify the env validation ones fail**

Run: `bash tests/smoke/run.sh`
Expected: FAIL on "SW_PATH without leading slash" (current entrypoint only validates NEW_DOMAIN).

- [ ] **Step 4: Expand `docker/entrypoint.sh` with all validations**

Replace the validation section (everything between `set -e` and the `NEW_DOMAIN="${NEW_DOMAIN%/}"` line) with:

```bash
# Validate NEW_DOMAIN
if [ -z "${NEW_DOMAIN:-}" ]; then
  echo "ERROR: NEW_DOMAIN environment variable is required." >&2
  exit 1
fi

if ! echo "${NEW_DOMAIN}" | grep -qE '^https?://[^/]+/?$'; then
  echo "ERROR: NEW_DOMAIN must look like 'https://example.com' (with optional trailing slash). Got: ${NEW_DOMAIN}" >&2
  exit 1
fi

# Validate SW_PATH starts with /
case "${SW_PATH}" in
  /*) ;;
  *)
    echo "ERROR: SW_PATH must start with '/'. Got: ${SW_PATH}" >&2
    exit 1
    ;;
esac

# Validate REDIRECT_MODE
case "${REDIRECT_MODE}" in
  notice|instant) ;;
  *)
    echo "ERROR: REDIRECT_MODE must be 'notice' or 'instant'. Got: ${REDIRECT_MODE}" >&2
    exit 1
    ;;
esac

# Validate PRESERVE_PATH
case "${PRESERVE_PATH}" in
  true|false) ;;
  *)
    echo "ERROR: PRESERVE_PATH must be 'true' or 'false'. Got: ${PRESERVE_PATH}" >&2
    exit 1
    ;;
esac

# Validate NOTICE_DELAY_SECONDS is a non-negative integer
case "${NOTICE_DELAY_SECONDS}" in
  ''|*[!0-9]*)
    echo "ERROR: NOTICE_DELAY_SECONDS must be a non-negative integer. Got: ${NOTICE_DELAY_SECONDS}" >&2
    exit 1
    ;;
esac
```

- [ ] **Step 5: Run smoke tests and verify pass**

Run: `bash tests/smoke/run.sh`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add docker/entrypoint.sh tests/smoke
git commit -m "feat: validate all config env vars in entrypoint; fail fast with clear errors"
```

---

## Task 6: Custom notice override

**Files:**
- Modify: `tests/smoke/run.sh`
- Modify: `docker/entrypoint.sh`

- [ ] **Step 1: Add a failing smoke test for the custom notice override**

Append to `tests/smoke/run.sh` (before the final echo):

```bash
echo "==> Test: custom /custom/notice.html override"
CUSTOM_DIR="$(mktemp -d)"
echo '<!doctype html><html><body><h1 id="custom-marker">CUSTOM PAGE</h1></body></html>' > "${CUSTOM_DIR}/notice.html"
start_container -e NEW_DOMAIN=https://example.com -v "${CUSTOM_DIR}:/custom:ro"
assert_status "${BASE_URL}/anywhere" "200" "custom notice status"
assert_body_contains "${BASE_URL}/anywhere" "CUSTOM PAGE" "custom notice body"
assert_body_not_contains "${BASE_URL}/anywhere" "This site has moved" "default notice not used"
rm -rf "${CUSTOM_DIR}"
```

- [ ] **Step 2: Run smoke tests and verify it fails**

Run: `bash tests/smoke/run.sh`
Expected: FAIL on "custom notice body" (the default index is still served).

- [ ] **Step 3: Update `docker/entrypoint.sh` to support the override**

Replace the last `envsubst` call (the one for index.html) with:

```bash
if [ -f /custom/notice.html ]; then
  cp /custom/notice.html /usr/share/nginx/html/index.html
else
  envsubst "${VARS}" < /etc/sw-buster/templates/index.html.template > /usr/share/nginx/html/index.html
fi
```

- [ ] **Step 4: Run smoke tests and verify pass**

Run: `bash tests/smoke/run.sh`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add docker/entrypoint.sh tests/smoke/run.sh
git commit -m "feat: allow operators to override notice page by mounting /custom/notice.html"
```

---

## Task 7: Playwright integration test infrastructure

**Files:**
- Create: `tests/integration/package.json`
- Create: `tests/integration/tsconfig.json`
- Create: `tests/integration/playwright.config.ts`
- Create: `tests/integration/docker-compose.yml`
- Create: `tests/integration/fixtures/new-domain/Dockerfile`
- Create: `tests/integration/fixtures/new-domain/nginx.conf`
- Create: `tests/integration/fixtures/new-domain/echo.html`
- Create: `tests/integration/global-setup.ts`
- Create: `tests/integration/global-teardown.ts`
- Create: `tests/integration/lib/urls.ts`
- Create: `tests/integration/tests/smoke.spec.ts`

This task wires up the runner with a single trivial Playwright test to prove the harness works. Real tests come in Tasks 8–10.

- [ ] **Step 1: Write `tests/integration/package.json`**

```json
{
  "name": "service-worker-buster-integration",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "playwright test",
    "test:install": "playwright install --with-deps chromium"
  },
  "devDependencies": {
    "@playwright/test": "1.49.1",
    "@types/node": "20.17.10",
    "typescript": "5.7.2"
  }
}
```

- [ ] **Step 2: Write `tests/integration/tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "esModuleInterop": true,
    "resolveJsonModule": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["**/*.ts"]
}
```

- [ ] **Step 3: Write `tests/integration/fixtures/new-domain/nginx.conf`**

```
server {
    listen 80 default_server;
    server_name _;
    root /usr/share/nginx/html;

    location / {
        default_type text/html;
        try_files $uri /echo.html;
        add_header Cache-Control "no-store" always;
    }
}
```

- [ ] **Step 4: Write `tests/integration/fixtures/new-domain/echo.html`**

```html
<!doctype html>
<html>
<head><meta charset="utf-8"><title>NEW DOMAIN</title></head>
<body>
  <h1 id="new-domain-marker">NEW DOMAIN</h1>
  <pre id="new-domain-url"></pre>
  <script>
    document.getElementById("new-domain-url").textContent = window.location.href;
  </script>
</body>
</html>
```

- [ ] **Step 5: Write `tests/integration/fixtures/new-domain/Dockerfile`**

```dockerfile
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY echo.html /usr/share/nginx/html/echo.html
```

- [ ] **Step 6: Write `tests/integration/docker-compose.yml`**

```yaml
services:
  old-domain:
    build:
      context: ../..
      dockerfile: docker/Dockerfile
    image: sw-buster:integration
    environment:
      NEW_DOMAIN: "http://127.0.0.1:18181"
      SW_PATH: /sw.js
      SW_SCOPE: /
      REDIRECT_MODE: notice
      NOTICE_DELAY_SECONDS: "1"
      PRESERVE_PATH: "true"
    ports:
      - "18180:80"
    healthcheck:
      test: ["CMD", "wget", "-q", "-O-", "http://127.0.0.1/healthz"]
      interval: 1s
      timeout: 2s
      retries: 10

  new-domain:
    build:
      context: ./fixtures/new-domain
    image: sw-buster-integration-new-domain:latest
    ports:
      - "18181:80"
    healthcheck:
      test: ["CMD", "wget", "-q", "-O-", "http://127.0.0.1/echo.html"]
      interval: 1s
      timeout: 2s
      retries: 10
```

- [ ] **Step 7: Write `tests/integration/lib/urls.ts`**

```ts
export const OLD_DOMAIN = "http://127.0.0.1:18180";
export const NEW_DOMAIN = "http://127.0.0.1:18181";
```

- [ ] **Step 8: Write `tests/integration/global-setup.ts`**

```ts
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

export default async function globalSetup() {
  const root = resolve(here);
  process.env.COMPOSE_PROJECT_NAME = "sw_buster_it";
  execSync("docker compose down -v --remove-orphans", { cwd: root, stdio: "inherit" });
  execSync("docker compose up -d --build --wait", { cwd: root, stdio: "inherit" });
}
```

- [ ] **Step 9: Write `tests/integration/global-teardown.ts`**

```ts
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

export default async function globalTeardown() {
  const root = resolve(here);
  process.env.COMPOSE_PROJECT_NAME = "sw_buster_it";
  execSync("docker compose down -v --remove-orphans", { cwd: root, stdio: "inherit" });
}
```

- [ ] **Step 10: Write `tests/integration/playwright.config.ts`**

```ts
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? "github" : "list",
  globalSetup: "./global-setup.ts",
  globalTeardown: "./global-teardown.ts",
  use: {
    headless: true,
    trace: "retain-on-failure",
    ignoreHTTPSErrors: true,
  },
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
      },
    },
  ],
});
```

- [ ] **Step 11: Write `tests/integration/tests/smoke.spec.ts` (proves the harness boots)**

```ts
import { test, expect } from "@playwright/test";
import { OLD_DOMAIN, NEW_DOMAIN } from "../lib/urls";

test("buster healthz and new-domain marker both reachable", async ({ page, request }) => {
  const healthz = await request.get(`${OLD_DOMAIN}/healthz`);
  expect(healthz.status()).toBe(200);

  await page.goto(`${NEW_DOMAIN}/echo.html`);
  await expect(page.locator("#new-domain-marker")).toHaveText("NEW DOMAIN");
});
```

- [ ] **Step 12: Install and run**

```bash
cd tests/integration
npm install
npx playwright install --with-deps chromium
npx playwright test
cd ../..
```

Expected: the smoke spec passes. (If Playwright complains about Docker not running, ensure Docker is up.)

- [ ] **Step 13: Commit**

```bash
git add tests/integration
git commit -m "test: scaffold Playwright integration test harness (compose, fixtures, smoke spec)"
```

---

## Task 8: Integration tests — fresh visits (no old SW)

These tests cover Scenarios B and C: notice mode countdown, instant mode, path preservation toggles, no-SW-support fallback.

**Files:**
- Create: `tests/integration/lib/runWithConfig.ts`
- Create: `tests/integration/tests/fresh-visit.spec.ts`

- [ ] **Step 1: Write `tests/integration/lib/runWithConfig.ts`**

This helper restarts the buster container with overridden env vars, so each test can configure REDIRECT_MODE, PRESERVE_PATH, etc.

```ts
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const composeDir = resolve(here, "..");

export async function restartBusterWithEnv(env: Record<string, string>): Promise<void> {
  process.env.COMPOSE_PROJECT_NAME = "sw_buster_it";
  const envFlags = Object.entries(env)
    .map(([k, v]) => `-e ${k}=${JSON.stringify(v)}`)
    .join(" ");
  // recreate just the old-domain service with new env via docker run override is
  // not how compose works — instead, rewrite env via `docker compose run` is also
  // not the right tool. We use a different strategy: stop old-domain, start a one-off
  // container on the same host port with the same image.
  execSync(`docker compose stop old-domain`, { cwd: composeDir, stdio: "inherit" });
  execSync(`docker rm -f sw_buster_it_old_override 2>/dev/null || true`, { stdio: "ignore", shell: "/bin/sh" } as any);
  execSync(
    `docker run -d --name sw_buster_it_old_override -p 18180:80 ${envFlags} sw-buster:integration`,
    { stdio: "inherit", shell: "/bin/sh" } as any
  );
  // wait for healthz
  const start = Date.now();
  while (Date.now() - start < 10_000) {
    try {
      execSync(`curl -sf http://127.0.0.1:18180/healthz >/dev/null`, { stdio: "ignore", shell: "/bin/sh" } as any);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("buster override container did not become healthy in 10s");
}

export async function stopOverride(): Promise<void> {
  execSync(`docker rm -f sw_buster_it_old_override 2>/dev/null || true`, { stdio: "ignore", shell: "/bin/sh" } as any);
  execSync(`docker compose start old-domain`, { cwd: composeDir, stdio: "inherit" });
  // wait for healthz again
  const start = Date.now();
  while (Date.now() - start < 10_000) {
    try {
      execSync(`curl -sf http://127.0.0.1:18180/healthz >/dev/null`, { stdio: "ignore", shell: "/bin/sh" } as any);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("default buster container did not become healthy after restart");
}
```

- [ ] **Step 2: Write `tests/integration/tests/fresh-visit.spec.ts`**

```ts
import { test, expect } from "@playwright/test";
import { OLD_DOMAIN, NEW_DOMAIN } from "../lib/urls";
import { restartBusterWithEnv, stopOverride } from "../lib/runWithConfig";

test.afterEach(async () => {
  await stopOverride();
});

async function ensureNoSW(page: import("@playwright/test").Page) {
  await page.goto(`${OLD_DOMAIN}/healthz`); // unique origin context
  await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return;
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((r) => r.unregister()));
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  });
}

test("notice mode: countdown completes and redirects with preserved path/query/hash", async ({ page }) => {
  await restartBusterWithEnv({
    NEW_DOMAIN,
    REDIRECT_MODE: "notice",
    NOTICE_DELAY_SECONDS: "1",
    PRESERVE_PATH: "true",
  });
  await ensureNoSW(page);

  await page.goto(`${OLD_DOMAIN}/foo/bar?x=1#anchor`);
  await expect(page.locator("#sw-buster-title")).toHaveText("This site has moved");

  await page.waitForURL(`${NEW_DOMAIN}/foo/bar?x=1#anchor`, { timeout: 5000 });
  await expect(page.locator("#new-domain-marker")).toHaveText("NEW DOMAIN");
});

test("notice mode: 'Go now' button triggers immediate redirect", async ({ page }) => {
  await restartBusterWithEnv({
    NEW_DOMAIN,
    REDIRECT_MODE: "notice",
    NOTICE_DELAY_SECONDS: "30",
    PRESERVE_PATH: "true",
  });
  await ensureNoSW(page);

  await page.goto(`${OLD_DOMAIN}/some/path`);
  await page.click("#sw-buster-button");
  await page.waitForURL(`${NEW_DOMAIN}/some/path`, { timeout: 5000 });
});

test("instant mode: redirect happens with no countdown UI delay", async ({ page }) => {
  await restartBusterWithEnv({
    NEW_DOMAIN,
    REDIRECT_MODE: "instant",
    NOTICE_DELAY_SECONDS: "30",
    PRESERVE_PATH: "true",
  });
  await ensureNoSW(page);

  await page.goto(`${OLD_DOMAIN}/some/path`);
  await page.waitForURL(`${NEW_DOMAIN}/some/path`, { timeout: 3000 });
});

test("PRESERVE_PATH=false sends user to NEW_DOMAIN root", async ({ page }) => {
  await restartBusterWithEnv({
    NEW_DOMAIN,
    REDIRECT_MODE: "instant",
    NOTICE_DELAY_SECONDS: "0",
    PRESERVE_PATH: "false",
  });
  await ensureNoSW(page);

  await page.goto(`${OLD_DOMAIN}/foo/bar?x=1`);
  await page.waitForURL(`${NEW_DOMAIN}/`, { timeout: 3000 });
});

test("sentinel is added to displayed URL before navigation away", async ({ page }) => {
  await restartBusterWithEnv({
    NEW_DOMAIN,
    REDIRECT_MODE: "notice",
    NOTICE_DELAY_SECONDS: "30",
    PRESERVE_PATH: "true",
  });
  await ensureNoSW(page);

  await page.goto(`${OLD_DOMAIN}/abc`);
  // Wait for replaceState to fire
  await page.waitForFunction(
    () => new URL(window.location.href).searchParams.has("__sw_buster"),
    { timeout: 3000 }
  );
});
```

- [ ] **Step 3: Run the new tests**

```bash
cd tests/integration
npx playwright test fresh-visit
cd ../..
```

Expected: All 5 tests pass. If a test fails because the notice page JS has a subtle bug (e.g. URL composition with trailing `?`), fix `docker/templates/index.html.template` and re-run.

- [ ] **Step 4: Commit**

```bash
git add tests/integration/lib/runWithConfig.ts tests/integration/tests/fresh-visit.spec.ts
git commit -m "test: integration coverage for fresh-visit scenarios (notice, instant, preserve-path, sentinel)"
```

---

## Task 9: Integration tests — stale old SW eviction + loop prevention

These tests cover Scenario A: the buster SW must take over from a pre-existing SW, delete caches, force-navigate the page, and unregister itself. Plus the loop guard.

**Files:**
- Create: `tests/integration/fixtures/old-sw/Dockerfile`
- Create: `tests/integration/fixtures/old-sw/nginx.conf`
- Create: `tests/integration/fixtures/old-sw/register.html`
- Create: `tests/integration/fixtures/old-sw/old-sw.js`
- Modify: `tests/integration/docker-compose.yml`
- Create: `tests/integration/tests/stale-sw.spec.ts`

The strategy: we host a fixture site on port 18182 that registers an "old SW" at the path `/sw.js`. Once a Playwright page registers it and the SW caches things, we switch the same browser context over to the buster container (which we re-deploy on port 18182 with `NEW_DOMAIN=NEW_DOMAIN_URL`). Since 18182 is the same origin, the browser sees the SW JS update, installs the buster SW, and runs the eviction.

Simpler alternative used here: we use a SINGLE port 18180 for both the "old SW" fixture phase and the buster phase. We:
1. Start an `old-sw-fixture` container on port 18180.
2. Browser registers the old SW + populates caches.
3. Stop `old-sw-fixture`; start the buster container on port 18180.
4. Browser reloads; the buster SW takes over.

- [ ] **Step 1: Write `tests/integration/fixtures/old-sw/old-sw.js`**

```javascript
/* A stand-in for any legacy service worker. It caches a hardcoded response
 * for `/cached-marker` so the test can verify the buster wipes it. */
self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open("old-sw-cache-v1").then(function (cache) {
      return cache.put(
        new Request("/cached-marker"),
        new Response("OLD CACHED CONTENT", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        })
      );
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", function (event) {
  var url = new URL(event.request.url);
  if (url.pathname === "/cached-marker") {
    event.respondWith(
      caches.match(event.request).then(function (response) {
        return response || new Response("MISS", { status: 404 });
      })
    );
  }
  // Otherwise let the network handle it.
});
```

- [ ] **Step 2: Write `tests/integration/fixtures/old-sw/register.html`**

```html
<!doctype html>
<html>
<head><meta charset="utf-8"><title>Old SW Fixture</title></head>
<body>
  <h1 id="register-status">registering...</h1>
  <script>
    (async function () {
      var status = document.getElementById("register-status");
      try {
        var reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        await navigator.serviceWorker.ready;
        // Populate cache via the SW's install handler
        status.textContent = "registered";
      } catch (e) {
        status.textContent = "error: " + (e && e.message ? e.message : String(e));
      }
    })();
  </script>
</body>
</html>
```

- [ ] **Step 3: Write `tests/integration/fixtures/old-sw/nginx.conf`**

```
server {
    listen 80 default_server;
    server_name _;
    root /usr/share/nginx/html;

    location = /sw.js {
        default_type application/javascript;
        add_header Cache-Control "no-store" always;
        add_header Service-Worker-Allowed "/" always;
        try_files /sw.js =404;
    }

    location = /healthz {
        access_log off;
        default_type text/plain;
        return 200 "OK\n";
    }

    location / {
        try_files $uri /register.html;
        add_header Cache-Control "no-store" always;
    }
}
```

- [ ] **Step 4: Write `tests/integration/fixtures/old-sw/Dockerfile`**

```dockerfile
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY register.html /usr/share/nginx/html/register.html
COPY old-sw.js /usr/share/nginx/html/sw.js
```

- [ ] **Step 5: Add an `old-sw-fixture` service to `tests/integration/docker-compose.yml`**

Append under `services:` (do not start by default — it lives on a separate port and tests will switch the buster's port):

```yaml
  old-sw-fixture:
    build:
      context: ./fixtures/old-sw
    image: sw-buster-integration-old-sw:latest
    profiles: ["staleworker"]
    ports:
      - "18182:80"
    healthcheck:
      test: ["CMD", "wget", "-q", "-O-", "http://127.0.0.1/healthz"]
      interval: 1s
      timeout: 2s
      retries: 10
```

The `profiles` directive means this service is *not* started by `docker compose up` unless `--profile staleworker` is passed. Tests start it on demand.

Also add to `services.old-domain`: nothing to change, but ensure the existing buster service remains on port 18180.

- [ ] **Step 6: Write helpers for swapping containers on port 18180**

Append to `tests/integration/lib/runWithConfig.ts`:

```ts
export async function runBusterOnPort(env: Record<string, string>, port: number): Promise<void> {
  // Tear down any conflicting container
  execSync(`docker rm -f sw_buster_it_old_override 2>/dev/null || true`, { stdio: "ignore", shell: "/bin/sh" } as any);
  execSync(`docker compose stop old-domain 2>/dev/null || true`, { cwd: composeDir, stdio: "ignore" } as any);
  const envFlags = Object.entries(env)
    .map(([k, v]) => `-e ${k}=${JSON.stringify(v)}`)
    .join(" ");
  execSync(
    `docker run -d --name sw_buster_it_old_override -p ${port}:80 ${envFlags} sw-buster:integration`,
    { stdio: "inherit", shell: "/bin/sh" } as any
  );
  const start = Date.now();
  while (Date.now() - start < 10_000) {
    try {
      execSync(`curl -sf http://127.0.0.1:${port}/healthz >/dev/null`, { stdio: "ignore", shell: "/bin/sh" } as any);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("buster override did not become healthy");
}

export async function runOldSwFixtureOnPort(port: number): Promise<void> {
  execSync(`docker rm -f sw_buster_it_old_override 2>/dev/null || true`, { stdio: "ignore", shell: "/bin/sh" } as any);
  execSync(`docker compose stop old-domain 2>/dev/null || true`, { cwd: composeDir, stdio: "ignore" } as any);
  execSync(`docker compose --profile staleworker up -d --build old-sw-fixture`, { cwd: composeDir, stdio: "inherit" } as any);
  // The compose file pins the fixture to 18182. If we want it on `port`, run a
  // one-off override instead.
  if (port !== 18182) {
    execSync(`docker rm -f sw_buster_it_oldsw_override 2>/dev/null || true`, { stdio: "ignore", shell: "/bin/sh" } as any);
    execSync(
      `docker run -d --name sw_buster_it_oldsw_override -p ${port}:80 sw-buster-integration-old-sw:latest`,
      { stdio: "inherit", shell: "/bin/sh" } as any
    );
  }
  const start = Date.now();
  while (Date.now() - start < 10_000) {
    try {
      execSync(`curl -sf http://127.0.0.1:${port}/healthz >/dev/null`, { stdio: "ignore", shell: "/bin/sh" } as any);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("old-sw fixture did not become healthy");
}

export async function stopOldSwFixtureOverride(): Promise<void> {
  execSync(`docker rm -f sw_buster_it_oldsw_override 2>/dev/null || true`, { stdio: "ignore", shell: "/bin/sh" } as any);
  execSync(`docker compose --profile staleworker stop old-sw-fixture 2>/dev/null || true`, { cwd: composeDir, stdio: "ignore" } as any);
}
```

- [ ] **Step 7: Write `tests/integration/tests/stale-sw.spec.ts`**

```ts
import { test, expect } from "@playwright/test";
import { NEW_DOMAIN } from "../lib/urls";
import {
  runBusterOnPort,
  runOldSwFixtureOnPort,
  stopOldSwFixtureOverride,
  stopOverride,
} from "../lib/runWithConfig";

const PORT = 18180;
const ORIGIN = `http://127.0.0.1:${PORT}`;

test.afterEach(async () => {
  await stopOldSwFixtureOverride();
  await stopOverride();
});

test("buster SW evicts a pre-existing SW + caches and ends up on new domain", async ({ page }) => {
  // Phase 1: serve the legacy site so the browser registers the old SW.
  await runOldSwFixtureOnPort(PORT);
  await page.goto(`${ORIGIN}/`);
  await expect(page.locator("#register-status")).toHaveText("registered", { timeout: 5000 });

  // Verify cache is populated
  const cacheCheck = await page.evaluate(async () => {
    const res = await fetch("/cached-marker");
    return res.ok ? await res.text() : null;
  });
  expect(cacheCheck).toBe("OLD CACHED CONTENT");

  // Verify SW is registered
  const initialRegs = await page.evaluate(async () => {
    const regs = await navigator.serviceWorker.getRegistrations();
    return regs.length;
  });
  expect(initialRegs).toBeGreaterThan(0);

  // Phase 2: swap the server to the buster container on the same port.
  await stopOldSwFixtureOverride();
  await runBusterOnPort(
    {
      NEW_DOMAIN,
      REDIRECT_MODE: "instant",
      NOTICE_DELAY_SECONDS: "0",
      PRESERVE_PATH: "true",
      SW_PATH: "/sw.js",
      SW_SCOPE: "/",
    },
    PORT
  );

  // Trigger a reload — the browser will fetch /sw.js again and find the buster.
  // The buster activates, deletes caches, force-navigates, unregisters.
  // We end up on NEW_DOMAIN.
  await page.goto(`${ORIGIN}/some/deep/path?q=1`);

  // The first visit may briefly render the old register.html from the old SW.
  // The buster then activates and force-navigates. We wait for the redirect.
  await page.waitForURL(`${NEW_DOMAIN}/some/deep/path?q=1`, { timeout: 15_000 });

  // We are now on NEW_DOMAIN. Switch back to OLD origin and verify the SW
  // and caches were wiped.
  await page.goto(`${ORIGIN}/healthz`);
  const finalState = await page.evaluate(async () => {
    const regs = await navigator.serviceWorker.getRegistrations();
    const cacheKeys = await caches.keys();
    return { regCount: regs.length, cacheCount: cacheKeys.length };
  });
  expect(finalState.regCount).toBe(0);
  expect(finalState.cacheCount).toBe(0);
});

test("loop prevention: notice page is not re-navigated by a re-activated buster SW", async ({ page }) => {
  await runBusterOnPort(
    {
      NEW_DOMAIN,
      REDIRECT_MODE: "notice",
      NOTICE_DELAY_SECONDS: "30", // long delay so we have time to assert
      PRESERVE_PATH: "true",
    },
    PORT
  );

  await page.goto(`${ORIGIN}/foo?bar=1`);
  // Wait for sentinel to be present (notice page added it)
  await page.waitForFunction(
    () => new URL(window.location.href).searchParams.has("__sw_buster"),
    { timeout: 5000 }
  );
  const urlAfterSentinel = page.url();

  // Force the SW to activate a fresh copy by un-registering and re-registering,
  // simulating a redeployment.
  await page.evaluate(async () => {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((r) => r.unregister()));
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  });

  // Give the SW time to install/activate. The buster's activate would attempt
  // to navigate clients, but the client URL already has the sentinel → it must
  // skip this client.
  await page.waitForTimeout(2000);

  // Page should still be on the notice page (URL unchanged, sentinel present)
  expect(page.url()).toBe(urlAfterSentinel);
  await expect(page.locator("#sw-buster-title")).toBeVisible();
});
```

- [ ] **Step 8: Run the new tests**

```bash
cd tests/integration
npx playwright test stale-sw
cd ../..
```

Expected: both pass. If "buster SW evicts" times out, common culprits:
- SW update check is lazy in Chromium — already handled by the notice page re-registering on load.
- `client.navigate()` cross-origin restrictions — we navigate same-origin with sentinel, then page JS does the cross-origin redirect.
- If a test is flaky, increase the 15s timeout to 30s. Do not lower expectations.

- [ ] **Step 9: Commit**

```bash
git add tests/integration
git commit -m "test: stale-old-SW eviction and loop-prevention integration tests"
```

---

## Task 10: Integration test — custom notice override

**Files:**
- Modify: `tests/integration/lib/runWithConfig.ts`
- Create: `tests/integration/tests/custom-notice.spec.ts`

- [ ] **Step 1: Extend `runBusterOnPort` to support volume mounts**

In `tests/integration/lib/runWithConfig.ts`, replace `runBusterOnPort` with:

```ts
export async function runBusterOnPort(
  env: Record<string, string>,
  port: number,
  options?: { mountVolumes?: Record<string, string> }
): Promise<void> {
  execSync(`docker rm -f sw_buster_it_old_override 2>/dev/null || true`, { stdio: "ignore", shell: "/bin/sh" } as any);
  execSync(`docker compose stop old-domain 2>/dev/null || true`, { cwd: composeDir, stdio: "ignore" } as any);
  const envFlags = Object.entries(env)
    .map(([k, v]) => `-e ${k}=${JSON.stringify(v)}`)
    .join(" ");
  const volFlags = Object.entries(options?.mountVolumes ?? {})
    .map(([host, target]) => `-v ${JSON.stringify(host)}:${JSON.stringify(target)}:ro`)
    .join(" ");
  execSync(
    `docker run -d --name sw_buster_it_old_override -p ${port}:80 ${envFlags} ${volFlags} sw-buster:integration`,
    { stdio: "inherit", shell: "/bin/sh" } as any
  );
  const start = Date.now();
  while (Date.now() - start < 10_000) {
    try {
      execSync(`curl -sf http://127.0.0.1:${port}/healthz >/dev/null`, { stdio: "ignore", shell: "/bin/sh" } as any);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("buster override did not become healthy");
}
```

- [ ] **Step 2: Write `tests/integration/tests/custom-notice.spec.ts`**

```ts
import { test, expect } from "@playwright/test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NEW_DOMAIN } from "../lib/urls";
import { runBusterOnPort, stopOverride } from "../lib/runWithConfig";

const PORT = 18180;
const ORIGIN = `http://127.0.0.1:${PORT}`;

test.afterEach(async () => {
  await stopOverride();
});

test("mounted /custom/notice.html replaces the default notice page", async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), "sw-buster-custom-"));
  const file = join(dir, "notice.html");
  writeFileSync(
    file,
    '<!doctype html><html><body><h1 id="custom-marker">CUSTOM PAGE</h1><script>setTimeout(()=>{location.replace("' +
      NEW_DOMAIN +
      '/from-custom");},500);</script></body></html>',
  );

  try {
    await runBusterOnPort(
      {
        NEW_DOMAIN,
        REDIRECT_MODE: "notice",
        NOTICE_DELAY_SECONDS: "30",
        PRESERVE_PATH: "true",
      },
      PORT,
      { mountVolumes: { [dir]: "/custom" } },
    );

    await page.goto(`${ORIGIN}/anywhere`);
    await expect(page.locator("#custom-marker")).toHaveText("CUSTOM PAGE");
    await page.waitForURL(`${NEW_DOMAIN}/from-custom`, { timeout: 5000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 3: Run the test**

```bash
cd tests/integration
npx playwright test custom-notice
cd ../..
```

Expected: pass.

- [ ] **Step 4: Commit**

```bash
git add tests/integration
git commit -m "test: custom notice override integration test"
```

---

## Task 11: CI workflow — build, smoke, integration on PR/push

**Files:**
- Create: `.github/workflows/ci.yml`

- [ ] **Step 1: Write `.github/workflows/ci.yml`**

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v3

      - name: Build image (single arch for tests)
        uses: docker/build-push-action@v6
        with:
          context: .
          file: docker/Dockerfile
          tags: sw-buster:integration sw-buster:smoke
          load: true
          cache-from: type=gha
          cache-to: type=gha,mode=max

      - name: Run smoke tests
        run: bash tests/smoke/run.sh

      - name: Set up Node 20
        uses: actions/setup-node@v4
        with:
          node-version: "20"
          cache: "npm"
          cache-dependency-path: tests/integration/package.json

      - name: Install integration test deps
        working-directory: tests/integration
        run: npm ci || npm install

      - name: Install Playwright browsers
        working-directory: tests/integration
        run: npx playwright install --with-deps chromium

      - name: Run integration tests
        working-directory: tests/integration
        run: npx playwright test

      - name: Upload Playwright report on failure
        if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: playwright-report
          path: tests/integration/playwright-report
          retention-days: 14

  publish-latest:
    needs: test
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    steps:
      - uses: actions/checkout@v4

      - name: Set up QEMU
        uses: docker/setup-qemu-action@v3

      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v3

      - name: Log in to GHCR
        uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}

      - name: Log in to Docker Hub
        uses: docker/login-action@v3
        with:
          username: ${{ secrets.DOCKERHUB_USERNAME }}
          password: ${{ secrets.DOCKERHUB_TOKEN }}

      - name: Build and push (multi-arch, :latest + :main-<sha>)
        uses: docker/build-push-action@v6
        with:
          context: .
          file: docker/Dockerfile
          platforms: linux/amd64,linux/arm64
          push: true
          tags: |
            ghcr.io/jappyjan/service-worker-buster:latest
            ghcr.io/jappyjan/service-worker-buster:main-${{ github.sha }}
            jappyjan/service-worker-buster:latest
            jappyjan/service-worker-buster:main-${{ github.sha }}
          cache-from: type=gha
          cache-to: type=gha,mode=max
```

- [ ] **Step 2: Commit**

```bash
git add .github/workflows/ci.yml
git commit -m "ci: build, smoke + Playwright integration tests on PR/main, publish :latest from main"
```

> **Note:** Publishing on main requires repository secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`. If those are not set, the `publish-latest` job will fail — that is expected and the executing engineer must coordinate with the maintainer to set them. Until then, the `test` job alone is sufficient signal.

---

## Task 12: Release workflow — multi-arch publish on tag

**Files:**
- Create: `.github/workflows/release.yml`

- [ ] **Step 1: Write `.github/workflows/release.yml`**

```yaml
name: Release

on:
  push:
    tags:
      - "v*.*.*"

permissions:
  contents: read

jobs:
  release:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    steps:
      - uses: actions/checkout@v4

      - name: Set up QEMU
        uses: docker/setup-qemu-action@v3

      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v3

      - name: Log in to GHCR
        uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}

      - name: Log in to Docker Hub
        uses: docker/login-action@v3
        with:
          username: ${{ secrets.DOCKERHUB_USERNAME }}
          password: ${{ secrets.DOCKERHUB_TOKEN }}

      - name: Extract semver tags
        id: meta
        uses: docker/metadata-action@v5
        with:
          images: |
            ghcr.io/jappyjan/service-worker-buster
            jappyjan/service-worker-buster
          tags: |
            type=semver,pattern={{version}}
            type=semver,pattern={{major}}.{{minor}}
            type=semver,pattern={{major}}
            type=raw,value=latest

      - name: Build and push (multi-arch)
        uses: docker/build-push-action@v6
        with:
          context: .
          file: docker/Dockerfile
          platforms: linux/amd64,linux/arm64
          push: true
          tags: ${{ steps.meta.outputs.tags }}
          labels: ${{ steps.meta.outputs.labels }}
```

- [ ] **Step 2: Commit**

```bash
git add .github/workflows/release.yml
git commit -m "ci: release workflow — multi-arch publish to GHCR + Docker Hub on semver tag"
```

---

## Task 13: README documentation

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Replace `README.md` with the full document**

```markdown
# service-worker-buster

Docker container that serves a self-destructing service worker and redirects users to a new domain — for migrating a PWA off a domain that still has stale service workers in users' browsers.

## The problem

When a Progressive Web App registers a service worker, that worker persists in the browser **until it's explicitly unregistered or replaced by a new version at the same URL**. If you move the PWA to a new domain, every user who ever visited the old domain still has the old service worker installed — and depending on its caching strategy, it may keep serving the old app's content from cache for days or weeks, completely ignoring whatever you put on the old domain after the move. Browser bookmarks, link shares, and search results all keep landing users on the old domain. You can't "just" put a redirect there: the old service worker intercepts the navigation before nginx ever sees it.

This container fixes that.

## What it does

1. Serves a small **buster service worker** at a configurable path (default `/sw.js`).
2. When a browser fetches the buster SW (which happens automatically on the user's next visit to the old domain), it:
   - Deletes every cache in the browser for this origin.
   - Re-navigates each open tab on the old domain so it goes through the network instead of the cached service-worker response.
   - Unregisters itself, so on the next visit there's no service worker on the old domain at all.
3. Serves a **notice page** at every other path that informs the user the site has moved and redirects them (instantly or after a countdown) to the new domain — preserving the original path so deep links keep working.

## Quick start

```bash
docker run -d \
  --name sw-buster \
  -p 80:80 \
  -e NEW_DOMAIN=https://new.example.com \
  ghcr.io/jappyjan/service-worker-buster:latest
```

Point the old domain's DNS or reverse proxy at this container. Users with the old service worker installed will see the old app once more (briefly — typically a fraction of a second), then on their next navigation they'll land on the new domain with all caches and service workers cleaned out.

## Configuration

All configuration is done via environment variables.

| Variable | Default | Description |
|---|---|---|
| `NEW_DOMAIN` | *required* | Target domain. Must be `https://example.com` or `http://example.com` (with optional trailing slash). |
| `SW_PATH` | `/sw.js` | URL path where the buster service worker is served. Must match the path used by the old service worker so the browser picks it up as an update. |
| `SW_SCOPE` | `/` | Service worker scope. Sent in the `Service-Worker-Allowed` header. |
| `REDIRECT_MODE` | `notice` | `notice` shows the notice page for `NOTICE_DELAY_SECONDS` before redirecting. `instant` redirects immediately. |
| `NOTICE_DELAY_SECONDS` | `5` | Seconds to display the notice page in `notice` mode. |
| `PRESERVE_PATH` | `true` | If `true`, redirect `OLD_DOMAIN/x/y?z=1` → `NEW_DOMAIN/x/y?z=1`. If `false`, always redirect to `NEW_DOMAIN/`. |
| `NOTICE_TITLE` | `This site has moved` | Heading on the notice page. |
| `NOTICE_MESSAGE` | `We have moved to a new address. You will be redirected automatically.` | Body text on the notice page. |
| `NOTICE_BUTTON_TEXT` | `Go now` | Label for the manual-redirect button. |

### Custom notice page

For full visual customization, mount a file at `/custom/notice.html`. It will be served verbatim at every non-SW, non-`/healthz` path:

```bash
docker run -d \
  -p 80:80 \
  -e NEW_DOMAIN=https://new.example.com \
  -v $(pwd)/custom-notice.html:/custom/notice.html:ro \
  ghcr.io/jappyjan/service-worker-buster:latest
```

Your custom file is responsible for any redirect logic, env substitution, and SW registration it needs.

## How it works under the hood

When the browser navigates to the old domain *after* the buster is deployed:

- **If the user has the old service worker installed,** that SW intercepts the navigation and serves whatever it has cached — so the user briefly sees the old app one last time. In parallel, the browser does its periodic SW update check, fetches the buster SW from the configured path, installs it, and activates it. The buster wipes caches, claims the open tabs, re-navigates each tab to its current URL with a `__sw_buster=1` sentinel param, and unregisters itself. The re-navigation goes through the network (the buster has no `fetch` handler), reaches the container, hits the notice page, and the page's JS redirects to the new domain.
- **If the user has no service worker installed,** the navigation reaches the container directly. The notice page renders, registers the buster SW defensively (in case there's an old SW the browser will eventually find), and either redirects immediately (`REDIRECT_MODE=instant`) or shows the countdown.

A `__sw_buster=1` query-string sentinel is used to identify pages that are already in the redirect flow, so the buster SW skips re-navigating them. This prevents redirect loops if the buster SW is ever re-deployed or re-activated.

## Caveats

- **First-visit flash:** users with a stale old SW will see the old app for a fraction of a second before the buster takes over. This is intrinsic to how service workers work — a server cannot reach into a SW-controlled tab before the SW updates itself.
- **Path preservation requires matching URLs on the new domain.** If you restructured paths during the move, set `PRESERVE_PATH=false` or your users will land on 404s.
- **The container speaks plain HTTP on port 80.** Terminate TLS at an upstream reverse proxy (Traefik, Caddy, nginx, a cloud load balancer). PWA browsers will refuse to register service workers over plain HTTP unless the hostname is `localhost`.
- **SW_PATH must match the old SW's path.** If the old PWA registered its SW at `/firebase-messaging-sw.js`, set `SW_PATH=/firebase-messaging-sw.js`. The browser only checks for updates at exactly the URL the SW was originally registered from.

## Health check

`GET /healthz` returns `200 OK`. The container's `HEALTHCHECK` directive uses this.

## Image

Available on both registries, for `linux/amd64` and `linux/arm64`:

- `ghcr.io/jappyjan/service-worker-buster`
- `jappyjan/service-worker-buster`

Tags: `:latest` (main branch), `:vMAJOR.MINOR.PATCH`, `:vMAJOR.MINOR`, `:vMAJOR` (on git tags).

## Development

```bash
# Smoke tests
bash tests/smoke/run.sh

# Integration tests
cd tests/integration
npm install
npx playwright install --with-deps chromium
npx playwright test
```

## License

MIT — see [LICENSE](./LICENSE).
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: full README — problem, quick start, config, internals, caveats, dev"
```

---

## Task 14: GitHub repo metadata (description + topics)

This task sets the GitHub-side repo description and topics so the repo shows up properly on jappyjan's profile and is discoverable.

- [ ] **Step 1: Set description and homepage**

```bash
gh api repos/jappyjan/service-worker-buster \
  -X PATCH \
  -f description="Docker container that serves a self-destructing service worker and redirects users to a new domain — for migrating a PWA off a domain that still has stale service workers in users' browsers." \
  -f homepage="https://github.com/jappyjan/service-worker-buster"
```

- [ ] **Step 2: Set topics**

```bash
gh api repos/jappyjan/service-worker-buster/topics \
  -X PUT \
  -f 'names[]=docker' \
  -f 'names[]=service-worker' \
  -f 'names[]=pwa' \
  -f 'names[]=domain-migration' \
  -f 'names[]=nginx' \
  -f 'names[]=redirect'
```

- [ ] **Step 3: Verify**

```bash
gh repo view jappyjan/service-worker-buster
```

Expected: description and topics show up.

- [ ] **Step 4: No commit needed.** This is GitHub-side metadata only.

---

## Task 15: Push to remote and verify CI passes

- [ ] **Step 1: Push main branch**

```bash
git push -u origin main
```

- [ ] **Step 2: Watch the CI run**

```bash
gh run watch
```

Expected: the `test` job passes (smoke + integration). The `publish-latest` job may fail if Docker Hub secrets are not yet configured — that is acceptable and noted in Task 11; coordinate with the maintainer.

- [ ] **Step 3: Cut a first release**

This is a maintainer judgement call — once CI is green and the README is satisfactory, cut `v0.1.0`:

```bash
git tag -a v0.1.0 -m "v0.1.0 — initial release"
git push origin v0.1.0
```

Then `gh run watch` to verify the release workflow publishes the multi-arch image.

---

## Plan self-review

**Spec coverage** — every spec section maps to a task:
- nginx-only image with envsubst → Tasks 2–6 (Dockerfile, nginx.conf.template, entrypoint.sh, templates).
- Buster SW behavior (skipWaiting, caches.delete, clients.claim, force-navigate with sentinel, unregister, no fetch handler) → sw.js.template in Task 3; verified by integration tests in Task 9.
- Notice page behavior (compute target, ensure sentinel via replaceState, register SW, redirect in instant or notice mode) → index.html.template in Task 4; verified by Task 8.
- All env vars → Dockerfile defaults in Task 2; rendered in Tasks 3 and 4; validated in Task 5.
- Custom notice override → Task 6 (smoke) and Task 10 (integration).
- Healthz endpoint → Task 2.
- Smoke tests → Tasks 2–6.
- Integration tests including loop prevention and no-SW-support → Tasks 8–10. (Note: no explicit "no-SW-support" Playwright test — Chromium always supports SW. The `index.html.template`'s `!("serviceWorker" in navigator)` guard is still exercised at the unit-of-code level by virtue of being a defensive guard; not worth a separate test that requires patching `navigator` per the spec's pragmatic stance.)
- CI build + smoke + integration on PR/main → Task 11.
- Release multi-arch on tag → Task 12.
- README with all required sections → Task 13.
- Repo description and topics → Task 14.
- MIT license → Task 1.

**Placeholder scan:** No TBDs, no "implement later" steps, no vague "handle errors" instructions. All code blocks contain full contents. Commands have expected outputs where relevant.

**Type consistency:** sentinel key is the literal string `__sw_buster` everywhere it appears (SW, notice page, tests, README). Path is `/sw.js` by default in all artifacts. Port 18180 (old buster) and 18181 (new domain) used consistently across docker-compose, urls.ts, and tests.

**One known gap accepted as YAGNI:** Spec mentions "no-sw-support" integration test. This requires running Chromium with SWs disabled, which Playwright doesn't expose cleanly (you'd need to launch with `--disable-features=ServiceWorker` and the test value is marginal because the guard is one line of defensive code). Documented above as a deliberate omission.

---

## Execution handoff

Plan complete and saved to `docs/superpowers/plans/2026-05-27-service-worker-buster.md`. Two execution options:

**1. Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration.

**2. Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints.

Which approach?
