// Live-browser regression for the CV Match "What I did" notes (disposable data
// only). tests/browser-suites.mjs starts the server and sets
// MATCH_NOTES_TEST_URL and MATCH_NOTES_TEST_ROOT.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.MATCH_NOTES_TEST_URL;
const root = process.env.MATCH_NOTES_TEST_ROOT;

test("a CV Match gap can be answered on the report", { skip: liveServerSkip("MATCH_NOTES_TEST_URL", "MATCH_NOTES_TEST_ROOT"), timeout: 120_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".match-notes-fixture"), "utf8").trim(), "fictional-only");
  const dir = path.join(root, "documents/notes");
  const notes = () => fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const kubernetes = "Kubernetes: operating prod clusters";
  const add = page.getByRole("button", { name: `What I did: ${kubernetes}`, exact: true });
  const box = page.getByRole("textbox", { name: `What I did: ${kubernetes}`, exact: true });
  await page.goto(`${origin.origin}/pipeline/7`);

  // One button per requirement, only in the CV Match table, plus one for the role.
  await add.waitFor();
  assert.equal(await page.getByRole("button", { name: /^What I did: / }).count(), 2);
  assert.equal(await page.getByRole("button", { name: "Anything else the report missed", exact: true }).count(), 1);
  assert.equal(await page.locator("tr", { hasText: "Not in the fictional CV" }).locator("xpath=following-sibling::tr[1]").getByRole("button").getAttribute("aria-label"), `What I did: ${kubernetes}`);

  // Cancel writes nothing and gives focus back.
  await add.click();
  await box.fill("A draft");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await add.evaluate((el) => el === document.activeElement), true);
  assert.deepEqual(notes(), []);

  // A failed save keeps the text.
  await page.route("**/api/match-notes", (route) => route.abort());
  await add.click();
  await box.fill("Ran two clusters.\nOn call for a year.");
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "The note was not saved" }).waitFor();
  assert.match(await box.inputValue(), /On call/);
  await page.unrouteAll({ behavior: "wait" });
  await box.press("ControlOrMeta+Enter");
  const edit = page.getByRole("button", { name: `Edit note: ${kubernetes}`, exact: true });
  await edit.waitFor();
  assert.equal(notes().length, 1);

  // It is still there after a reload, on a phone, and it can be deleted.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByText("Ran two clusters.").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await edit.click();
  const editor = await box.boundingBox();
  assert.ok(editor.x >= 0 && editor.x + editor.width <= 390, "the editor fits the phone screen");
  await box.fill("");
  await page.getByRole("button", { name: "Delete note", exact: true }).click();
  await add.waitFor();
  assert.deepEqual(notes(), []);

  // Notes are the user's own and stay off paper.
  await page.emulateMedia({ media: "print" });
  assert.equal(await add.isVisible(), false);
  assert.deepEqual(errors, []);
});
