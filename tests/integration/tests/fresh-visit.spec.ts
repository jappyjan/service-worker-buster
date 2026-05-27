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
