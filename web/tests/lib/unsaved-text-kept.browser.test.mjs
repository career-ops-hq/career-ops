// Text typed into an application answer or a template, and not saved, is still
// there after opening another page. Run by tests/browser-suites.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.UNSAVED_TEXT_TEST_URL;
const root = process.env.UNSAVED_TEXT_TEST_ROOT;
const skip = liveServerSkip("UNSAVED_TEXT_TEST_URL", "UNSAVED_TEXT_TEST_ROOT");
const TEMPLATES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../templates");

async function open(t) {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  context.setDefaultTimeout(15_000);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  return { context, page, origin: origin.origin };
}

// A link inside the app, not a page load: that is how the text was lost.
async function leave(page) {
  await page.getByRole("complementary").getByRole("link", { name: "Today", exact: true }).click();
  await page.waitForURL((next) => new URL(next).pathname === "/");
}

test("application answers", { skip, timeout: 120_000 }, async (t) => {
  const { context, page, origin } = await open(t);
  const report = path.join(root, "reports", "011-fixture-alpha.md");
  const panel = (p) => p.locator("section", { has: p.getByRole("heading", { name: "Application questions", exact: true }) }).last();
  const show = async (p) => { await p.goto(`${origin}/pipeline/11`); await panel(p).waitFor(); };
  const box = (p, i = 0) => panel(p).locator("ol textarea").nth(i);
  const saveIt = async (p) => { await panel(p).getByRole("button", { name: "Save", exact: true }).click(); await panel(p).getByRole("button", { name: "Saved", exact: true }).waitFor(); };
  const putBack = (p) => panel(p).getByText("aren't saved yet", { exact: false });

  await show(page);
  await panel(page).locator("textarea").last().fill("Why this team?\nWhat did you build?");
  await panel(page).getByRole("button", { name: "Add", exact: true }).click();
  await box(page).fill("The first saved answer.");
  await saveIt(page);

  // Typed, not saved, and the menu clicked.
  await box(page, 1).fill("A long answer about the build.");
  await panel(page).locator("textarea").last().fill("A question not added yet?");
  await leave(page);
  await show(page);
  assert.equal(await box(page, 1).inputValue(), "A long answer about the build.");
  assert.equal(await panel(page).locator("textarea").last().inputValue(), "A question not added yet?");
  await putBack(page).waitFor();
  assert.doesNotMatch(fs.readFileSync(report, "utf8"), /A long answer/);

  // A failed load leaves the draft for the next one, also when a box was used meanwhile.
  await page.route("**/api/answers?*", (route) => route.fulfill({ status: 500, json: { error: "Planted failure." } }));
  await show(page);
  await panel(page).locator("textarea").last().fill("Pasted meanwhile?");
  await page.unroute("**/api/answers?*");
  await panel(page).getByRole("button", { name: "Try loading the saved answers again" }).click();
  await box(page, 1).waitFor();
  assert.equal(await box(page, 1).inputValue(), "A long answer about the build.");
  assert.equal(await panel(page).locator("textarea").last().inputValue(), "A question not added yet?\nPasted meanwhile?");

  // Saved after coming back: the check against the saved version still accepts it.
  await panel(page).locator("textarea").last().fill("");
  await saveIt(page);
  assert.match(fs.readFileSync(report, "utf8"), /A long answer about the build\./);
  assert.equal(await putBack(page).count(), 0);
  await leave(page);
  // Looked at before the page opens again: opening it clears a draft that is already saved.
  assert.deepEqual(await page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.includes("answers-draft"))), []);
  await show(page);
  assert.equal(await putBack(page).count(), 0);

  // Discarded: the saved answers are back, and stay back.
  await box(page).fill("Not this.");
  await leave(page);
  await show(page);
  await panel(page).getByRole("button", { name: "Discard these changes" }).click();
  assert.equal(await box(page).inputValue(), "The first saved answer.");
  await leave(page);
  await show(page);
  assert.equal(await box(page).inputValue(), "The first saved answer.");
  assert.equal(await putBack(page).count(), 0);

  // Another tab saves meanwhile: its version is shown, and the unsaved text stays readable beside it.
  await box(page).fill("Typed in the first tab.");
  await leave(page);
  const other = await context.newPage();
  await show(other);
  assert.equal(await box(other).inputValue(), "The first saved answer.");
  await box(other).fill("Saved in the second tab.");
  await saveIt(other);
  await show(page);
  assert.equal(await box(page).inputValue(), "Saved in the second tab.");
  const left = panel(page).getByLabel("Your unsaved text");
  assert.equal(await left.inputValue(), "Why this team?\nTyped in the first tab.");
  // Typing on doesn't push the older text out.
  await box(page, 1).fill("Another edit.");
  await leave(page);
  await show(page);
  assert.equal(await box(page, 1).inputValue(), "Another edit.");
  assert.match(await left.inputValue(), /Typed in the first tab\./);
  await panel(page).getByRole("button", { name: "Throw this text away" }).click();
  await left.waitFor({ state: "detached" });
  await show(page);
  assert.equal(await left.count(), 0);

  // Retry pressed twice, and the older request fails last: what is typed after it is still kept.
  let asked = 0;
  let fail;
  const late = new Promise((resolve) => { fail = resolve; });
  await page.route("**/api/answers?*", async (route) => {
    asked++;
    if (asked === 3) return route.continue();
    if (asked === 2) await late;
    await route.fulfill({ status: 500, json: { error: "Planted failure." } });
  });
  await show(page);
  const retry = panel(page).getByRole("button", { name: "Try loading the saved answers again" });
  await retry.click();
  await retry.click();
  await box(page).waitFor();
  const failed = page.waitForResponse((response) => response.url().includes("/api/answers?") && response.status() === 500);
  fail();
  await (await failed).finished();
  await box(page).fill("Typed after the late failure.");
  await leave(page);
  await page.unroute("**/api/answers?*");
  await show(page);
  assert.equal(await box(page).inputValue(), "Typed after the late failure.");

  // With that text still unsaved, the report number goes to another job: its page shows none of it.
  fs.renameSync(report, path.join(root, "reports", "011-fixture-delta.md"));
  const tracker = path.join(root, "data", "applications.md");
  fs.writeFileSync(tracker, fs.readFileSync(tracker, "utf8").replaceAll("011-fixture-alpha", "011-fixture-delta"));
  await show(page);
  assert.equal(await box(page, 1).inputValue(), "A long answer about the build.");
  assert.equal(await putBack(page).count(), 0);
});

test("your own template", { skip, timeout: 120_000 }, async (t) => {
  const { page, origin } = await open(t);
  const dir = path.join(root, "data", "templates");
  const file = path.join(dir, "cv-template.mine.html");
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(TEMPLATES, "cv-template.html"), file);
  const gallery = page.locator("section", { has: page.locator("#cv-templates-heading") }).last();
  const box = gallery.getByLabel(/\(HTML\)$/);
  const card = gallery.getByText("You have unsaved changes here.", { exact: false });
  const show = async () => { await page.goto(`${origin}/config`); await gallery.getByRole("button", { name: "Edit", exact: true }).waitFor(); };
  const edit = async () => { await gallery.getByRole("button", { name: "Edit", exact: true }).click(); await gallery.locator("textarea:enabled:not([readonly])").waitFor(); };

  await show();
  await edit();
  const saved = await box.inputValue();
  await box.fill(`${saved}\n<!-- typed, not saved -->`);
  await leave(page);
  await show();
  await card.waitFor();
  await edit();
  assert.match(await box.inputValue(), /typed, not saved/);
  await gallery.getByText("aren't saved yet", { exact: false }).waitFor();
  await gallery.getByRole("button", { name: "Save", exact: true }).click();
  await gallery.getByText("Unsaved changes", { exact: true }).waitFor({ state: "detached" });
  assert.match(fs.readFileSync(file, "utf8"), /typed, not saved/);

  // A save that finishes after the page was left leaves nothing unsaved behind.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/templates/file", async (route) => { await held; await route.continue(); });
  await box.fill(`${await box.inputValue()}\n<!-- saved while leaving -->`);
  await gallery.getByRole("button", { name: "Save", exact: true }).click();
  await gallery.getByRole("button", { name: "Saving…" }).waitFor();
  await leave(page);
  release();
  await page.waitForFunction(() => !Object.keys(sessionStorage).some((key) => key.includes("template-draft")));
  assert.match(fs.readFileSync(file, "utf8"), /saved while leaving/);
  await page.unroute("**/api/templates/file");
  await show();
  await edit();

  // The reply to an earlier save must not remove the same text typed again over a newer save.
  let answer;
  const slow = new Promise((resolve) => { answer = resolve; });
  let first = true;
  await page.route("**/api/templates/file", async (route) => {
    if (!first) return route.continue();
    first = false;
    const response = await route.fetch();
    await slow;
    await route.fulfill({ response });
  });
  const stored = await box.inputValue();
  const again = `${stored}\n<!-- typed twice -->`;
  await box.fill(again);
  await gallery.getByRole("button", { name: "Save", exact: true }).click();
  while (!fs.readFileSync(file, "utf8").includes("typed twice")) await page.waitForTimeout(50);
  await leave(page);
  await page.getByRole("complementary").getByRole("link", { name: "Config", exact: true }).click();
  await edit();
  await box.fill(`${stored}\n<!-- newer save -->`);
  await gallery.getByRole("button", { name: "Save", exact: true }).click();
  await gallery.getByText("Unsaved changes", { exact: true }).waitFor({ state: "detached" });
  await box.fill(again);
  const replied = page.waitForResponse((response) => response.request().method() === "PUT");
  answer();
  await (await replied).finished();
  await leave(page);
  await page.unroute("**/api/templates/file");
  await show();
  await edit();
  assert.match(await box.inputValue(), /typed twice/);
  await gallery.getByRole("button", { name: "Discard these changes" }).click();

  // Changed elsewhere: the file's text is shown, the draft beside it.
  const now = await box.inputValue();
  await box.fill(`${now}\n<!-- second edit -->`);
  await leave(page);
  fs.appendFileSync(file, "\n<!-- by another program -->\n");
  await show();
  await edit();
  assert.match(await box.inputValue(), /by another program/);
  assert.doesNotMatch(await box.inputValue(), /second edit/);
  assert.match(await gallery.getByLabel("Your unsaved text").inputValue(), /second edit/);
  await gallery.getByRole("button", { name: "Throw this text away" }).click();

  // Discard and close means it.
  await box.fill("Nothing worth keeping");
  await gallery.getByRole("button", { name: "Discard and close" }).click();
  assert.equal(await card.count(), 0);
  await edit();
  assert.match(await box.inputValue(), /by another program/);

  // A template that does not load shows no draft, so closing it discards none.
  await box.fill(`${await box.inputValue()}\n<!-- third edit -->`);
  await leave(page);
  await show();
  await page.route("**/api/templates/file?*", (route) => route.fulfill({ status: 500, json: { error: "Planted failure." } }));
  await gallery.getByRole("button", { name: "Edit", exact: true }).click();
  await gallery.getByText("Planted failure.").waitFor();
  await gallery.getByRole("button", { name: "Close", exact: true }).click();
  await page.unroute("**/api/templates/file?*");

  // A rename or a delete would part the text from its template, so both wait.
  for (const name of ["Rename", "Delete"]) assert.equal(await gallery.getByRole("button", { name, exact: true }).isDisabled(), true, name);
  await edit();
  assert.match(await box.inputValue(), /third edit/);
  await gallery.getByRole("button", { name: "Discard and close" }).click();
  for (const name of ["Rename", "Delete"]) assert.equal(await gallery.getByRole("button", { name, exact: true }).isEnabled(), true, name);
});
