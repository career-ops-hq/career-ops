// With the sidebar hidden, the version pill and the Ask button float over the
// main column instead of the sidebar. Scrolled to the bottom of a long
// Pipeline list, they used to cover the last row's checkbox (#9377). The page
// must leave room below its content so every row can scroll clear of them.
// Set SIDEBAR_HIDDEN_TEST_URL to a local server whose CAREER_OPS_ROOT is
// tests/fixtures/pipeline-long.mjs. npm test skips this.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.SIDEBAR_HIDDEN_TEST_URL;

function overlapSize(a, b) {
  if (!a || !b) return null;
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return null;
  return { w: Math.round(w), h: Math.round(h) };
}

test("the last Pipeline row scrolls clear of the floating chrome when the sidebar is hidden", {
  skip: liveServerSkip("SIDEBAR_HIDDEN_TEST_URL"),
  timeout: 180_000,
}, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());

  // 1512x782 is the report's window (short: Ask sits bottom-right); 1440x900
  // is tall enough for md-tall, where Ask moves to the bottom-left too.
  for (const viewport of [{ width: 1512, height: 782 }, { width: 1440, height: 900 }]) {
    const label = `${viewport.width}x${viewport.height}`;
    const context = await browser.newContext({ viewport });
    await context.addInitScript(() => localStorage.setItem("career-ops:sidebar", "hidden"));
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin.origin}/pipeline?tab=EVALUATED`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Show sidebar" }).waitFor();
    const report = page.getByRole("button", { name: "Report a bug" });
    const ask = page.getByRole("button", { name: "Ask the assistant", exact: true });
    await report.waitFor();
    await ask.waitFor();
    const rows = page.getByRole("table", { name: "Tracked applications" }).locator("tbody tr:has(input[type=checkbox])");
    await rows.first().waitFor();

    // The list is windowed: scroll until the bottom stops moving, so the rows
    // mounted last are the tracker's real last rows.
    await page.waitForFunction(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      return Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1;
    }, null, { polling: 250 });
    await page.waitForTimeout(500);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));

    const lastRow = rows.last();
    const rowBox = await lastRow.boundingBox();
    const checkbox = lastRow.getByRole("checkbox");
    const checkboxBox = await checkbox.boundingBox();
    const pillBox = await report.locator("xpath=..").boundingBox();
    const askBox = await ask.boundingBox();
    assert.ok(rowBox && checkboxBox && pillBox && askBox);

    assert.equal(overlapSize(pillBox, rowBox), null, `version pill covers the last row at ${label}`);
    assert.equal(overlapSize(askBox, rowBox), null, `Ask covers the last row at ${label}`);
    const hit = await page.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      return el instanceof HTMLInputElement && el.type === "checkbox";
    }, { x: checkboxBox.x + checkboxBox.width / 2, y: checkboxBox.y + checkboxBox.height / 2 });
    assert.equal(hit, true, `the last row's checkbox is not the top element at ${label}`);
    assert.deepEqual(errors, []);
    await context.close();
  }
});
