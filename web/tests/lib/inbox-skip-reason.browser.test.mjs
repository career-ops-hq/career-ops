// Live-browser regression for the "Why skip?" panel (disposable data only).
// tests/browser-suites.mjs starts the server and sets INBOX_SKIP_REASON_TEST_URL
// and INBOX_SKIP_REASON_TEST_ROOT.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.INBOX_SKIP_REASON_TEST_URL;
const root = process.env.INBOX_SKIP_REASON_TEST_ROOT;

test("a skip can say why, and undo takes the reason back", { skip: liveServerSkip("INBOX_SKIP_REASON_TEST_URL", "INBOX_SKIP_REASON_TEST_ROOT"), timeout: 120_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inbox-undo-fixture"), "utf8").trim(), "fictional-only");
  const reasons = path.join(root, "data/learning/skip-reasons.jsonl");
  const stored = () => fs.existsSync(reasons) ? fs.readFileSync(reasons, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const pipeline = () => fs.readFileSync(path.join(root, "data/pipeline.md"), "utf8");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const row = (company) => page.locator("li").filter({ hasText: company });
  const panel = page.getByRole("dialog", { name: /^Why skip / });
  const skipButton = (company) => row(company).getByTitle("Skip — hide from the inbox");
  async function until(check) {
    const start = Date.now();
    while (!await check()) {
      if (Date.now() - start > 15_000) assert.fail("UI did not reach expected state");
      await page.waitForTimeout(50);
    }
  }
  await page.goto(`${origin.origin}/pipeline`);

  // Esc cancels: the row stays, nothing is written and the button has focus again.
  await skipButton("Fixture Alpha").click();
  await panel.waitFor();
  await page.keyboard.type("not this");
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert.equal(await skipButton("Fixture Alpha").evaluate((el) => el === document.activeElement), true);
  assert.ok(!pipeline().includes("[x]"));

  // Words and clicks are stored apart. Inbox keys typed into the panel stay text.
  await skipButton("Fixture Alpha").click();
  await page.keyboard.type("jks: an agency");
  await page.getByRole("button", { name: "Salary too low", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "Salary too low", exact: true }).getAttribute("aria-pressed"), "true");
  // A picked reason looks different from the others.
  const colour = (name) => panel.getByRole("button", { name, exact: true }).evaluate((el) => getComputedStyle(el).backgroundColor);
  await until(async () => (await colour("Salary too low")) === (await colour("Skip and save reason")));
  assert.notEqual(await colour("Salary too low"), await colour("Company culture"));
  await page.getByRole("button", { name: "Skip and save reason", exact: true }).click();
  await until(() => stored().length === 1);
  const [entry] = stored();
  assert.deepEqual({ ...entry, date: "" }, { url: "https://example.com/fixture-alpha", date: "", text: "jks: an agency", picks: ["salary_too_low"], company: "Fixture Alpha", role: "Engineer" });
  assert.ok(pipeline().includes("[x] https://example.com/fixture-alpha"));

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await skipButton("Fixture Alpha").waitFor();
  await until(() => stored().length === 0);
  assert.ok(pipeline().includes("[ ] https://example.com/fixture-alpha"));

  // x opens the same panel, and Enter on an empty panel is a plain skip.
  await page.locator("h1").first().click();
  await page.keyboard.press("x");
  await until(async () => (await page.locator("li.ring-2").count()) === 1);
  await page.keyboard.press("x");
  await panel.waitFor();
  assert.equal(await panel.getByRole("textbox").inputValue(), "");
  await page.keyboard.press("Enter");
  await until(() => pipeline().includes("[x]"));
  assert.deepEqual(stored(), []);

  // On a phone the panel fits the screen and its buttons are big enough to tap.
  await page.setViewportSize({ width: 390, height: 844 });
  const left = pipeline().includes("[x] https://example.com/fixture-alpha") ? "Fixture Beta" : "Fixture Alpha";
  await skipButton(left).click();
  await panel.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  for (const button of await panel.getByRole("button").all()) assert.ok((await button.boundingBox()).height >= 44);

  // The row is skipped even when its reason is not saved, and the page says so.
  await page.route("**/api/inbox/skip", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), reasonFailed: true } });
  });
  await page.keyboard.type("reason");
  await page.keyboard.press("Enter");
  await page.getByRole("alert").filter({ hasText: "the reason was not saved" }).waitFor();

  // An undo that leaves the reason behind stays on screen for another try, and a
  // finished undo also clears the message about the reason. The held lock makes the
  // server's own removal fail.
  await page.unrouteAll({ behavior: "wait" });
  assert.equal(stored().length, 1);
  const lock = path.join(root, "data/learning/.lock");
  fs.mkdirSync(lock);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "The skip reason could not be removed" }).waitFor();
  assert.equal(stored().length, 1);
  fs.rmdirSync(lock);
  await page.getByRole("button", { name: "Retry undo", exact: true }).click();
  await skipButton(left).waitFor();
  assert.equal(await page.getByRole("alert").filter({ hasText: /reason/ }).count(), 0);
  assert.deepEqual(stored(), []);
  assert.deepEqual(errors, []);
});
