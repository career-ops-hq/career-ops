// Optional live regression: use the disposable pipeline-status fixture and a
// localhost server, then set FOLLOWUPS_REPEATED_TEST_URL.
//
// A tracker can hold two applications with one number. Follow-ups told its rows
// apart by number alone, so a search or a reload left one of the two behind, and
// opening the history of one opened both. The list and the status save are
// answered here, not by the server, so nothing is written.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.FOLLOWUPS_REPEATED_TEST_URL;

const entry = (num, company, role, rest = {}) => ({
  num, company, role, date: "2026-10-02", appliedDate: "2026-10-02", status: "applied", score: "4/5", notes: "",
  reportPath: null, contacts: [], daysSinceApplication: 20, daysSinceLastFollowup: null, followupCount: 0,
  followups: [], urgency: "overdue", nextFollowupDate: "2026-10-09", daysUntilNext: -13, ...rest,
});
const ALPHA = entry(12, "Fixture Alpha", "Engineer");
const GAMMA = entry(13, "Fixture Gamma", "Analyst");
const TWINS = [
  ["another company", entry(12, "Fixture Beta", "Designer")],
  ["the same company and another role", entry(12, "Fixture Alpha", "Designer")],
  ["the same company and role", entry(12, "Fixture Alpha", "Engineer")],
];
const listOf = (entries, upcoming = []) => ({
  available: true, entries, upcoming,
  metadata: { analysisDate: "2026-10-22", totalTracked: entries.length, actionable: entries.length, overdue: entries.length, urgent: 0, cold: 0, waiting: 0 },
});

test("Follow-ups tells two applications with one number apart", {
  skip: liveServerSkip("FOLLOWUPS_REPEATED_TEST_URL"),
  timeout: 120_000,
}, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());

  // `answer.list` is what the next load of the list gets.
  async function openFollowups(t, answer) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => page.close());
    page.setDefaultTimeout(15_000);
    await page.route((u) => u.pathname === "/api/followups", (route) => route.fulfill({ json: answer.list }));
    await page.route((u) => u.pathname === "/api/status", (route) => route.fulfill({ json: { status: "Applied" } }));
    await page.goto(`${origin.origin}/followups`);
    const visible = (locator) => locator.filter({ visible: true });
    const row = (text) => visible(page.locator("tbody tr").filter({ has: page.getByRole("button", { name: /follow-up history/ }) }).filter({ hasText: text }));
    const history = visible(page.getByText("No follow-ups logged yet.", { exact: true }));
    // Typing filters the list at once, with no request to wait for. Two frames
    // later the page shows the result, a row left behind included.
    const search = async (text) => {
      await visible(page.getByPlaceholder("Search company or role…")).fill(text);
      await page.waitForFunction(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
    };
    const reload = async (list) => {
      answer.list = list;
      const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/followups");
      await row("Fixture Gamma").getByRole("combobox").selectOption("Responded");
      await loaded;
    };
    await row("Fixture Gamma").waitFor();
    return { page, visible, row, history, search, reload };
  }

  for (const [name, twin] of TWINS) {
    await t.test(`${name}: a search hides both, and clearing it lists each once`, async (t) => {
      const view = await openFollowups(t, { list: listOf([ALPHA, twin, GAMMA]) });
      assert.equal(await view.row("Fixture").count(), 3);
      await view.search("gamma");
      assert.equal(await view.row("Fixture").count(), 1);
      await view.search("");
      assert.equal(await view.row("Fixture").count(), 3);
    });

    await t.test(`${name}: opening one history leaves the other closed`, async (t) => {
      const view = await openFollowups(t, { list: listOf([ALPHA, twin, GAMMA]) });
      await view.row("Fixture").nth(1).getByRole("button", { name: /^Show follow-up history/ }).click();
      await view.history.first().waitFor();
      assert.equal(await view.history.count(), 1);
      assert.equal(await view.row("Fixture").nth(0).getByRole("button", { name: /^Show follow-up history/ }).count(), 1);
    });

    await t.test(`${name}: both go away when the list loads again without them`, async (t) => {
      const view = await openFollowups(t, { list: listOf([ALPHA, twin, GAMMA], [ALPHA, twin, GAMMA]) });
      const upcoming = view.visible(view.page.getByRole("listitem").filter({ hasText: /Fixture (Alpha|Beta|Gamma)/ }));
      assert.equal(await upcoming.count(), 3);
      await view.reload(listOf([{ ...GAMMA, role: "Lead" }], [{ ...GAMMA, role: "Lead" }]));
      await view.row("Lead").waitFor();
      assert.equal(await view.row("Fixture").count(), 1);
      assert.equal(await upcoming.count(), 1);
    });
  }

  await t.test("an open history stays with its row while a search hides the other", async (t) => {
    const view = await openFollowups(t, { list: listOf([ALPHA, entry(12, "Fixture Alpha", "Designer"), GAMMA]) });
    await view.row("Designer").getByRole("button", { name: /^Show follow-up history/ }).click();
    await view.history.waitFor();
    await view.search("designer");
    assert.equal(await view.row("Fixture").count(), 1);
    assert.equal(await view.history.count(), 1, "still open");
    await view.search("engineer");
    assert.equal(await view.row("Fixture").count(), 1);
    assert.equal(await view.history.count(), 0, "the other one was never opened");
  });

  // Logging a follow-up can change which of the two comes first.
  await t.test("each row keeps its status and open history when the list loads again in another order", async (t) => {
    const engineer = ALPHA;
    const designer = entry(12, "Fixture Alpha", "Designer", { status: "interview" });
    const view = await openFollowups(t, { list: listOf([engineer, designer, GAMMA]) });
    await view.row("Engineer").getByRole("button", { name: /^Show follow-up history/ }).click();
    await view.reload(listOf([designer, engineer, { ...GAMMA, role: "Lead" }]));
    await view.row("Lead").waitFor();
    assert.equal(await view.row("Engineer").getByRole("combobox").inputValue(), "Applied");
    assert.equal(await view.row("Designer").getByRole("combobox").inputValue(), "Interview");
    assert.equal(await view.row("Engineer").getByRole("button", { name: /^Hide follow-up history/ }).count(), 1);
    assert.equal(await view.history.count(), 1);
  });
});
