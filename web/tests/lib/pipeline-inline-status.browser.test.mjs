// Optional live-browser regression suite (run explicitly from web/tests/lib).
// Run a local web server with
// CAREER_OPS_ROOT set to a disposable fixture directory, then set
// PIPELINE_STATUS_TEST_URL and PIPELINE_STATUS_TEST_ROOT when running this file.
// Generate that directory with: node tests/fixtures/pipeline-status.mjs
// The marker and fictional-only rows guard against testing a personal tracker.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";
import { testBrowserChannel } from "../helpers/browser-channel.mjs";

const url = process.env.PIPELINE_STATUS_TEST_URL;
const root = process.env.PIPELINE_STATUS_TEST_ROOT;

test("inline Pipeline status browser flow (disposable data only)", { skip: liveServerSkip("PIPELINE_STATUS_TEST_URL", "PIPELINE_STATUS_TEST_ROOT"), timeout: 120_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inline-status-fixture"), "utf8").trim(), "fictional-only");
  const tracker = path.join(root, "data/applications.md");
  const initial = fs.readFileSync(tracker, "utf8");
  assert.ok(initial.includes("Fixture Alpha") && initial.includes("Fixture Beta") && initial.includes("Fixture Gamma"));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: testBrowserChannel(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Missing fixture resources and the deliberately injected HTTP 503 are
  // network errors, not React/runtime errors. Still fail on console exceptions.
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource:")) errors.push(message.text());
  });
  const posts = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/status") && request.method() === "POST") posts.push(request.postDataJSON());
  });
  // On a slow runner the page can hold a second, hidden copy of the table for a
  // moment: rows and edit buttons are matched only where they are visible.
  const visibleRows = page.locator("tbody tr").filter({ visible: true });
  const editButtons = page.getByRole("button", { name: /^Edit status/ }).filter({ visible: true });
  const row = (n) => visibleRows.filter({ has: page.getByRole("link", { name: `#${n}`, exact: true }) });
  const tab = (name) => page.getByRole("button", { name: new RegExp(`^${name} \\d+$`) });
  const edit = (n) => row(n).getByRole("button", { name: /^Edit status/ });
  const select = (n) => row(n).getByRole("combobox");
  async function until(check) {
    const start = Date.now();
    while (!await check()) {
      if (Date.now() - start > 15_000) assert.fail("UI did not reach expected state");
      await page.waitForTimeout(50);
    }
  }

  await page.goto(`${origin.origin}/pipeline?tab=ALL`);
  await edit(11).waitFor();
  await until(async () => await visibleRows.count() === 3);
  assert.equal(await visibleRows.count(), 3);
  assert.equal(await editButtons.count(), 3);

  await t.test("pencil, Cancel, Escape and same-value selection do not write", async () => {
    await edit(11).focus();
    await page.keyboard.press("Enter");
    assert.equal(await select(11).evaluate((element) => document.activeElement === element), true);
    // One editor open in the table. The score-floor menu above it is a combobox too.
    assert.equal(await page.locator("tbody").getByRole("combobox").count(), 1);
    await select(11).selectOption("Evaluated");
    await row(11).getByRole("button", { name: /^Cancel editing/ }).click();
    await edit(11).waitFor();
    await until(() => edit(11).evaluate((element) => document.activeElement === element));
    await edit(11).click();
    await select(11).press("Escape");
    await until(() => edit(11).evaluate((element) => document.activeElement === element));
    assert.equal(posts.length, 0);
    assert.equal(fs.readFileSync(tracker, "utf8"), initial);
  });

  await t.test("sorting preserves the open editor and other rows remain usable", async () => {
    await edit(11).click();
    await page.getByRole("button", { name: "company", exact: true }).click();
    await page.waitForURL(/sort=company/);
    await select(11).waitFor();
    assert.equal(await row(12).getByRole("combobox").count(), 0);
    await select(11).press("Escape");
  });

  await t.test("failed save disables its controls, then rolls back with an accessible error", async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/status", async (route) => {
      await gate;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Fixture tracker busy; retry shortly" }) });
    });
    await edit(11).click();
    await select(11).selectOption("Applied");
    await row(11).getByRole("button", { name: "Yes, mark applied" }).click();
    assert.equal(await select(11).isDisabled(), true);
    assert.equal(await row(11).getByRole("button", { name: /^Cancel editing/ }).isDisabled(), true);
    assert.equal(await edit(12).isEnabled(), true);
    await page.getByPlaceholder("Search company or role…").fill("Fixture");
    release();
    await row(11).getByRole("alert").waitFor();
    assert.equal(await select(11).inputValue(), "Evaluated");
    assert.equal(await select(11).getAttribute("aria-invalid"), "true");
    assert.equal(fs.readFileSync(tracker, "utf8"), initial);
    await select(11).press("Escape");
    await page.unroute("**/api/status");
  });

  await t.test("confirmed save updates filtered rows/counts before refresh, then persists", async (subtest) => {
    await tab("EVALUATED").click();
    await page.waitForURL(/tab=EVALUATED/);
    await edit(11).waitFor();
    let release;
    let held = false;
    const gate = new Promise((resolve) => { release = resolve; });
    subtest.after(async () => { release(); await page.unrouteAll({ behavior: "wait" }); });
    await page.route("**/pipeline?**", async (route) => {
      // Delay the server refresh, not the POST: confirmed UI feedback should
      // already move the row and counts while the fresh RSC payload is pending.
      if (route.request().headers().rsc === "1") { held = true; await gate; }
      await route.continue();
    });
    await edit(11).click();
    await select(11).selectOption("Applied");
    await row(11).getByRole("button", { name: "Yes, mark applied" }).click();
    await until(() => row(11).count().then((count) => count === 0));
    await until(() => tab("EVALUATED").innerText().then((text) => /^EVALUATED\s+1$/.test(text)));
    assert.match(await tab("APPLIED").innerText(), /^APPLIED\s+2$/);
    assert.equal(await tab("EVALUATED").evaluate((element) => document.activeElement === element), true);
    await until(() => held);
    assert.match(fs.readFileSync(tracker, "utf8"), /Fixture Alpha.*Applied/);
    release();
    await page.unrouteAll({ behavior: "wait" });
    await page.reload();
    assert.equal(await row(11).count(), 0);
    await tab("APPLIED").click();
    await edit(11).waitFor();
    assert.match(await row(11).innerText(), /Applied/);
    assert.match(fs.readFileSync(path.join(root, "data/status-log.tsv"), "utf8"), /11\t.*Evaluated\tApplied\tweb/);
  });

  await t.test("search during a delayed save cannot apply its response to a different row", async () => {
    await tab("ALL").click();
    await edit(13).waitFor();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/status", async (route) => { await gate; await route.continue(); });
    await edit(13).click();
    await select(13).selectOption("Interview");
    const search = page.getByPlaceholder("Search company or role…");
    await search.fill("Fixture Beta");
    // The table filters on a deferred copy of the search (#5504), so the row
    // leaves on a later render, not on the keystroke.
    await until(() => row(13).count().then((count) => count === 0));
    release();
    await until(() => fs.readFileSync(tracker, "utf8").includes("3.6/5 | Interview"));
    await page.unroute("**/api/status");
    assert.match(await row(12).innerText(), /Applied/);
    await search.fill("");
    await until(() => row(13).innerText().then((text) => text.includes("Interview")));
    // The rows follow the box at once, the address only after a pause and an
    // answer from the server. The next test reloads: with "Fixture Beta" still
    // in the address, #13 would stay hidden.
    await page.waitForURL((value) => !value.searchParams.has("q"));
  });

  await t.test("independent row saves may finish out of order without crossing identities", async (subtest) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    subtest.after(async () => { release(); await page.unrouteAll({ behavior: "wait" }); });
    await page.route("**/api/status", async (route) => {
      if (route.request().postDataJSON().n === "12") await gate;
      await route.continue();
    });
    await edit(12).click();
    await select(12).selectOption("Offer");
    await edit(13).click();
    await select(13).selectOption("Rejected");
    await until(() => row(13).innerText().then((text) => text.includes("Rejected")));
    assert.equal(await select(12).isDisabled(), true);
    release();
    // Both writes, not just the gated one: a reload while #13's save is still
    // in flight drops it, and the row then reads its old status.
    await until(() => {
      const text = fs.readFileSync(tracker, "utf8");
      return text.includes("3.8/5 | Offer") && text.includes("3.6/5 | Rejected");
    });
    await page.unrouteAll({ behavior: "wait" });
    await page.reload();
    assert.match(await row(12).innerText(), /Offer/);
    assert.match(await row(13).innerText(), /Rejected/);
  });

  await t.test("detail-page dropdown retains the saved animation and persists", async () => {
    await page.goto(`${origin.origin}/pipeline/11`);
    const detailSelect = page.getByLabel("status", { exact: true });
    await detailSelect.waitFor();
    assert.equal(await detailSelect.inputValue(), "Applied");
    assert.equal(await page.getByRole("button", { name: /^Edit status/ }).count(), 0);
    await detailSelect.selectOption("Responded");
    await page.locator(".animate-terminal-popup").filter({ hasText: "saved" }).waitFor();
    await page.reload();
    assert.equal(await detailSelect.inputValue(), "Responded");
  });

  await t.test("status sorting keeps the keyboard cursor on the same application", async () => {
    await page.goto(`${origin.origin}/pipeline?tab=ALL&sort=status&dir=1&closed=1`);
    await edit(11).waitFor();
    await page.keyboard.press("k");
    assert.equal(await row(11).getAttribute("data-tracker-cursor"), "true");
    await page.keyboard.press("7");
    await until(async () => (await visibleRows.first().innerText()).includes("Fixture Alpha"));
    assert.equal(await row(11).getAttribute("data-tracker-cursor"), "true");
    await until(() => fs.readFileSync(tracker, "utf8").includes("4.2/5 | Discarded"));
    await page.keyboard.press("4");
    await until(() => fs.readFileSync(tracker, "utf8").includes("4.2/5 | Interview"));
    assert.equal(await row(11).getAttribute("data-tracker-cursor"), "true");
    assert.match(await row(12).innerText(), /Offer/);
    assert.match(await row(13).innerText(), /Rejected/);
  });

  await t.test("narrow-screen editor stays reachable by horizontal scroll; inbox has no editor", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin.origin}/pipeline?tab=ALL`);
    await edit(11).click();
    await select(11).waitFor();
    assert.equal(await select(11).evaluate((element) => element.getBoundingClientRect().height >= 44), true);
    assert.equal(await row(11).getByRole("button", { name: /^Cancel editing/ }).evaluate((element) => element.getBoundingClientRect().height >= 44), true);
    await select(11).press("Escape");
    await tab("INBOX").click();
    await page.waitForURL((value) => !value.searchParams.has("tab"));
    await until(async () => await editButtons.count() === 0);
    assert.equal(await editButtons.count(), 0);
  });
  assert.deepEqual(errors, []);
});
