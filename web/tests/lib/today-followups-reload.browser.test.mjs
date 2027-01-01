// Optional live regression: use the disposable pipeline-status fixture and a
// localhost server, then set TODAY_FOLLOWUPS_TEST_URL.
//
// Today loads its follow-ups again after each one that is logged or snoozed, and
// when a background job ends. That used to rebuild every card, so one whose save
// had failed looked as if nobody had tried. The list and the saves are answered
// here, not by the server, so nothing is written.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.TODAY_FOLLOWUPS_TEST_URL;

const followup = (num, company, urgency = "overdue") => ({
  num, company, role: "Engineer", appliedDate: "2026-10-02", urgency, nextFollowupDate: "2026-10-09",
});
const ALPHA = followup(11, "Fixture Alpha");
const BETA = followup(12, "Fixture Beta");
const listOf = (due, upcoming = []) => ({
  available: true, entries: due, upcoming, metadata: { overdue: due.length, urgent: 0 }, followupsEnabled: true,
});

test("Today keeps what each follow-up card shows when the list loads again", {
  skip: liveServerSkip("TODAY_FOLLOWUPS_TEST_URL"),
  timeout: 120_000,
}, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());

  // `answer.list` is what the next load gets; null makes that load fail.
  // `answer.failing` holds the application numbers whose save fails, and
  // `answer.saving` is a promise that every save waits for.
  async function openToday(t, answer) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => page.close());
    page.setDefaultTimeout(15_000);
    let hold = null;
    await page.route((u) => u.pathname === "/api/followups", async (route) => {
      await hold;
      return answer.list ? route.fulfill({ json: answer.list }) : route.fulfill({ status: 500, json: { error: "fixture" } });
    });
    await page.route((u) => u.pathname === "/api/followups/log", async (route) => {
      const { appNum } = route.request().postDataJSON();
      await answer.saving;
      if (answer.failing?.includes(appNum)) return route.fulfill({ status: 500, json: { error: "disk full" } });
      answer.list = answer.afterLog;
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto(origin.origin);
    const visible = (locator) => locator.filter({ visible: true });
    // Snooze sits in the card's row of buttons, so the card is two levels up.
    const card = (company) => visible(page.getByRole("button", { name: "Snooze", exact: true }).locator("xpath=../..")
      .filter({ has: page.getByText(company, { exact: true }) }));
    const button = (company, name) => card(company).getByRole("button", { name });
    const heading = (name) => visible(page.getByRole("heading", { name, exact: true }));
    // Runs `act`, which makes Today load the list again, and waits until that
    // load is over. The answer is held until the placeholder is there, so its
    // end can't be mistaken for not having started.
    const reload = async (act) => {
      let release;
      hold = new Promise((resolve) => { release = resolve; });
      const placeholder = page.getByRole("region", { name: "Loading follow-ups due" });
      await act();
      await placeholder.waitFor();
      assert.equal(await visible(page.getByRole("button", { name: "Snooze", exact: true })).count(), 0, "no cards while the list loads");
      release();
      await placeholder.waitFor({ state: "detached" });
    };
    await card("Fixture Alpha").first().waitFor();
    return { page, visible, card, button, heading, reload };
  }

  const MARK = "Mark followed up";
  const RETRY = /retry/i;

  const jobEnds = (today) => () => today.page.evaluate(() => window.dispatchEvent(new Event("co-job-done")));

  async function failAlpha(today) {
    await today.button("Fixture Alpha", MARK).click();
    await today.button("Fixture Alpha", RETRY).waitFor();
  }

  await t.test("a failed save still shows after another follow-up is logged", async (t) => {
    const today = await openToday(t, { list: listOf([ALPHA, BETA]), failing: [11], afterLog: listOf([ALPHA], [BETA]) });
    await failAlpha(today);
    await today.reload(() => today.button("Fixture Beta", MARK).click());
    await today.heading("Upcoming").waitFor();
    assert.equal(await today.card("Fixture Beta").count(), 0, "the logged one is gone");
    assert.equal(await today.button("Fixture Alpha", RETRY).count(), 1);
    assert.equal(await today.button("Fixture Alpha", MARK).count(), 0);
  });

  await t.test("a failed save still shows after a background job ends", async (t) => {
    const today = await openToday(t, { list: listOf([ALPHA, BETA]), failing: [11] });
    await failAlpha(today);
    await today.reload(jobEnds(today));
    await today.card("Fixture Beta").waitFor();
    assert.equal(await today.button("Fixture Alpha", RETRY).count(), 1);
  });

  await t.test("a failed save still shows after a load that failed too", async (t) => {
    const answer = { list: listOf([ALPHA, BETA]), failing: [11], afterLog: null };
    const today = await openToday(t, answer);
    await failAlpha(today);
    await today.reload(() => today.button("Fixture Beta", MARK).click());
    const again = today.visible(today.page.getByRole("button", { name: "Retry updates", exact: true }));
    await again.waitFor();
    assert.equal(await today.card("Fixture Alpha").count(), 0, "no cards from the old list");
    answer.list = listOf([ALPHA], [BETA]);
    await today.reload(() => again.click());
    await today.heading("Upcoming").waitFor();
    assert.equal(await today.button("Fixture Alpha", RETRY).count(), 1);
    assert.equal(await today.card("Fixture Beta").count(), 0);
  });

  await t.test("a save that is still running when a job ends can't be started twice", async (t) => {
    let finish;
    const saving = new Promise((resolve) => { finish = resolve; });
    const today = await openToday(t, { list: listOf([ALPHA, BETA]), failing: [11], saving });
    await today.button("Fixture Alpha", MARK).click();
    await today.reload(jobEnds(today));
    await today.card("Fixture Alpha").waitFor();
    assert.equal(await today.button("Fixture Alpha", MARK).isDisabled(), true);
    finish();
    await today.button("Fixture Alpha", RETRY).waitFor();
  });

  // Hidden with its card, the dialog would be out of sight and still catch Tab.
  await t.test("an open Snooze dialog stays in view and in use", async (t) => {
    const answer = { list: listOf([ALPHA, BETA]) };
    const today = await openToday(t, answer);
    await today.button("Fixture Alpha", "Snooze").click();
    const dialog = today.page.getByRole("dialog");
    await dialog.getByLabel("Next follow-up date").fill("2099-01-02");
    answer.list = null;
    await today.reload(jobEnds(today));
    await today.visible(today.page.getByRole("button", { name: "Retry updates", exact: true })).waitFor();
    assert.equal(await dialog.isVisible(), true);
    assert.equal(await dialog.getByLabel("Next follow-up date").inputValue(), "2099-01-02");
    await dialog.getByRole("button", { name: "Pin date", exact: true }).press("Tab");
    assert.equal(await dialog.evaluate((el) => el.contains(document.activeElement)), true, "Tab stays in the dialog");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await dialog.count(), 0);
  });

  for (const [name, twin] of [["another role", { ...ALPHA, role: "Analyst" }], ["the same role", { ...ALPHA }]]) {
    await t.test(`two rows with one number and company and ${name} both go away`, async (t) => {
      const answer = { list: listOf([ALPHA, twin, BETA]) };
      const today = await openToday(t, answer);
      answer.list = listOf([BETA]);
      await today.reload(jobEnds(today));
      await today.card("Fixture Beta").waitFor();
      assert.equal(await today.card("Fixture Alpha").count(), 0);
    });
  }

  await t.test("a failed save still shows after the role was edited in the tracker", async (t) => {
    const answer = { list: listOf([ALPHA, BETA]), failing: [11] };
    const today = await openToday(t, answer);
    await failAlpha(today);
    answer.list = listOf([{ ...ALPHA, role: "Senior Engineer" }, BETA]);
    await today.reload(jobEnds(today));
    await today.card("Fixture Alpha").getByText("Senior Engineer").waitFor();
    assert.equal(await today.button("Fixture Alpha", RETRY).count(), 1);
  });

  await t.test("logging the last one that is due leaves only Upcoming", async (t) => {
    const today = await openToday(t, { list: listOf([ALPHA]), afterLog: listOf([], [ALPHA]) });
    await today.reload(() => today.button("Fixture Alpha", MARK).click());
    await today.heading("Upcoming").waitFor();
    assert.equal(await today.heading("Follow-ups due").count(), 0);
    assert.equal(await today.card("Fixture Alpha").count(), 0);
  });

  // A date pinned to today stays due until a later day's follow-up is logged.
  await t.test("one that is still due after it was logged shows again", async (t) => {
    const today = await openToday(t, { list: listOf([ALPHA]), afterLog: listOf([ALPHA]) });
    await today.reload(() => today.button("Fixture Alpha", MARK).click());
    await today.button("Fixture Alpha", MARK).waitFor();
    assert.equal(await today.button("Fixture Alpha", MARK).isEnabled(), true);
  });

  await t.test("one that failed and is no longer due goes away", async (t) => {
    const today = await openToday(t, { list: listOf([ALPHA, BETA]), failing: [11], afterLog: listOf([], [ALPHA, BETA]) });
    await failAlpha(today);
    await today.reload(() => today.button("Fixture Beta", MARK).click());
    await today.heading("Upcoming").waitFor();
    assert.equal(await today.card("Fixture Alpha").count(), 0);
  });
});
