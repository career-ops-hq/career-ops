// Disposable fictional inbox (tests/fixtures/inbox-pay.mjs); writes are refused.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.INBOX_PAY_TEST_URL;
test("an inbox row shows the pay its posting states, and nothing when it states none", {
  skip: liveServerSkip("INBOX_PAY_TEST_URL"), timeout: 60_000,
}, async (t) => {
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  await page.route("**/api/**", (route) => route.request().method() === "GET" ? route.continue() : route.abort());
  await page.goto(`${url}/pipeline`);

  const row = (name) => page.locator("li[data-triage-index]:visible").filter({ hasText: name });
  const pay = row("Fixture Paid").getByTestId("row-pay");
  await pay.waitFor();
  assert.equal(await pay.innerText(), "CAD 120,000 - 150,000");
  assert.equal(await pay.getAttribute("title"), "Pay from the posting: CAD 120,000 - 150,000");
  await row("Fixture Unpaid").waitFor();
  assert.equal(await row("Fixture Unpaid").getByTestId("row-pay").count(), 0);

  // On a phone the tag wraps with the other details and never widens the page.
  await page.setViewportSize({ width: 375, height: 800 });
  await pay.waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
});
