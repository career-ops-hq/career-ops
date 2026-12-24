// Explore keeps a role whose scan-history write failed, and offers to try again.
// Run with EXPLORE_HISTORY_TEST_URL=http://127.0.0.1:<port> against disposable data
// (node tests/browser-suites.mjs explore-history-retry does both).
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const base = process.env.EXPLORE_HISTORY_TEST_URL;
const offer = (id) => ({ url: `https://example.com/jobs/${id}`, company: "Acme", title: `Role ${id}`, location: "", ats: "web", source: "web" });
const snapshot = (offers) => ({
  v: 1, mode: "ai", phase: "results", offers, matchCount: offers.length, companiesScanned: 0, companiesAvailable: 0,
  capHit: false, droppedNoDate: 0, sources: {}, partial: false, status: null, error: null, scannerMissing: false,
  added: [], aiTrace: [], aiCost: { searches: 0, candidates: 0, fetches: 0 }, aiIntent: "x",
});

test("a missed scan-history record can be tried again, also after an AI search", { skip: liveServerSkip("EXPLORE_HISTORY_TEST_URL"), timeout: 120_000 }, async (t) => {
  const origin = new URL(base);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();

  // Answers are held until the test gives them, so two adds can overlap.
  const sent = [];
  await page.route("**/api/logo?**", (route) => route.abort());
  await page.route("**/api/explore/add", (route) => {
    const { offers, historyOnly } = route.request().postDataJSON();
    const ids = offers.map((o) => o.url.split("/").pop());
    return new Promise((done) => sent.push({ ids, historyOnly, answer: (json) => done(route.fulfill({ json })) }));
  });
  const nextAdd = async (n) => {
    for (let i = 0; i < 100 && sent.length < n; i++) await page.waitForTimeout(50);
    assert.equal(sent.length, n);
    return sent[n - 1];
  };
  const open = async (snap) => {
    await page.goto(`${origin.origin}/explore`);
    await page.evaluate((s) => sessionStorage.setItem("career-ops:explore-results", s), JSON.stringify(snap));
    await page.reload();
  };
  const note = page.getByText("The scan history could not be updated.");
  const retry = page.locator("p", { has: note }).or(note).getByRole("button", { name: "Try again" });
  const addButtons = page.getByRole("button", { name: "Add to pipeline" });
  const marked = page.getByRole("button", { name: "In pipeline" });

  // Two adds in flight at once, and both miss the history.
  await open(snapshot([offer("a"), offer("b"), offer("c")]));
  await addButtons.first().click();
  const first = await nextAdd(1);
  await addButtons.nth(1).click();
  const second = await nextAdd(2);
  first.answer({ added: 1, historyError: "disk full" });
  second.answer({ added: 1, historyError: "disk full" });
  await marked.nth(1).waitFor();
  await note.waitFor();

  // Still offered after a reload; it sends exactly those two.
  await page.reload();
  await retry.click();
  const again = await nextAdd(3);
  assert.deepEqual([...again.ids].sort(), [...first.ids, ...second.ids].sort());
  assert.deepEqual([first.historyOnly, second.historyOnly, again.historyOnly], [false, false, true], "without adding to the Inbox");
  assert.equal(await retry.isDisabled(), true, "not twice at once");
  again.answer({ added: 0 });
  await note.waitFor({ state: "detached" });
  assert.equal(await marked.count(), 2);

  // Not shown above results that don't hold the role.
  await open({ ...snapshot([offer("d")]), added: [offer("a").url], historyMissing: [offer("a").url] });
  await addButtons.first().waitFor();
  assert.equal(await note.count(), 0);
});
