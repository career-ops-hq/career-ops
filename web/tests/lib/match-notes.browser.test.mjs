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

  // Notes are the user's own and stay off paper, saved text included.
  await page.emulateMedia({ media: "print" });
  assert.equal(await page.getByText("Not in the fictional CV").isVisible(), true);
  assert.equal(await page.getByText("Ran two clusters.").isVisible(), false);
  assert.equal(await edit.isVisible(), false);
  await page.emulateMedia({ media: "screen" });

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

  // A re-score gives the row another report. A draft for the old one is refused and kept.
  await add.click();
  await box.fill("Written for the first report.");
  const tracker = path.join(root, "data/applications.md");
  const [first, second] = ["031-fixture-notes-co-2026-10-20.md", "032-fixture-notes-co-2026-11-20.md"];
  const links = [`[31](reports/${first})`, `[32](reports/${second})`];
  const point = (from, to) => fs.writeFileSync(tracker, fs.readFileSync(tracker, "utf8").replace(from, to));
  fs.writeFileSync(path.join(root, "reports", second), `${fs.readFileSync(path.join(root, "reports", first), "utf8")}\nSecond fictional evaluation.\n`);
  point(links[0], links[1]);
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "This report changed" }).waitFor();
  assert.equal(await box.inputValue(), "Written for the first report.");
  assert.deepEqual(notes(), []);

  // A closed editor follows a refresh: to the new report, whose note can be saved,
  // to a note saved in another tab, and to a report without notes.
  const refresh = () => page.evaluate(() => window.next.router.refresh());
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await refresh();
  await page.getByText("Second fictional evaluation.").first().waitFor({ state: "attached" });
  await add.click();
  await box.fill("Written for the second report.");
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await edit.waitFor();
  const [saved] = notes();
  assert.match(saved, /^032-/);
  fs.writeFileSync(path.join(dir, saved), "Saved in another tab.\n");
  await refresh();
  await page.getByText("Saved in another tab.").waitFor();
  await edit.click();
  assert.equal(await box.inputValue(), "Saved in another tab.");
  await box.fill("Edited after the refresh.");
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await edit.waitFor();
  assert.match(fs.readFileSync(path.join(dir, saved), "utf8"), /Edited after the refresh\./);
  point(links[1], links[0]);
  await refresh();
  await add.waitFor();
  assert.equal(await page.getByText("Edited after the refresh.").count(), 0);
  assert.deepEqual(notes(), [saved]);
  assert.deepEqual(errors, []);
});
