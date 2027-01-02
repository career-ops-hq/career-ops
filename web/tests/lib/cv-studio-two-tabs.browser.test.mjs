import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.CV_STUDIO_TABS_TEST_URL;
const root = process.env.CV_STUDIO_TABS_TEST_ROOT;

test("a Studio tab that missed another tab's edit says so and does not replace it", {
  skip: liveServerSkip("CV_STUDIO_TABS_TEST_URL", "CV_STUDIO_TABS_TEST_ROOT"),
  timeout: 120_000,
}, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.match(fs.readFileSync(path.join(root, "cv.md"), "utf8"), /Not a real candidate/);

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const openStudio = async () => {
    const page = await context.newPage();
    await page.goto(`${origin.origin}/pipeline/11/cv-studio`);
    await page.getByRole("heading", { name: "Fixture Alpha", exact: true }).waitFor();
    return page;
  };
  const status = (page, text) => page.getByRole("status").filter({ hasText: new RegExp(`^${text}$`) }).waitFor();
  const saved = (page) => page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/api/cv-studio/"));
  const stored = () => JSON.parse(fs.readFileSync(path.join(root, ".career-ops-web", "cv-studio", "011.json"), "utf8"));
  const notice = (page) => page.getByText("These edits were changed in another tab", { exact: false });

  const first = await openStudio();
  const second = await openStudio();

  // Two saves in a row from one tab: the second one needs the revision of the first.
  let reply = saved(first);
  await first.getByRole("radio", { name: "One page", exact: true }).click();
  assert.equal((await reply).status(), 200);
  await status(first, "Saved");
  reply = saved(first);
  await first.getByRole("button", { name: "Hide bullet", exact: true }).click();
  assert.equal((await reply).status(), 200);
  await status(first, "Saved");
  const kept = stored();
  assert.deepEqual(kept.hidden, ["s0i0b0"]);

  reply = saved(second);
  await second.getByRole("radio", { name: "Conservative", exact: true }).click();
  assert.equal((await reply).status(), 409);
  await notice(second).waitFor();
  assert.equal(await notice(second).count(), 1);
  assert.deepEqual(stored(), kept);

  // Undo brings back what this tab loaded, which is not what the file holds.
  await second.getByRole("button", { name: "Undo", exact: true }).click();
  await status(second, "Unsaved");
  assert.deepEqual(stored(), kept);

  await second.reload();
  await second.getByRole("button", { name: "Show bullet", exact: true }).waitFor();
  reply = saved(second);
  await second.getByRole("radio", { name: "Conservative", exact: true }).click();
  assert.equal((await reply).status(), 200);
  assert.deepEqual(stored().hidden, ["s0i0b0"]);
  assert.equal(stored().preset.tone, "conservative");
  await status(second, "Saved");

  // Reset saves its cleared edits, and an undo right after it is saved too.
  const settled = async (hidden) => {
    for (let i = 0; i < 100 && JSON.stringify(stored().hidden) !== JSON.stringify(hidden); i++) await second.waitForTimeout(100);
    assert.deepEqual(stored().hidden, hidden);
    await status(second, "Saved");
  };
  await second.getByRole("button", { name: "Reset", exact: true }).click();
  await settled([]);
  await second.getByRole("button", { name: "Undo", exact: true }).click();
  await settled(["s0i0b0"]);

  // With an edited PDF in the index, Reset also points Apply back at the full one.
  const index = path.join(root, "data", "pdf-index.tsv");
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  for (const name of ["cv-fixture-alpha-2026-10-28.pdf", "cv-fixture-alpha-2026-10-28-edited.pdf"]) fs.writeFileSync(path.join(root, "output", name), "%PDF");
  const useEdited = () => fs.writeFileSync(index, "11\toutput/cv-fixture-alpha-2026-10-28-edited.pdf\toutput/cv-fixture-alpha-2026-10-28-edited.html\tletter\t2026-10-01\tcv\n");
  const restored = () => second.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/api/cv-studio/"));
  const reset = second.getByRole("button", { name: "Reset", exact: true });
  useEdited();
  let answer = restored();
  await reset.click();
  assert.deepEqual(await (await answer).json(), { restored: true });
  await settled([]);
  assert.doesNotMatch(fs.readFileSync(index, "utf8"), /-edited\.pdf/);
  await second.getByRole("button", { name: "Undo", exact: true }).click();
  await settled(["s0i0b0"]);
  // An undo clicked while Reset is still on its way is the last word.
  useEdited();
  let release;
  let held;
  const holdRestore = () => { held = new Promise((resolve) => { release = resolve; }); };
  let failPut = false;
  let restores = 0;
  await second.route("**/api/cv-studio/**", async (route) => {
    const method = route.request().method();
    if (method === "PUT" && failPut) return route.fulfill({ status: 500, json: { error: "disk full" } });
    if (method === "POST") {
      restores += 1;
      await held;
    }
    return route.continue();
  });
  holdRestore();
  answer = restored();
  const cleared = saved(second);
  await reset.click();
  assert.equal((await cleared).status(), 200);
  await second.getByRole("button", { name: "Undo", exact: true }).click();
  reply = saved(second);
  release();
  assert.equal((await answer).status(), 200);
  assert.equal((await reply).status(), 200);
  await settled(["s0i0b0"]);

  assert.equal(await notice(second).count(), 0);

  // When the cleared edits cannot be stored, Apply keeps the PDF that matches the stored ones.
  useEdited();
  restores = 0;
  failPut = true;
  reply = saved(second);
  await reset.click();
  assert.equal((await reply).status(), 500);
  await second.getByText("Apply may still have the shortened PDF", { exact: false }).waitFor();
  failPut = false;
  assert.equal(restores, 0);
  assert.deepEqual(stored().hidden, ["s0i0b0"]);
  assert.match(fs.readFileSync(index, "utf8"), /-edited\.pdf/);
  await second.getByRole("button", { name: "Undo", exact: true }).click();
  await settled(["s0i0b0"]);

  // Another tab puts the cleared edits back while Reset is on its way to the PDF.
  holdRestore();
  answer = restored();
  reply = saved(second);
  await reset.click();
  assert.equal((await reply).status(), 200);
  await first.reload();
  await first.getByRole("button", { name: "Hide bullet", exact: true }).waitFor();
  reply = saved(first);
  await first.getByRole("button", { name: "Hide bullet", exact: true }).click();
  assert.equal((await reply).status(), 200);
  release();
  assert.equal((await answer).status(), 409);
  await notice(second).waitFor();
  assert.deepEqual(stored().hidden, ["s0i0b0"]);
  assert.match(fs.readFileSync(index, "utf8"), /-edited\.pdf/);
  await second.reload();
  await second.getByRole("button", { name: "Show bullet", exact: true }).waitFor();

  // A Reset refused because another tab saved leaves that tab's edits and the PDF alone.
  useEdited();
  await first.reload();
  await first.getByRole("button", { name: "Show bullet", exact: true }).waitFor();
  reply = saved(first);
  await first.getByRole("button", { name: "Show bullet", exact: true }).click();
  assert.equal((await reply).status(), 200);
  const theirs = stored();
  restores = 0;
  reply = saved(second);
  await reset.click();
  assert.equal((await reply).status(), 409);
  await notice(second).waitFor();
  assert.equal(restores, 0);
  assert.deepEqual(stored(), theirs);
  assert.match(fs.readFileSync(index, "utf8"), /-edited\.pdf/);
});
