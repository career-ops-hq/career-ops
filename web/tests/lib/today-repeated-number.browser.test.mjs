// Optional live regression: use the disposable pipeline-status fixture and a
// localhost server, then set TODAY_REPEATED_TEST_URL and TODAY_REPEATED_TEST_ROOT.
//
// A tracker can hold two applications with one number. Today told the cards under
// "Awaiting your decision" apart by number alone, so after a decision on another
// job one of the two showed twice, or stayed after its row was gone. The page
// reads the disposable tracker. The status save and the follow-ups are answered
// here, not by the server.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.TODAY_REPEATED_TEST_URL;
const root = process.env.TODAY_REPEATED_TEST_ROOT;

const job = (n, company, role, score) => ({ n, company, role, score });
const TOP = job(13, "Fixture Gamma", "Analyst", 4.8);
const FIRST = job(12, "Fixture Alpha", "Engineer", 4.5);
const LAST = job(14, "Fixture Delta", "Writer", 4.1);
const TWINS = [
  ["another company", job(12, "Fixture Beta", "Designer", 4.3)],
  ["the same company and another role", job(12, "Fixture Alpha", "Designer", 4.3)],
  ["the same company and role", job(12, "Fixture Alpha", "Engineer", 4.3)],
];
const tracker = (jobs) => `# Fictional browser fixture

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
${jobs.map((j) => `| ${j.n} | 2026-10-02 | ${j.company} | ${j.role} | ${j.score}/5 | Evaluated | — | | Fictional fixture only |`).join("\n")}
`;
const shows = (jobs) => jobs.map((j) => `${j.company} · ${j.role} · ${j.score}/5`);

test("Today tells two scored jobs with one number apart", {
  skip: liveServerSkip("TODAY_REPEATED_TEST_URL", "TODAY_REPEATED_TEST_ROOT"),
  timeout: 120_000,
}, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inline-status-fixture"), "utf8").trim(), "fictional-only");
  const save = (jobs) => fs.writeFileSync(path.join(root, "data", "applications.md"), tracker(jobs));

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());

  async function openToday(t, jobs) {
    save(jobs);
    let afterSkip = null;
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => page.close());
    page.setDefaultTimeout(15_000);
    await page.route((u) => u.pathname === "/api/followups", (route) => route.fulfill({
      json: { available: true, entries: [], upcoming: [], metadata: { overdue: 0, urgent: 0 }, followupsEnabled: true },
    }));
    // Refused, unless the test says what the tracker holds after the save.
    await page.route((u) => u.pathname === "/api/status", (route) => {
      if (!afterSkip) return route.fulfill({ status: 409, json: { error: "Fixture refusal" } });
      save(afterSkip);
      return route.fulfill({ json: { ok: true, status: "Discarded" } });
    });
    // The cards are in the page before it reacts to anything. It asks for the new
    // matches in the step that also makes it listen for a finished job.
    const listening = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/whats-new");
    await page.goto(origin.origin);
    await listening;
    // Skip sits in the card's row of buttons, so the card is two levels up.
    const cards = page.getByRole("button", { name: "Skip", exact: true }).filter({ visible: true }).locator("xpath=../..");
    const card = (one) => cards.filter({ hasText: one.company }).filter({ hasText: one.role }).filter({ hasText: `${one.score}/5` });
    const listed = () => cards.evaluateAll((all) => all.map((el) => [...el.querySelectorAll("p.truncate, span.tabular-nums")].map((part) => part.textContent.trim()).join(" · ")));
    const skip = (one, next = null) => {
      afterSkip = next;
      return card(one).getByRole("button", { name: "Skip", exact: true }).click();
    };
    // The page reads the tracker again when a background job ends.
    const reload = (next) => {
      save(next);
      return page.evaluate(() => window.dispatchEvent(new Event("co-job-done")));
    };
    await card(jobs[0]).waitFor();
    return { page, card, listed, skip, reload };
  }

  for (const [name, twin] of TWINS) {
    await t.test(`${name}: each is listed once after a decision on another job`, async (t) => {
      const today = await openToday(t, [TOP, FIRST, twin, LAST]);
      assert.deepEqual(await today.listed(), shows([TOP, FIRST, twin, LAST]));
      // LAST gets a new score in the same step, so the test can see that the new list is there.
      const rest = [FIRST, twin, { ...LAST, score: 4.2 }];
      await today.skip(TOP, rest);
      await today.card(rest[2]).waitFor();
      assert.deepEqual(await today.listed(), shows(rest));
    });

    await t.test(`${name}: both go away when they leave the tracker`, async (t) => {
      const today = await openToday(t, [TOP, FIRST, twin, LAST]);
      const rest = [{ ...LAST, score: 4.2 }];
      await today.reload(rest);
      await today.card(rest[0]).waitFor();
      assert.deepEqual(await today.listed(), shows(rest));
    });
  }

  await t.test("a failed save does not move to the other role's card when its own row leaves", async (t) => {
    const twin = job(12, "Fixture Alpha", "Designer", 4.3);
    const today = await openToday(t, [FIRST, twin, LAST]);
    await today.skip(FIRST);
    await today.card(FIRST).getByText("Fixture refusal").waitFor();
    const rest = [twin, { ...LAST, score: 4.2 }];
    await today.reload(rest);
    await today.card(rest[1]).waitFor();
    assert.deepEqual(await today.listed(), shows(rest));
    assert.equal(await today.page.getByText("Fixture refusal").count(), 0);
  });

  await t.test("a failed save does not move to the other role's card that takes its place in the list", async (t) => {
    // Six cards are shown, so the other role is not on the page at first.
    const others = [4.4, 4.3, 4.2, 4.1, 4.1].map((score, i) => job(20 + i, `Fixture Other ${i}`, "Analyst", score));
    const twin = job(12, "Fixture Alpha", "Designer", 4);
    const today = await openToday(t, [FIRST, ...others, twin]);
    assert.deepEqual(await today.listed(), shows([FIRST, ...others]));
    await today.skip(FIRST);
    await today.card(FIRST).getByText("Fixture refusal").waitFor();
    await today.reload([...others, twin]);
    await today.card(twin).waitFor();
    assert.equal(await today.page.getByText("Fixture refusal").count(), 0);
  });

  await t.test("a failed save still shows after its row was edited in the tracker", async (t) => {
    const today = await openToday(t, [FIRST, LAST]);
    await today.skip(FIRST);
    await today.card(FIRST).getByText("Fixture refusal").waitFor();
    const edited = { ...FIRST, company: "Fixture Alpha Labs", role: "Lead" };
    await today.reload([edited, LAST]);
    await today.card(edited).waitFor();
    assert.equal(await today.card(edited).getByText("Fixture refusal").count(), 1);
  });

  await t.test("a card that starts over while its save is on its way takes no second choice", async (t) => {
    const twin = job(12, "Fixture Beta", "Designer", 4.3);
    const today = await openToday(t, [FIRST, twin, LAST]);
    let answer;
    const held = new Promise((resolve) => { answer = resolve; });
    await today.page.route((u) => u.pathname === "/api/status", async (route) => {
      await held;
      return route.fulfill({ status: 409, json: { error: "Fixture refusal" } });
    });
    await today.skip(FIRST);
    const rest = [FIRST, { ...LAST, score: 4.2 }];
    await today.reload(rest);
    await today.card(rest[1]).waitFor();
    const enabled = () => today.card(FIRST).getByRole("button").evaluateAll((all) => all.map((button) => !button.disabled));
    assert.deepEqual(await enabled(), [false, false]);
    assert.deepEqual(await today.card(rest[1]).getByRole("button").evaluateAll((all) => all.map((button) => !button.disabled)), [true, true]);
    answer();
    await today.card(FIRST).locator("button:enabled").first().waitFor();
    assert.deepEqual(await enabled(), [true, true]);
  });
});
