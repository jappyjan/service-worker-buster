# service-worker-buster — Design

**Issue:** [ATT-415](https://linear.app/attraccess/issue/ATT-415/docker-container-for-purging-sw-cache-and-allowing-domain-move)
**Repository:** `git@github.com:jappyjan/service-worker-buster`
**Date:** 2026-05-27

## Goal

A small, general-purpose Docker container deployed at an old domain to (a) evict any service worker that was previously registered there from users' browsers and (b) redirect users to a new domain — so that a PWA can be moved across domains without users being held hostage by stale service workers and caches.

Not branded for any specific application.

## Non-goals

- TLS termination (operator runs a reverse proxy upstream).
- A general-purpose redirect server. Single-purpose: SW eviction + domain move.
- Cleaning up data inside the new SW after migration (the new domain has its own concerns).
- Supporting multiple legacy SW paths simultaneously. Single configurable path; multi-path can be added later if needed.

## How it works

The container is essentially two static files served by nginx, generated from templates at container start via `envsubst`:

1. A **buster service worker** at `${SW_PATH}` (default `/sw.js`).
2. A **notice/redirect HTML page** served at every other path (nginx `try_files` fallback).

There is also a `/healthz` endpoint returning 200 OK.

### Service worker behavior

The buster SW has **no `fetch` event handler**. With no fetch handler the browser falls back to network for every request, which is what we want — we never want to keep serving things on the old domain once the SW activates.

Handlers:

- `install`: `self.skipWaiting()`.
- `activate`: in an `event.waitUntil` block —
  - `caches.keys()` → delete every cache.
  - `clients.claim()`.
  - For each window client (`clients.matchAll({type:'window', includeUncontrolled:true})`):
    - If `client.url` already contains the `__sw_buster=1` sentinel param, **skip** (loop prevention — this client is on the notice page mid-redirect).
    - Otherwise, `client.navigate(client.url + (hasQuery ? '&' : '?') + '__sw_buster=1')`. The sentinel guarantees the URL differs from current so the browser performs a real navigation rather than a no-op.
  - `self.registration.unregister()` so the next visit goes straight to nginx with no SW in the loop.

The sentinel-skip is what prevents re-navigation loops if the SW is later updated and activates again on clients that are already on the notice page.

### Notice page behavior

On load (executed in order, synchronously where possible):

1. **Compute the clean redirect target** — read `window.location`, copy the search params, drop `__sw_buster`, and build `NEW_DOMAIN + pathname + cleanedSearch + hash` (or `NEW_DOMAIN + '/'` if `PRESERVE_PATH=false`). Stash on a const. This is the URL the redirect will use; the sentinel is never in it.
2. **Ensure the sentinel is in the displayed URL** — if `window.location.search` does not already contain `__sw_buster=1`, append it via `history.replaceState`. After this step the URL always carries the sentinel. This is intentional: it makes the notice page identifiable as "in flight" to any SW that activates, eliminating the race against the SW's force-navigate. Users see the sentinel for the few seconds before the redirect fires; we accept that minor UX nit.
3. **Render notice** — title, message, button (env-templated; or fully replaced if `/custom/notice.html` was mounted).
4. **Register the buster SW** — if `navigator.serviceWorker` is available, `navigator.serviceWorker.register(SW_PATH, { scope: SW_SCOPE })`. Defensive: wipes any old SW even on fresh visits. If the buster SW activates, its `clients.matchAll()` will see this client's URL containing the sentinel and skip force-navigating it.
5. **Perform the redirect**:
   - `REDIRECT_MODE=instant` → `window.location.replace(target)` immediately.
   - `REDIRECT_MODE=notice` (default) → display countdown for `NOTICE_DELAY_SECONDS` (default 5), with a "Go now" button that triggers immediate redirect; auto-redirect when timer hits 0.

### nginx configuration

- `listen 80`.
- `location = ${SW_PATH}` → serve the rendered SW JS with `Content-Type: application/javascript`, `Cache-Control: no-store, no-cache, must-revalidate`, `Service-Worker-Allowed: ${SW_SCOPE}`.
- `location = /healthz` → `return 200 "OK"`.
- `location /` → `try_files $uri /index.html` fallback so every other path serves the notice page.

## Request flow

### Scenario A: user has old SW from previous deployment

1. Navigate to `OLD_DOMAIN/some/path` → old SW intercepts → serves stale cached HTML. User briefly sees old app.
2. In parallel, browser checks `OLD_DOMAIN${SW_PATH}` for SW updates → fetches buster SW.
3. Buster SW installs (`skipWaiting`) → activates → deletes caches, claims clients, force-navigates each window client to `client.url?__sw_buster=1`, unregisters.
4. Force-navigation fetches the URL fresh — buster SW now controls but has no fetch handler → request goes to network → nginx serves notice page.
5. Notice page strips sentinel for display, computes target, redirects to `NEW_DOMAIN/some/path` (path preserved).

**Trade-off:** the brief stale-old-app render before step 3 is intrinsic to how service workers work and cannot be eliminated server-side.

### Scenario B: fresh visit, no SW

1. Navigate to `OLD_DOMAIN/some/path` → no SW → nginx serves notice page.
2. Notice page adds sentinel via `replaceState`, registers buster SW (defensive), runs redirect (instant or after countdown).
3. Buster SW activates → sees notice page client URL already has sentinel → skips force-navigate → cleans up + unregisters → no-op for the user.

### Scenario C: slow SW update check

The notice page explicitly registers the buster SW on load, short-circuiting the browser's lazy update polling. Same as Scenario A from step 3.

## Configuration (environment variables)

| Var | Default | Purpose |
|---|---|---|
| `NEW_DOMAIN` | *(required)* | Target domain. Must match `^https?://[^/]+/?$`. Entrypoint exits 1 if missing or malformed. |
| `SW_PATH` | `/sw.js` | URL path where the buster SW is served. Must start with `/`. |
| `SW_SCOPE` | `/` | Service worker scope. Sent in `Service-Worker-Allowed` header. |
| `REDIRECT_MODE` | `notice` | `notice` or `instant`. |
| `NOTICE_DELAY_SECONDS` | `5` | Countdown length in `notice` mode. |
| `PRESERVE_PATH` | `true` | If true, append `pathname + search + hash` to `NEW_DOMAIN`. If false, redirect to `NEW_DOMAIN/`. |
| `NOTICE_TITLE` | "This site has moved" | Heading on the notice page. |
| `NOTICE_MESSAGE` | "We have moved to a new address. You will be redirected automatically." | Body text. |
| `NOTICE_BUTTON_TEXT` | "Go now" | Manual-redirect button label. |

For full visual customization, mount a file at `/custom/notice.html` and the entrypoint will use it instead of the default templated page. The custom file is served as-is — operator is responsible for any placeholder substitution they want.

## Repository structure

```
service-worker-buster/
├── docker/
│   ├── Dockerfile                  # nginx:alpine + entrypoint + templates
│   ├── entrypoint.sh               # validate env, envsubst, optional custom-notice override
│   ├── nginx.conf.template         # SW path, /healthz, fallback to index.html
│   └── templates/
│       ├── sw.js.template
│       └── index.html.template
├── tests/
│   ├── smoke/                      # curl-based: env substitution, headers, healthz
│   └── integration/                # Playwright: SW lifecycle end-to-end
│       ├── fixtures/old-sw.js      # fake "old" SW that caches stuff
│       └── *.spec.ts
├── .github/workflows/
│   ├── ci.yml                      # build + smoke + integration on PR/push
│   └── release.yml                 # multi-arch build + push to ghcr.io + Docker Hub on tag
├── README.md
├── LICENSE                         # MIT
└── .dockerignore
```

## Error handling

- **`NEW_DOMAIN` missing or malformed** → entrypoint exits 1 before nginx starts.
- **`SW_PATH` does not start with `/`** → entrypoint exits 1.
- **Custom `/custom/notice.html` mounted** → served as-is; operator owns substitution.
- **Browser without service worker support** → notice page detects `!('serviceWorker' in navigator)` and skips registration; JS redirect still runs.
- **Direct request to `${SW_PATH}`** → browser receives JS file; no special handling needed.
- **`PRESERVE_PATH=true` but target URL doesn't exist on new domain** → user gets a 404 on the new domain. Documented in README so operators choose `false` when URL structure changed.
- **HTTPS expectation** → container is plain HTTP on port 80; TLS must be terminated by an upstream reverse proxy. Documented in README.

## Testing

### Smoke tests (CI on every build)

- Build image, start container with `NEW_DOMAIN=https://example.com`.
- `curl /healthz` → expect 200.
- `curl /sw.js` → expect 200, `Content-Type: application/javascript`, `Cache-Control` includes `no-store`, `Service-Worker-Allowed: /`, body contains `https://example.com`.
- `curl /any/random/path` → expect 200, HTML with notice text.
- Missing `NEW_DOMAIN` → exit 1.
- Malformed `NEW_DOMAIN` → exit 1.
- Mounted `/custom/notice.html` → that file is served verbatim.

### Integration tests (Playwright + headless Chromium, CI)

- **fresh-visit**: no SW pre-registered; load `OLD_DOMAIN/some/path?q=1`; assert redirect to `NEW_DOMAIN/some/path?q=1` in both `instant` and `notice` modes.
- **stale-old-sw-eviction**: pre-register a fixture SW that caches a hardcoded HTML response; verify SW + cache present; load `OLD_DOMAIN/some/path`; assert (a) brief stale render, (b) buster SW updates and activates, (c) `caches.keys()` empty, (d) `navigator.serviceWorker.getRegistrations()` empty, (e) final URL is `NEW_DOMAIN/some/path`.
- **path-preservation**: assert `PRESERVE_PATH=true` preserves path/query/hash and `PRESERVE_PATH=false` lands on `NEW_DOMAIN/`.
- **loop-prevention**: trigger SW activation twice in sequence (e.g. by replacing the SW script and reloading); assert no client is force-navigated twice and notice page is not navigated away from once the sentinel is present.
- **no-sw-support**: launch a browser with SW disabled; assert notice page still redirects.
- **custom-notice**: mount a custom HTML; assert it is the one rendered.

Tests run via Docker Compose (buster container + a dummy nginx posing as `NEW_DOMAIN` that records the path it was hit with + Playwright runner).

Chromium only — sufficient for SW spec compliance verification; documented in README.

## Build, release, distribution

- **CI on PR / push to main**: build image (single arch for speed), run smoke + integration tests.
- **On push to main**: also push `:latest` and `:main-<sha>` tags to both registries.
- **On git tag `v*.*.*`**: build multi-arch (`linux/amd64`, `linux/arm64`), push to both `ghcr.io/jappyjan/service-worker-buster` and Docker Hub `jappyjan/service-worker-buster` with tags `:vX.Y.Z`, `:vX.Y`, `:vX`, and `:latest`.
- **Versioning**: manual semver via git tag. Maintainer cuts a release; no semantic-release automation.

## Repository metadata

- **License**: MIT.
- **GitHub description**: *"Docker container that serves a self-destructing service worker and redirects users to a new domain — for migrating a PWA off a domain that still has stale service workers in users' browsers."*
- **Topics**: `docker`, `service-worker`, `pwa`, `domain-migration`, `nginx`, `redirect`.
- **README** must include: what problem it solves, quickstart `docker run` example, full env var table, custom notice mount example, upstream-TLS note, behavior trade-off note (first visit on Scenario A shows old app briefly), and a "how it works under the hood" section.

## Acceptance criteria

- An operator can `docker run -e NEW_DOMAIN=https://new.example.com -p 80:80 jappyjan/service-worker-buster` and get a working SW-busting redirect on their old domain.
- A user who previously visited a PWA on the old domain, refreshes once, then refreshes again, ends up on the new domain with all caches and SW registrations cleaned out.
- Image is published to both GHCR and Docker Hub for `linux/amd64` and `linux/arm64`.
- README is sufficient for a stranger to deploy this without reading the source.
- All smoke and integration tests pass in CI.
