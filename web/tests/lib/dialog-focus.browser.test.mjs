// Optional Chrome regression: start the local web server against the
// pipeline-status fixture (its Applied row gives /followups an entry), then
// DIALOG_FOCUS_TEST_URL=http://127.0.0.1:3000 node --test this-file.mjs.
// Every mutating API is intercepted; no CLI or real data write is invoked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.DIALOG_FOCUS_TEST_URL;
test("Modal dialogs take focus, trap Tab, close on Escape and return focus", { skip: liveServerSkip("DIALOG_FOCUS_TEST_URL"), timeout: 120_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const unexpected = [];
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.route("**/api/**", (route) => {
    if (route.request().method() === "GET") return route.continue();
    unexpected.push(route.request().url());
    return route.abort();
  });
  await page.route("**/api/version", (route) => route.fulfill({ json: { version: "web 0.0.0-fixture", coreVersion: "0.0.0", channel: "alpha", sha: "fixture" } }));
  await page.route("https://api.github.com/**", (route) => route.fulfill({ json: { total_count: 0, items: [] } }));

  async function until(check, message) {
    for (let i = 0; i < 200; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail(message);
  }
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement);

  async function assertModalKeyboard(path, findOpener, name) {
    await page.goto(`${origin.origin}${path}`);
    const opener = findOpener();
    await opener.waitFor();
    await opener.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name });
    await dialog.waitFor();
    const holdsFocus = () => dialog.evaluate((el) => el.contains(document.activeElement));
    await until(holdsFocus, "focus moves into the dialog when it opens");
    for (let i = 1; i <= 15; i++) {
      await page.keyboard.press("Tab");
      assert.equal(await holdsFocus(), true, `focus is still inside the dialog after Tab ${i}`);
    }
    for (let i = 1; i <= 5; i++) {
      await page.keyboard.press("Shift+Tab");
      assert.equal(await holdsFocus(), true, `focus is still inside the dialog after Shift+Tab ${i}`);
    }
    await page.keyboard.press("Escape");
    await until(async () => (await dialog.count()) === 0, "Escape closes the dialog");
    await until(() => focused(opener), "focus returns to the control that opened the dialog");
  }

  const row = () => page.locator("tbody tr", { hasText: "Fixture Beta" });
  await t.test("Log follow-up", () =>
    assertModalKeyboard("/followups", () => row().getByRole("button", { name: "Log follow-up for Fixture Beta", exact: true }), /Log follow-up.*Fixture Beta/));
  await t.test("Next follow-up date", () =>
    assertModalKeyboard("/followups", () => row().getByRole("button", { name: "Next date for Fixture Beta", exact: true }), /Pin next follow-up.*Fixture Beta/));
  await t.test("Next follow-up date field takes a key and Tab stays in the dialog", async () => {
    await page.goto(`${origin.origin}/followups`);
    const opener = row().getByRole("button", { name: "Next date for Fixture Beta", exact: true });
    await opener.waitFor();
    await opener.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: /Pin next follow-up.*Fixture Beta/ });
    await dialog.waitFor();
    const date = dialog.locator("input[type='date']");
    await until(() => focused(date), "the date field takes focus");
    const before = await date.inputValue();
    await page.keyboard.press("ArrowUp");
    await until(async () => (await date.inputValue()) !== before, "ArrowUp edits the date");
    await page.keyboard.press("Tab");
    assert.equal(await dialog.evaluate((el) => el.contains(document.activeElement)), true);
    await page.keyboard.press("Escape");
    await until(async () => (await dialog.count()) === 0, "Escape closes the date dialog");
  });
  await t.test("Report a bug", () =>
    assertModalKeyboard("/", () => page.getByRole("button", { name: "Report a bug", exact: true }), /Report a bug/));
  // The Report a bug pill sits above the other dialogs' overlays, so it can open
  // a second dialog on top of one that is still open (#9716).
  await t.test("A dialog opened over another one owns focus and Escape until it closes", async () => {
    const errors = [];
    const onPageError = (error) => errors.push(error.message);
    page.on("pageerror", onPageError);
    await page.goto(`${origin.origin}/followups`);
    const opener = row().getByRole("button", { name: "Log follow-up for Fixture Beta", exact: true });
    await opener.waitFor();
    await opener.focus();
    await page.keyboard.press("Enter");
    const lower = page.getByRole("dialog", { name: /Log follow-up.*Fixture Beta/ });
    await lower.waitFor();
    await page.getByRole("button", { name: "Report a bug", exact: true }).click();
    const upper = page.getByRole("dialog", { name: /Report a bug/ });
    await upper.waitFor();
    const holdsFocus = (dialog) => dialog.evaluate((el) => el.contains(document.activeElement));
    await until(() => holdsFocus(upper), "focus moves into the dialog on top");
    for (const key of ["Tab", "Shift+Tab"]) {
      for (let i = 1; i <= 8; i++) {
        await page.keyboard.press(key);
        assert.equal(await holdsFocus(upper), true, `focus is still inside the top dialog after ${key} ${i}`);
      }
    }
    await page.keyboard.press("Escape");
    await until(async () => (await upper.count()) === 0, "Escape closes the top dialog");
    assert.equal(await lower.count(), 1, "the same Escape leaves the dialog below open");
    await until(() => holdsFocus(lower), "focus returns to the dialog below");
    await page.keyboard.press("Tab");
    assert.equal(await holdsFocus(lower), true, "the dialog below traps Tab again");
    await page.keyboard.press("Escape");
    await until(async () => (await lower.count()) === 0, "a second Escape closes the dialog below");
    await until(() => focused(opener), "focus returns to the control that opened the first dialog");
    page.off("pageerror", onPageError);
    assert.deepEqual(errors, []);
  });
  assert.deepEqual(unexpected, []);
});

// The first finished evaluation opens "Your first score" by itself, once ever,
// so it can arrive while the user has a dialog open.
test("Your first score waits until no other dialog is open", { skip: liveServerSkip("DIALOG_FOCUS_TEST_URL"), timeout: 120_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());

  // Starts an evaluation on the home page; finish() ends it. No AI is called.
  async function evaluating() {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(15_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem("career-ops:config", JSON.stringify({ cliId: "fixture-cli" })));
    await page.route("**/api/**", (route) => (route.request().method() === "GET"
      ? route.continue() : route.fulfill({ status: 400, json: { error: "Fixture blocks writes" } })));
    await page.route("https://api.github.com/**", (route) => route.fulfill({ json: { total_count: 0, items: [] } }));
    await page.route("**/api/version", (route) => route.fulfill({ json: { version: "web 0.0.0-fixture", coreVersion: "0.0.0", channel: "alpha", sha: "fixture" } }));
    await page.route("**/api/clis", (route) => route.fulfill({ json: { clis: [{ id: "fixture-cli", installed: true }] } }));
    await page.route("**/api/runs/save", (route) => route.fulfill({ json: { ok: true } }));
    let release;
    const released = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/run", async (route) => {
      await released;
      const events = [{ type: "text", text: "VERDICT: 4/5 — Fictional match\n" }, { type: "done", tokens: 100 }];
      await route.fulfill({ contentType: "text/plain", body: events.map((event) => JSON.stringify(event) + "\n").join("") });
    });
    await page.goto(`${origin.origin}/`);
    await page.getByPlaceholder("Paste a job URL to evaluate…").fill("https://example.com/fixture-job");
    const started = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/run");
    await page.getByRole("button", { name: "Evaluate", exact: true }).click();
    await started;
    const until = (check, arg) => page.waitForFunction(check, arg);
    return {
      page,
      errors,
      score: page.getByRole("dialog", { name: "Your first score", exact: true }),
      seen: () => page.evaluate(() => localStorage.getItem("career-ops:first-score-seen")),
      async finish() {
        release();
        await until(() => JSON.parse(localStorage.getItem("career-ops:jobs") || "[]")[0]?.status === "done");
        await page.waitForTimeout(300); // the score window takes focus 40ms after it opens
      },
      focusIn: (name) => until((text) => {
        const dialog = document.activeElement?.closest("[role='dialog']");
        const title = dialog?.getAttribute("aria-label") ?? document.getElementById(dialog?.getAttribute("aria-labelledby"))?.textContent;
        return title?.includes(text);
      }, name),
    };
  }

  // The user's dialog is undisturbed, one Escape closes it alone, and then the
  // score shows, is reachable by keyboard and closes on an Escape of its own.
  async function assertScoreWaits({ page, errors, score, seen, finish, focusIn }, dialog, field, opener) {
    await field.fill("typed before");
    await finish();
    assert.equal(await score.count(), 0, "the score does not open while the dialog is open");
    await page.keyboard.type(" and after");
    assert.equal(await field.inputValue(), "typed before and after", "the finished evaluation leaves typing alone");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await score.waitFor();
    assert.equal(await seen(), null, "that Escape does not mark the score as seen");
    await focusIn("Your first score");
    for (let i = 1; i <= 5; i++) {
      await page.keyboard.press("Tab");
      assert.equal(await score.evaluate((el) => el.contains(document.activeElement)), true, `focus is still in the score window after Tab ${i}`);
    }
    await page.keyboard.press("Escape");
    await score.waitFor({ state: "detached" });
    assert.equal(await seen(), "1");
    assert.equal(await opener.evaluate((el) => el === document.activeElement), true, "focus returns to the control that opened the dialog");
    assert.deepEqual(errors, []);
    await page.close();
  }

  const reportBug = (page) => page.getByRole("button", { name: "Report a bug", exact: true });
  const bugDialog = (page) => page.getByRole("dialog", { name: /Report a bug/ });

  await t.test("Report a bug, which lies above the score window", async () => {
    const run = await evaluating();
    await reportBug(run.page).click();
    await bugDialog(run.page).waitFor();
    await assertScoreWaits(run, bugDialog(run.page), bugDialog(run.page).getByRole("textbox"), reportBug(run.page));
  });

  await t.test("a new scheduled scan, which lies below it", async () => {
    const run = await evaluating();
    await run.page.getByRole("link", { name: "Scheduled scans", exact: true }).click();
    const opener = run.page.getByRole("button", { name: "New scheduled scan", exact: true }).first(); // an empty list has one too
    await opener.click();
    const dialog = run.page.getByRole("dialog", { name: "Create Scheduled Scan" });
    await assertScoreWaits(run, dialog, dialog.getByPlaceholder("e.g. Roles matching my profile"), opener);
  });

  await t.test("a dialog that opens over the score window hides it until it closes", async () => {
    const { page, errors, score, seen, finish, focusIn } = await evaluating();
    // Report a bug collects its details before it opens; the score arrives meanwhile.
    let collected;
    const collecting = new Promise((resolve) => { collected = resolve; });
    await page.route("**/api/report/shape", async (route) => { await collecting; await route.continue(); });
    await reportBug(page).click();
    await finish();
    await score.waitFor();
    await focusIn("Your first score");
    collected();
    await bugDialog(page).waitFor();
    await score.waitFor({ state: "detached" });
    assert.equal(await bugDialog(page).getByRole("textbox").evaluate((el) => el === document.activeElement), true, "the dialog keeps the focus it took");
    await page.keyboard.press("Escape");
    await bugDialog(page).waitFor({ state: "detached" });
    await score.waitFor();
    assert.equal(await seen(), null);
    await focusIn("Your first score");
    await page.keyboard.press("Escape");
    await score.waitFor({ state: "detached" });
    assert.equal(await seen(), "1");
    assert.deepEqual(errors, []);
    await page.close();
  });
});
