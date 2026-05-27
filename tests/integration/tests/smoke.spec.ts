import { test, expect } from "@playwright/test";
import { OLD_DOMAIN, NEW_DOMAIN } from "../lib/urls";

test("buster healthz and new-domain marker both reachable", async ({ page, request }) => {
  const healthz = await request.get(`${OLD_DOMAIN}/healthz`);
  expect(healthz.status()).toBe(200);

  await page.goto(`${NEW_DOMAIN}/echo.html`);
  await expect(page.locator("#new-domain-marker")).toHaveText("NEW DOMAIN");
});
