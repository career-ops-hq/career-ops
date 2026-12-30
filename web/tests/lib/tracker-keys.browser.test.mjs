// Live-browser regression for the tracker status keys (disposable data only).
// Generate a root with node tests/fixtures/tracker-keys.mjs, start the web
// server with CAREER_OPS_ROOT set to it, then set TRACKER_KEYS_TEST_URL and
// TRACKER_KEYS_TEST_ROOT. tests/browser-suites.mjs does all of that.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.TRACKER_KEYS_TEST_URL;
const root = process.env.TRACKER_KEYS_TEST_ROOT;

test("shift-click two rows, then a number key sets their status", { skip: liveServerSkip("TRACKER_KEYS_TEST_URL", "TRACKER_KEYS_TEST_ROOT"), timeout: 120_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inline-status-fixture"), "utf8").trim(), "fictional-only");
  const tracker = path.join(root, "data/applications.md");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const row = (n) => page.locator("tbody tr").filter({ has: page.getByRole("link", { name: `#${n}`, exact: true }) });
  const statusOf = (n) => fs.readFileSync(tracker, "utf8").split("\n").find((line) => line.startsWith(`| ${n} |`))?.split("|")[6]?.trim();
  async function until(check) {
    const start = Date.now();
    while (!await check()) {
      if (Date.now() - start > 15_000) assert.fail("UI did not reach expected state");
      await page.waitForTimeout(50);
    }
  }

  // Added before the page loads and switched by failSaves. When a page gets its
  // first route after loading, Chrome can still let the next request past it,
  // and a key pressed right after page.route() then really saves.
  let failSaves = false;
  let statusPosts = 0;
  await page.route("**/api/status", (route) => {
    if (route.request().method() !== "POST") return route.continue();
    statusPosts += 1;
    return failSaves ? route.fulfill({ status: 503, json: { error: "Fixture tracker busy" } }) : route.continue();
  });

  await page.goto(`${origin.origin}/pipeline?tab=ALL&sort=tracker&dir=1`);
  await row(13).getByRole("checkbox").waitFor();
  const scrollBefore = await page.evaluate(() => window.scrollY);

  // Focus stays on the checkbox after a click. The number key must still work there.
  const outsideBefore = statusOf(10);
  await row(11).getByRole("checkbox").click();
  await row(13).getByRole("checkbox").click({ modifiers: ["Shift"] });
  for (const n of [11, 12, 13]) assert.equal(await row(n).getByRole("checkbox").isChecked(), true, `#${n} is in the shift-click range`);
  assert.equal(await row(10).getByRole("checkbox").isChecked(), false, "#10 is outside the shift-click range");
  await page.keyboard.press("6");
  await until(() => [11, 12, 13].every((n) => statusOf(n) === "Rejected"));
  assert.equal(statusOf(10), outsideBefore, "#10 stays Applied");
  await until(async () => {
    for (const n of [11, 12, 13]) {
      if (await row(n).getByRole("checkbox").isChecked()) return false;
    }
    return true;
  });

  // Arrow keys keep scrolling the page; j and k move the row cursor.
  await page.locator("h1").first().click();
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.locator('[data-tracker-cursor="true"]').count(), 0, "ArrowDown does not move the row cursor");
  await page.keyboard.press("j");
  const cursor = page.locator('tr[data-tracker-cursor="true"]');
  await until(async () => (await cursor.count()) === 1);
  const cursorN = Number((await cursor.getByRole("link", { name: /^#\d+$/ }).innerText()).replace("#", ""));
  assert.equal(await cursor.getByRole("checkbox").isChecked(), false, "the cursor row is not part of the cleared selection");
  const beforeCursor = statusOf(cursorN);
  await page.keyboard.press("5");
  await until(() => statusOf(cursorN) === "Offer");
  // The file can change before the browser finishes the POST. Until the
  // announcement is up, the page can refuse the next status key.
  await until(async () => (await page.locator('p[role="status"].sr-only').innerText()).includes("set to Offer"));
  assert.notEqual(beforeCursor, "Offer");
  for (const n of [10, 11, 12, 13]) {
    if (n === cursorN) continue;
    assert.equal(statusOf(n), n === 10 ? outsideBefore : "Rejected", `#${n} is not the cursor row`);
  }

  // No checked rows. A failed save on the cursor row still has to show the alert.
  failSaves = true;
  await page.keyboard.press("4");
  const alert = page.locator('p[role="alert"]');
  await until(async () => (await alert.count()) === 1);
  assert.match(await alert.innerText(), new RegExp(`1 not saved: #${cursorN} \\(Fixture tracker busy\\)`));
  assert.equal(statusOf(cursorN), "Offer");

  // Switching to Kanban or Timeline disables table shortcuts so number keys change no status.
  failSaves = false;
  statusPosts = 0;

  const viewModes = page.getByRole("group", { name: "Pipeline view mode" });
  await viewModes.getByRole("button", { name: "Kanban" }).click();
  await page.locator('[aria-label="Applications Kanban board"]').waitFor();
  await page.keyboard.press("1");
  await page.keyboard.press("6");
  await page.waitForTimeout(150);
  assert.equal(statusPosts, 0);
  assert.equal(statusOf(cursorN), "Offer");

  await viewModes.getByRole("button", { name: "Timeline" }).click();
  await page.locator('[aria-label="Applications Timeline"]').waitFor();
  await page.keyboard.press("2");
  await page.keyboard.press("6");
  await page.waitForTimeout(150);
  assert.equal(statusPosts, 0);
  assert.equal(statusOf(cursorN), "Offer");

  assert.ok(scrollBefore >= 0);
  assert.deepEqual(errors, []);
});

test("a status key pressed during another save says on the row that it was not saved", { skip: liveServerSkip("TRACKER_KEYS_TEST_URL", "TRACKER_KEYS_TEST_ROOT"), timeout: 120_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inline-status-fixture"), "utf8").trim(), "fictional-only");
  const tracker = path.join(root, "data/applications.md");
  const original = fs.readFileSync(tracker, "utf8");
  // Own start values, so the result does not depend on the test above.
  const start = { 10: "Applied", 11: "Evaluated", 12: "Evaluated", 13: "Evaluated" };
  fs.writeFileSync(tracker, original.split("\n").map((line) => {
    const cells = line.split("|");
    const status = start[cells[1]?.trim()];
    if (status) cells[6] = ` ${status} `;
    return cells.join("|");
  }).join("\n"));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(async () => {
    await browser.close();
    fs.writeFileSync(tracker, original);
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const row = (n) => page.locator("tbody tr").filter({ has: page.getByRole("link", { name: `#${n}`, exact: true }) });
  const statusOf = (n) => fs.readFileSync(tracker, "utf8").split("\n").find((line) => line.startsWith(`| ${n} |`))?.split("|")[6]?.trim();
  const alertOn = (n) => row(n).locator('[role="alert"]');
  const refusal = (status, ...rows) => `Another save was still running, so ${status} was not saved for ${rows.map((n) => `#${n}`).join(", ")}. Set it again there.`;
  async function until(check, what) {
    const begun = Date.now();
    while (!await check()) {
      if (Date.now() - begun > 15_000) assert.fail(`did not happen: ${what}`);
      await page.waitForTimeout(25);
    }
  }

  const aboveTable = (text) => until(async () => (await page.locator('p[role="alert"]').allInnerTexts()).some((line) => line.includes(text)), `above the table: ${text}`);
  // A key pressed before the page listens is lost, so press j until it moves.
  async function firstRow(n) {
    const cursor = page.locator('tr[data-tracker-cursor="true"]');
    for (let tries = 0; tries < 20 && await cursor.count() === 0; tries += 1) {
      await page.keyboard.press("j");
      await cursor.waitFor({ timeout: 1_000 }).catch(() => {});
    }
    assert.equal(await row(n).getAttribute("data-tracker-cursor"), "true", `the cursor starts on #${n}`);
  }

  // Each save waits here until the test lets it go, so a key is pressed during
  // the save and not by luck of timing.
  const held = [];
  const posts = [];
  await page.route("**/api/status", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const { n, status } = route.request().postDataJSON();
    posts.push(`${n} ${status}`);
    const fail = await new Promise((go) => held.push(go));
    return fail ? route.fulfill({ status: 503, json: { error: "Fixture tracker busy" } }) : route.continue();
  });
  // Archiving is answered here, so the fixture gets no archive file.
  await page.route("**/api/pipeline/archive", async (route) => {
    const fail = await new Promise((go) => held.push(go));
    return fail
      ? route.fulfill({ status: 503, json: { error: "Fixture archive busy" } })
      : route.fulfill({ json: { ok: true } });
  });
  const saveHeld = () => until(() => held.length === 1, "a save reaches the server");
  const letGo = ({ fail = false } = {}) => held.shift()(fail);
  // The page clears its busy state in the same update that announces the result.
  const announced = (text) => until(async () => (await page.locator('p[role="status"].sr-only').innerText()).includes(text), `announcement: ${text}`);

  await page.goto(`${origin.origin}/pipeline?tab=ALL&sort=tracker&dir=1`);
  await row(13).getByRole("checkbox").waitFor();

  // Another row, and the same row again, while the first save runs.
  await firstRow(10);
  await page.keyboard.press("5");
  await saveHeld();
  await page.keyboard.press("5");
  await page.keyboard.press("j");
  await until(async () => (await row(11).getAttribute("data-tracker-cursor")) === "true", "the cursor is on #11");
  assert.equal(await alertOn(10).count(), 0, "the same key again loses nothing, so #10 says nothing");
  await page.keyboard.press("7");
  await until(async () => (await alertOn(11).count()) === 1, "#11 says it was not saved");
  assert.equal(await alertOn(11).innerText(), refusal("Discarded", 11));
  await page.keyboard.press("k");
  await until(async () => (await row(10).getAttribute("data-tracker-cursor")) === "true", "the cursor is back on #10");
  await page.keyboard.press("6");
  await until(async () => (await alertOn(10).count()) === 1, "#10 says it was not saved");
  letGo();
  await announced("1 application set to Offer.");
  await until(async () => (await row(10).innerText()).includes("Offer"), "#10 shows Offer");
  assert.equal(await alertOn(10).innerText(), refusal("Rejected", 10), "the end of the save keeps the message");
  assert.equal(await alertOn(11).innerText(), refusal("Discarded", 11));
  assert.deepEqual(posts, ["10 Offer"], "no refused key is saved later");
  assert.deepEqual([statusOf(10), statusOf(11)], ["Offer", "Evaluated"]);

  // Setting it again saves it and takes the message away, on that row only.
  await page.keyboard.press("6");
  await saveHeld();
  letGo();
  await announced("1 application set to Rejected.");
  await until(async () => (await alertOn(10).count()) === 0, "#10 has no message left");
  assert.equal(statusOf(10), "Rejected");
  assert.equal(await alertOn(11).count(), 1, "#11 is still not saved");

  // A first save that fails: both rows say so, nothing is written.
  await page.keyboard.press("4");
  await saveHeld();
  await page.keyboard.press("j");
  await until(async () => (await row(11).getAttribute("data-tracker-cursor")) === "true", "the cursor is on #11");
  await page.keyboard.press("8");
  await until(async () => (await alertOn(11).innerText()) === refusal("SKIP", 11), "#11 names the newest status");
  letGo({ fail: true });
  await until(async () => (await page.locator('p[role="alert"]').allInnerTexts()).some((text) => text.includes("1 not saved: #10 (Fixture tracker busy)")), "the failed save is reported");
  assert.deepEqual([statusOf(10), statusOf(11)], ["Rejected", "Evaluated"]);

  // Choosing the status the row already has saves nothing, and settles it.
  await page.keyboard.press("1");
  await until(async () => (await alertOn(11).count()) === 0, "#11 has no message left");

  // Checked rows. Applied is refused too, because its question would be about a
  // status the rows are about to lose. A saved row is unchecked as before, so
  // a later key cannot reach it from another tab.
  posts.length = 0;
  await row(12).getByRole("checkbox").click();
  await row(13).getByRole("checkbox").click();
  await page.keyboard.press("6");
  await saveHeld();
  await page.keyboard.press("2");
  await aboveTable(refusal("Applied", 12, 13));
  assert.equal(await alertOn(12).count() + await alertOn(13).count(), 0, "one line for all checked rows");
  assert.equal(await page.getByRole("button", { name: "Yes, mark applied" }).count(), 0);
  letGo({ fail: true });
  await saveHeld();
  letGo();
  await announced("1 application set to Rejected.");
  await aboveTable(`1 not saved: #12 (Fixture tracker busy) ${refusal("Applied", 12, 13)}`);
  await until(async () => !(await row(13).getByRole("checkbox").isChecked()), "#13 is unchecked");
  assert.equal(await row(12).getByRole("checkbox").isChecked(), true, "a failed row stays checked, as before");
  await row(13).getByRole("checkbox").click();
  await page.keyboard.press("5");
  await saveHeld();
  letGo();
  await saveHeld();
  letGo();
  await announced("2 applications set to Offer.");
  assert.equal(await page.locator('p[role="alert"]').count(), 0, "the next save takes the line away");
  assert.deepEqual(posts, ["12 Rejected", "13 Rejected", "12 Offer", "13 Offer"]);
  assert.deepEqual([11, 12, 13].map(statusOf), ["Evaluated", "Offer", "Offer"]);
  for (const n of [12, 13]) assert.equal(await row(n).getByRole("checkbox").isChecked(), false, `#${n} is no longer checked`);

  // Applied for a row that is not being saved still asks, and waits for the save.
  await page.keyboard.press("j");
  await until(async () => (await row(12).getAttribute("data-tracker-cursor")) === "true", "the cursor is on #12");
  await page.keyboard.press("4");
  await saveHeld();
  await page.keyboard.press("j");
  await until(async () => (await row(13).getAttribute("data-tracker-cursor")) === "true", "the cursor is on #13");
  await page.keyboard.press("2");
  const yes = page.getByRole("button", { name: "Yes, mark applied" });
  await yes.waitFor();
  assert.equal(await yes.isDisabled(), true);
  assert.equal(await alertOn(13).count(), 0);
  letGo();
  await until(async () => !(await yes.isDisabled()), "the question can be answered");
  await yes.click();
  await saveHeld();
  letGo();
  await until(() => statusOf(13) === "Applied", "#13 is saved as Applied");
  await announced("1 application set to Applied.");
  assert.equal(statusOf(12), "Interview");

  // An older error of the row's own picker does not hide the message.
  await page.locator("h1").first().click();
  await row(10).getByRole("button", { name: /^Edit status for/ }).click();
  await row(10).getByRole("combobox").selectOption("Responded");
  await saveHeld();
  letGo({ fail: true });
  await until(async () => (await alertOn(10).count()) === 1 && (await alertOn(10).innerText()) === "Fixture tracker busy", "the picker shows its error");
  await row(10).getByRole("button", { name: /^Cancel editing status for/ }).focus();
  await page.keyboard.press("4");
  await saveHeld();
  for (let n = 13; n > 10; n -= 1) await page.keyboard.press("k");
  await until(async () => (await row(10).getAttribute("data-tracker-cursor")) === "true", "the cursor is on #10");
  await page.keyboard.press("7");
  await until(async () => (await alertOn(10).innerText()) === refusal("Discarded", 10), "#10 shows the newer message");
  letGo();
  await until(() => statusOf(13) === "Interview", "#13 is saved as Interview");

  // A row whose own picker is saving: the status it is getting says nothing,
  // another one is reported above the table.
  await announced("1 application set to Interview.");
  posts.length = 0;
  await page.keyboard.press("5");
  await saveHeld();
  await row(11).getByRole("button", { name: /^Edit status for/ }).click();
  await row(11).getByRole("combobox").selectOption("Offer");
  await until(() => held.length === 2, "the picker's save reaches the server too");
  await page.locator("h1").first().click();
  await page.keyboard.press("j");
  await until(async () => (await row(11).getAttribute("data-tracker-cursor")) === "true", "the cursor is on #11");
  await page.keyboard.press("5");
  await page.keyboard.press("j");
  await until(async () => (await row(12).getAttribute("data-tracker-cursor")) === "true", "the cursor is on #12");
  assert.equal(await page.locator('p[role="alert"]').count(), 0, "#11 is getting Offer, so nothing is lost");
  await page.keyboard.press("k");
  await until(async () => (await row(11).getAttribute("data-tracker-cursor")) === "true", "the cursor is back on #11");
  await page.keyboard.press("6");
  await aboveTable("1 not saved: #11 (a status save is already in progress)");
  letGo();
  letGo();
  await until(() => statusOf(10) === "Offer" && statusOf(11) === "Offer", "both saves end as Offer");
  assert.deepEqual(posts, ["10 Offer", "11 Offer"]);
  await until(async () => (await row(11).locator('[aria-busy="true"]').count()) === 0, "#11's picker is done");

  // Archiving is another save. A key pressed meanwhile says so too, and an
  // archive that fails keeps that message.
  posts.length = 0;
  await row(13).getByRole("button", { name: /^Archive / }).click();
  await saveHeld();
  await page.keyboard.press("7");
  await until(async () => (await alertOn(11).count()) === 1, "#11 says it was not saved");
  assert.equal(await alertOn(11).innerText(), refusal("Discarded", 11));
  letGo();
  await announced("1 application archived.");
  assert.equal(await alertOn(11).innerText(), refusal("Discarded", 11), "the end of archiving keeps the message");
  await row(11).getByRole("checkbox").click();
  await row(12).getByRole("checkbox").click();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await saveHeld();
  await page.keyboard.press("6");
  await aboveTable(refusal("Rejected", 11, 12));
  letGo({ fail: true });
  await aboveTable(`Fixture archive busy ${refusal("Rejected", 11, 12)}`);
  assert.deepEqual(posts, [], "no status is saved");

  // On a status tab the saved row leaves the list. Its message moves above the
  // table, and the row that takes its place gets neither message nor status.
  await page.goto(`${origin.origin}/pipeline?tab=INTERVIEW&sort=tracker&dir=1`);
  await row(13).getByRole("checkbox").waitFor();
  await firstRow(12);
  await page.keyboard.press("5");
  await saveHeld();
  await page.keyboard.press("6");
  await until(async () => (await alertOn(12).count()) === 1, "#12 says it was not saved");
  letGo();
  await until(async () => (await row(12).count()) === 0, "#12 leaves the tab");
  await aboveTable(refusal("Rejected", 12));
  assert.equal(await alertOn(13).count(), 0);
  assert.deepEqual([statusOf(12), statusOf(13)], ["Offer", "Interview"]);
});

test("a key pressed in the assistant panel leaves the table behind it alone", { skip: liveServerSkip("TRACKER_KEYS_TEST_URL", "TRACKER_KEYS_TEST_ROOT"), timeout: 120_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inline-status-fixture"), "utf8").trim(), "fictional-only");
  const tracker = path.join(root, "data/applications.md");
  const original = fs.readFileSync(tracker, "utf8");
  // Own start values, so the result does not depend on the tests above.
  const start = { 10: "Applied", 11: "Evaluated", 12: "Evaluated", 13: "Evaluated" };
  fs.writeFileSync(tracker, original.split("\n").map((line) => {
    const cells = line.split("|");
    const status = start[cells[1]?.trim()];
    if (status) cells[6] = ` ${status} `;
    return cells.join("|");
  }).join("\n"));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(async () => {
    await browser.close();
    fs.writeFileSync(tracker, original);
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const row = (n) => page.locator("tbody tr").filter({ has: page.getByRole("link", { name: `#${n}`, exact: true }) });
  const statusOf = (n) => fs.readFileSync(tracker, "utf8").split("\n").find((line) => line.startsWith(`| ${n} |`))?.split("|")[6]?.trim();
  async function until(check, what) {
    const begin = Date.now();
    while (!await check()) {
      if (Date.now() - begin > 15_000) assert.fail(`UI did not reach expected state: ${what}`);
      await page.waitForTimeout(50);
    }
  }
  // Added before the page loads: see the first test.
  let statusPosts = 0;
  await page.route("**/api/status", (route) => {
    if (route.request().method() === "POST") statusPosts += 1;
    return route.continue();
  });

  await page.goto(`${origin.origin}/pipeline?tab=ALL&sort=tracker&dir=1`);
  await row(13).getByRole("checkbox").waitFor();
  await page.locator("h1").first().click();
  await page.keyboard.press("j");
  const cursor = page.locator('tr[data-tracker-cursor="true"]');
  await until(async () => (await cursor.count()) === 1, "j marks a row");
  const cursorN = Number((await cursor.getByRole("link", { name: /^#\d+$/ }).innerText()).replace("#", ""));
  const before = statusOf(cursorN);
  assert.notEqual(before, "Rejected");

  // The panel is not a dialog, and it stays open over the table. Its text box
  // takes the keys as any text box does. A button or a reply in it has to as well.
  await page.getByRole("button", { name: "Ask the assistant", exact: true }).click();
  const panel = page.getByRole("region", { name: "Assistant", exact: true });
  await panel.getByRole("textbox", { name: "Message to assistant", exact: true }).waitFor();
  const close = panel.getByRole("button", { name: "Close assistant", exact: true });
  await close.focus();
  assert.equal(await close.evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press("6");
  await page.keyboard.press("j");
  await page.waitForTimeout(400);
  assert.equal(statusPosts, 0, "a number key in the panel saves no status");
  assert.equal(statusOf(cursorN), before);
  assert.equal(await row(cursorN).getAttribute("data-tracker-cursor"), "true", "j in the panel does not move the row cursor");

  // Closing the panel puts focus back on the page, where the keys act again.
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  await page.keyboard.press("6");
  await until(() => statusOf(cursorN) === "Rejected", "the key works again once the panel is closed");
  assert.equal(statusPosts, 1);
  assert.deepEqual(errors, []);
});
