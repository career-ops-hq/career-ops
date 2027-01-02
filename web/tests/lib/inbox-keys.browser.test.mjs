// Live-browser regression for the inbox keys (disposable data only).
// Generate a root with node tests/fixtures/inbox-undo.mjs, start the web server
// with CAREER_OPS_ROOT set to it, then set INBOX_KEYS_TEST_URL and
// INBOX_KEYS_TEST_ROOT. tests/browser-suites.mjs does all of that.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.INBOX_KEYS_TEST_URL;
const root = process.env.INBOX_KEYS_TEST_ROOT;

test("inbox keys act on the cursor row and on checked rows", { skip: liveServerSkip("INBOX_KEYS_TEST_URL", "INBOX_KEYS_TEST_ROOT"), timeout: 120_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inbox-undo-fixture"), "utf8").trim(), "fictional-only");
  const pipeline = path.join(root, "data/pipeline.md");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const row = (company) => page.locator("li").filter({ hasText: company });
  async function until(check) {
    const start = Date.now();
    while (!await check()) {
      if (Date.now() - start > 15_000) assert.fail("UI did not reach expected state");
      await page.waitForTimeout(50);
    }
  }

  await page.goto(`${origin.origin}/pipeline`);
  await row("Fixture Beta").getByRole("checkbox").waitFor();

  // With no row under the cursor, x only places the cursor. Nothing is skipped.
  await page.locator("h1").first().click();
  await page.keyboard.press("x");
  await until(async () => (await page.locator("li.ring-2").count()) === 1);
  await page.waitForTimeout(300);
  assert.ok(!fs.readFileSync(pipeline, "utf8").includes("[x]"), "x without a cursor skips nothing");

  // Focus stays on a checkbox after a click. Shift+X must still skip the checked row.
  await row("Fixture Beta").getByRole("checkbox").click();
  await page.keyboard.press("Shift+X");
  await until(() => fs.readFileSync(pipeline, "utf8").includes("[x] https://example.com/fixture-beta"));
  await until(async () => (await row("Fixture Beta").count()) === 0);
  assert.ok(fs.readFileSync(pipeline, "utf8").includes("[ ] https://example.com/fixture-alpha"));
  assert.deepEqual(errors, []);
});

test("an unscored needs-review row keeps its review link and row-level Skip", { skip: liveServerSkip("INBOX_KEYS_TEST_URL", "INBOX_KEYS_TEST_ROOT"), timeout: 60_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inbox-undo-fixture"), "utf8").trim(), "fictional-only");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const posting = "https://example.com/fixture-alpha";
  await page.addInitScript(({ posting }) => {
    localStorage.setItem("career-ops:jobs", JSON.stringify([{
      id: "review-fixture", title: "Fictional evaluation", kind: "evaluate", input: posting,
      status: "gated", gate: { reason: "dealbreaker", message: "Review the location rule.", confirmationRequired: true },
      text: "", steps: [], startedAt: 1, endedAt: 2,
    }]));
  }, { posting });
  const restore = () => page.request.post(`${origin.origin}/api/inbox/skip`, { data: { url: posting, done: false } });
  assert.equal((await restore()).ok(), true);
  t.after(async () => { try { await restore(); } finally { await browser.close(); } });
  await page.goto(`${origin.origin}/pipeline`);
  const row = page.locator("li").filter({ hasText: "Fixture Alpha" });
  await row.getByRole("link", { name: "Needs review", exact: true }).waitFor();
  const text = await row.innerText();
  assert.match(text, /Held for review\./);
  assert.doesNotMatch(text, /not scored/i);
  assert.equal(await row.locator('a[href="/jobs/review-fixture"]').count(), 1);
  const skip = row.getByRole("button", { name: /Skip Fixture Alpha/ });
  assert.equal(await skip.count(), 1, "an unscored review row keeps its Skip button");
  const [response] = await Promise.all([
    page.waitForResponse(response => response.url() === `${origin.origin}/api/inbox/skip` && response.request().method() === "POST"),
    skip.click(),
  ]);
  assert.equal(response.ok(), true);
  await row.waitFor({ state: "hidden" });
  assert.match(fs.readFileSync(path.join(root, "data/pipeline.md"), "utf8"), /\[x\] https:\/\/example\.com\/fixture-alpha/);
});

test("a needs-review row follows the newest attempt, and unreadable ledgers keep the page", { skip: liveServerSkip("INBOX_KEYS_TEST_URL", "INBOX_KEYS_TEST_ROOT"), timeout: 60_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inbox-undo-fixture"), "utf8").trim(), "fictional-only");
  const posting = "https://example.com/fixture-alpha";
  const holdAt = Date.parse("2026-12-02T00:00:00Z");
  const batch = path.join(root, "batch");
  // A directory at a ledger's path is a file that exists and cannot be read.
  const ledgers = ["scan-runs.tsv", "portal-health.tsv"].map((name) => path.join(root, "data", name));
  // Registered first: a Chrome that fails to launch must not leave the directories behind.
  const made = [];
  let browser;
  t.after(async () => {
    await browser?.close();
    fs.rmSync(path.join(batch, "batch-state.tsv"), { force: true });
    for (const ledger of made) fs.rmdirSync(ledger);
  });
  fs.mkdirSync(batch, { recursive: true });
  for (const ledger of ledgers) {
    fs.mkdirSync(ledger);
    made.push(ledger);
  }
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.addInitScript(({ posting, holdAt }) => {
    localStorage.setItem("career-ops:jobs", JSON.stringify([{
      id: "review-fixture", title: "Fictional evaluation", kind: "evaluate", input: posting,
      status: "gated", gate: { reason: "dealbreaker", message: "Review the location rule.", confirmationRequired: true },
      text: "", steps: [], startedAt: holdAt, endedAt: holdAt + 1,
    }]));
  }, { posting, holdAt });
  // A batch attempt newer than the browser hold ends it, and the review link with it.
  const rowText = async (status, startedAt, error, { held = false } = {}) => {
    fs.writeFileSync(path.join(batch, "batch-state.tsv"), [
      "id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries",
      `1\t${posting}\t${status}\t${startedAt}\t-\t-\t-\t${error}\t0`,
    ].join("\n"));
    await page.goto(`${origin.origin}/pipeline`);
    const row = page.locator("li").filter({ hasText: "Fixture Alpha" });
    const review = row.getByRole("link", { name: "Needs review", exact: true });
    await row.getByText(held ? "Held for review." : status === "failed" ? "Scoring failed." : "Not scored yet").waitFor();
    assert.equal(await review.count(), held ? 1 : 0);
    return row.innerText();
  };

  const failed = await rowText("failed", "2026-12-03T00:00:00Z", "worker exited 1");
  assert.match(failed, /Scoring failed\. Save it and score the shortlist to retry\./);
  assert.doesNotMatch(failed, /Open Needs review/);
  const health = await page.getByRole("list", { name: "Pipeline health" }).innerText();
  assert.match(health, /scan-runs\.tsv could not be read/);
  assert.match(health, /portal-health\.tsv could not be read/);

  const held = await rowText("needs_confirmation", "2026-12-01T00:00:00Z", "Which agency?", { held: true });
  assert.match(held, /Held for review\./);
  assert.doesNotMatch(held, /Which agency/);

  assert.match(await rowText("completed", "2026-12-03T00:00:00Z", "-"), /Not scored yet/);
});

test("x on the last row keeps the cursor row in view", { skip: liveServerSkip("INBOX_KEYS_TEST_URL", "INBOX_KEYS_TEST_ROOT"), timeout: 60_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inbox-undo-fixture"), "utf8").trim(), "fictional-only");
  const pipeline = path.join(root, "data/pipeline.md");
  const original = fs.readFileSync(pipeline, "utf8");
  const rows = Array.from({ length: 8 }, (_, i) => `- [ ] https://example.com/last-row-${i} | Fixture Row ${i} | Engineer`);
  t.after(() => fs.writeFileSync(pipeline, original));
  fs.writeFileSync(pipeline, `## Pending\n\n${rows.join("\n")}\n`);
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 400 } });
  await page.goto(`${origin.origin}/pipeline`);
  const items = page.locator("li").filter({ hasText: "Fixture Row" });
  await items.nth(7).waitFor();
  await page.locator("h1").first().click();
  for (let i = 0; i < 8; i++) await page.keyboard.press("j");
  await page.locator('li.ring-2[data-triage-index="7"]').waitFor();
  await page.evaluate(() => document.querySelector("h1").scrollIntoView());
  await page.keyboard.press("x");
  await items.nth(7).waitFor({ state: "detached" });
  const cursorRow = page.locator('li.ring-2[data-triage-index="6"]');
  await cursorRow.waitFor();
  await page.waitForTimeout(500);
  const box = await cursorRow.boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 400, `cursor row is off screen at y=${box.y}`);
});

test("a key pressed in the assistant panel leaves the inbox behind it alone", { skip: liveServerSkip("INBOX_KEYS_TEST_URL", "INBOX_KEYS_TEST_ROOT"), timeout: 60_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inbox-undo-fixture"), "utf8").trim(), "fictional-only");
  const pipeline = path.join(root, "data/pipeline.md");
  const original = fs.readFileSync(pipeline, "utf8");
  const rows = Array.from({ length: 3 }, (_, i) => `- [ ] https://example.com/panel-row-${i} | Fixture Panel ${i} | Engineer`);
  const pending = `## Pending\n\n${rows.join("\n")}\n`;
  t.after(() => fs.writeFileSync(pipeline, original));
  fs.writeFileSync(pipeline, pending);
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin.origin}/pipeline`);
  const items = page.locator("li").filter({ hasText: "Fixture Panel" });
  await items.nth(2).waitFor();
  await page.locator("h1").first().click();
  await page.keyboard.press("j");
  await page.locator('li.ring-2[data-triage-index="0"]').waitFor();

  // The panel is not a dialog, and it stays open over the list. A key on one
  // of its buttons is not for the posting under the cursor.
  await page.getByRole("button", { name: "Ask the assistant", exact: true }).click();
  const panel = page.getByRole("region", { name: "Assistant", exact: true });
  await panel.getByRole("textbox", { name: "Message to assistant", exact: true }).waitFor();
  const close = panel.getByRole("button", { name: "Close assistant", exact: true });
  await close.focus();
  assert.equal(await close.evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press("x");
  await page.keyboard.press("j");
  await page.waitForTimeout(400);
  assert.equal(fs.readFileSync(pipeline, "utf8"), pending, "x in the panel skips nothing");
  assert.equal(await items.count(), 3);
  assert.equal(await page.locator('li.ring-2[data-triage-index="0"]').count(), 1, "j in the panel does not move the cursor");

  // Closing the panel puts focus back on the page, where the keys act again.
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  await page.keyboard.press("x");
  const start = Date.now();
  while (!fs.readFileSync(pipeline, "utf8").includes("[x] https://example.com/panel-row-0")) {
    if (Date.now() - start > 15_000) assert.fail("x did not skip the cursor row once the panel was closed");
    await page.waitForTimeout(50);
  }
  assert.deepEqual(errors, []);
});
