// Optional Chrome regression: start the local web server against the
// pipeline-status fixture, then
// PALETTE_ESCAPE_TEST_URL=http://127.0.0.1:3000 node --test this-file.mjs.
// Nothing mutating is called; the fixture data is fictional.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.PALETTE_ESCAPE_TEST_URL;

test("Escape in the Search palette closes only the palette, not the dialog under it", { skip: liveServerSkip("PALETTE_ESCAPE_TEST_URL"), timeout: 120_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("https://api.github.com/**", (route) => route.fulfill({ json: { total_count: 0, items: [] } }));
  const combobox = page.getByRole("combobox", { name: "Jump to a page or application" });
  const bugDialog = page.getByRole("dialog", { name: /Report a bug/ });
  const bugOpener = page.getByRole("button", { name: "Report a bug", exact: true });

  await page.goto(`${origin.origin}/`);
  await bugOpener.click();
  await bugDialog.waitFor();

  await page.keyboard.press("Control+k");
  await combobox.waitFor();
  assert.equal(await combobox.isVisible(), true, "Ctrl+K opens the palette over the dialog");

  await page.keyboard.press("Escape");
  await combobox.waitFor({ state: "hidden" });
  assert.equal(await bugDialog.count(), 1, "one Escape closes the palette and leaves the dialog under it open");

  await page.keyboard.press("Escape");
  await bugDialog.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
});
