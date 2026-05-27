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

  // We are now on NEW_DOMAIN. Give the buster SW time to complete its full
  // cleanup cycle on the old origin (unregister itself, handle any re-install
  // triggered by the notice page's registerSW() call, and unregister again).
  await page.waitForTimeout(3000);

  // Switch back to OLD origin and verify the SW and caches were wiped.
  await page.goto(`${ORIGIN}/healthz`);
  // Poll until unregister() has fully propagated (should already be done by now).
  await page.waitForFunction(
    async () => {
      const regs = await navigator.serviceWorker.getRegistrations();
      return regs.length === 0;
    },
    { timeout: 10_000 }
  );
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
