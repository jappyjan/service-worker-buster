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
