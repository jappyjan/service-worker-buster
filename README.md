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

Tags: `:latest` (main branch), `:MAJOR.MINOR.PATCH`, `:MAJOR.MINOR`, `:MAJOR` (cut from `v*.*.*` git tags; the `v` prefix is stripped to match registry conventions).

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
