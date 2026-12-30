// Disposable fictional inbox; AI calls are intercepted and never reach a CLI.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.SHORTLIST_SCORE_ONE_TEST_URL;
const alpha = "https://example.com/fixture-alpha";
const beta = "https://example.com/fixture-beta";
const run = (id, input, extra) => ({ id, title: "Fixture", kind: "evaluate", input, steps: [], text: "", startedAt: 1, endedAt: 2, ...extra });

async function openInbox(t, { jobs = [], cli = true } = {}) {
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const requests = [];
  await page.addInitScript(({ alpha, beta, jobs, cli }) => {
    // Only the first page load is seeded, so a reload shows what the app saved.
    if (localStorage.getItem("fixture-seeded")) return;
    localStorage.setItem("fixture-seeded", "1");
    if (cli) localStorage.setItem("career-ops:config", JSON.stringify({ cliId: "fixture-cli" }));
    localStorage.setItem("career-ops:first-score-seen", "1");
    localStorage.setItem("career-ops:evaluation-sections", JSON.stringify(["summary"]));
    localStorage.setItem("career-ops:shortlist", JSON.stringify([
      { url: alpha, company: "Fixture Alpha", role: "Engineer" },
      { url: beta, company: "Fixture Beta", role: "Designer" },
    ]));
    localStorage.setItem("career-ops:jobs", JSON.stringify(jobs));
  }, { alpha, beta, jobs, cli });
  await page.route("**/api/**", (route) => route.request().method() === "GET" ? route.continue() : route.abort());
  await page.route("**/api/clis", (route) => route.fulfill({ json: { clis: [{ id: "fixture-cli", installed: true }] } }));
  await page.route("**/api/run", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 422, json: { error: "Fixture: no AI run" } });
  });
  await page.goto(`${url}/pipeline`);
  await page.getByRole("button", { name: /^Shortlist/ }).click();
  return { page, requests };
}

test("one shortlist item is scored alone, after its cost is confirmed", {
  skip: liveServerSkip("SHORTLIST_SCORE_ONE_TEST_URL"), timeout: 60_000,
}, async (t) => {
  const done = run("done-fixture", "https://example.com/earlier", { status: "done", evaluationSections: ["summary"], cost: { tokens: 40_000, usd: 0.5 } });
  const { page, requests } = await openInbox(t, { jobs: [done] });
  await page.getByRole("button", { name: "Score this: Fixture Beta", exact: true }).click();
  // The question states the price of one run, not of the whole shortlist.
  const item = page.locator("li").filter({ has: page.getByRole("button", { name: "Score 1 now", exact: true }) });
  assert.match(await item.innerText(), /40k tokens · ≈ \$0\.50/);
  await page.setViewportSize({ width: 375, height: 800 });
  assert.ok(await item.getByText("≈ 40k tokens · ≈ $0.50").isVisible(), "a phone shows the cost beside the confirm too");
  await page.setViewportSize({ width: 1280, height: 1000 });
  await item.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "Score 1 now", exact: true }).count(), 0);
  assert.equal(requests.length, 0, "nothing runs before the confirm");

  // Asking about everything closes the question about one item.
  await page.getByRole("button", { name: "Score this: Fixture Beta", exact: true }).click();
  await page.getByRole("button", { name: /^Score 2 ·/ }).click();
  assert.equal(await page.getByRole("button", { name: "Score 1 now", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Score 2 now", exact: true }).waitFor();

  await page.getByRole("button", { name: "Score this: Fixture Beta", exact: true }).click();
  const request = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/run");
  await page.getByRole("button", { name: "Score 1 now", exact: true }).click();
  await request;
  await page.waitForURL(/\/jobs\/job-/);
  assert.deepEqual(requests.map((r) => [r.kind, r.input, r.evaluationSections]), [["evaluate", beta, ["summary"]]]);

  await page.goto(`${url}/pipeline`);
  await page.getByRole("button", { name: "Shortlist (1)" }).click();
  await page.getByRole("button", { name: "Score this: Fixture Alpha", exact: true }).waitFor();
});

test("an item that is scored or stopped links to its result and cannot be scored again", {
  skip: liveServerSkip("SHORTLIST_SCORE_ONE_TEST_URL"), timeout: 60_000,
}, async (t) => {
  const { page } = await openInbox(t, { jobs: [
    run("scored-fixture", alpha, { status: "done", reportN: 7, result: { score: 4.2, summary: "", tone: "good" } }),
    run("stopped-fixture", beta, { status: "gated", gate: { reason: "dealbreaker", message: "Check the location requirement.", confirmationRequired: true } }),
  ] });
  const tray = page.locator("li").filter({ has: page.getByRole("button", { name: /^Remove / }) });
  assert.equal(await tray.filter({ hasText: "Fixture Alpha" }).getByRole("link", { name: "4.2/5" }).getAttribute("href"), "/pipeline/7");
  assert.equal(await tray.filter({ hasText: "Fixture Beta" }).getByRole("link", { name: "Needs review" }).getAttribute("href"), "/jobs/stopped-fixture");
  assert.equal(await page.getByRole("button", { name: /^Score this/ }).count(), 0);
});

test("without an AI set up, scoring one item offers the setup instead of a run", {
  skip: liveServerSkip("SHORTLIST_SCORE_ONE_TEST_URL"), timeout: 60_000,
}, async (t) => {
  const { page, requests } = await openInbox(t, { cli: false });
  await page.getByRole("button", { name: "Score this: Fixture Alpha", exact: true }).click();
  await page.getByText("No AI configured.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Score 1 now", exact: true }).count(), 0);
  assert.equal(requests.length, 0);
});
