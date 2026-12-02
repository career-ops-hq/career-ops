// Optional browser regression: start a loopback server against disposable data
// (node tests/fixtures/blank.mjs), then set ROUTE_PROGRESS_TEST_URL to run this suite.
//
// Sidebar routes have no loading.tsx, so the top progress bar is the only sign a
// click is being served. It used to hide itself after 8 s even while the page was
// still loading, which left a slow render with no feedback at all (#8095).
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.ROUTE_PROGRESS_TEST_URL;

test("route progress bar stays up through a render slower than 8 s", { skip: liveServerSkip("ROUTE_PROGRESS_TEST_URL"), timeout: 120_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const state = () => page.evaluate(() => ({
    path: location.pathname,
    bar: document.querySelector(".route-bar")?.getAttribute("data-state"),
    opacity: Number(getComputedStyle(document.querySelector(".route-bar")).opacity),
    status: document.querySelector('[role="status"][aria-live="polite"]')?.textContent ?? "",
  }));

  await page.goto(`${origin.origin}/config`);
  await page.getByRole("heading", { level: 1 }).waitFor();

  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let holding = false;
  t.after(() => release());
  await page.route("**/documents**", async (route) => {
    if (route.request().headers().rsc === "1") { holding = true; await held; }
    await route.continue().catch(() => {});
  });

  await page.locator('a[href="/documents"]:visible').first().click();
  await page.waitForTimeout(1_000);
  assert.ok(holding, "the navigation request was held");
  let now = await state();
  assert.equal(now.path, "/config");
  assert.equal(now.bar, "loading");
  assert.equal(now.status, "Loading page");

  await page.waitForTimeout(8_500);
  now = await state();
  assert.equal(now.path, "/config", "still waiting on the held render");
  assert.equal(now.bar, "slow", "the bar is still shown after 8 s");
  assert.ok(now.opacity > 0.3, `bar visible, opacity ${now.opacity}`);
  assert.equal(now.status, "Still loading page");

  release();
  await page.waitForURL("**/documents");
  await page.waitForFunction(() => document.querySelector(".route-bar")?.getAttribute("data-state") === "idle");
  assert.equal((await state()).status, "");

  // A link to the page already shown, written with a trailing slash, starts nothing.
  await page.evaluate(() => {
    const a = document.createElement("a");
    a.href = "/documents/";
    a.textContent = "same page";
    a.id = "same-page-link";
    a.addEventListener("click", (event) => event.preventDefault());
    document.body.append(a);
  });
  await page.locator("#same-page-link").click();
  assert.equal((await state()).bar, "idle");

  assert.deepEqual(errors, []);
});
