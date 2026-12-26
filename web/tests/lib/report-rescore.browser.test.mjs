// Disposable fictional report (tests/fixtures/report-print.mjs); AI calls are
// intercepted and never reach a CLI.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.REPORT_RESCORE_TEST_URL;
const posting = "https://jobs.fixture-print.example/platform-engineer";

async function openReport(t, jobs) {
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const requests = [];
  await page.addInitScript((jobs) => {
    localStorage.setItem("career-ops:config", JSON.stringify({ cliId: "fixture-cli" }));
    localStorage.setItem("career-ops:first-score-seen", "1");
    localStorage.setItem("career-ops:evaluation-sections", JSON.stringify(["summary"]));
    localStorage.setItem("career-ops:jobs", JSON.stringify(jobs));
  }, jobs);
  await page.route("**/api/**", (route) => route.request().method() === "GET" ? route.continue() : route.abort());
  await page.route("**/api/clis", (route) => route.fulfill({ json: { clis: [{ id: "fixture-cli", installed: true }] } }));
  await page.route("**/api/run", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 422, json: { error: "Fixture: no AI run" } });
  });
  await page.goto(`${url}/pipeline/21`);
  await page.getByRole("heading", { name: "Fixture Print Co", level: 1 }).waitFor();
  return { page, requests };
}

test("a report's posting is evaluated again only after the cost is confirmed", {
  skip: liveServerSkip("REPORT_RESCORE_TEST_URL"), timeout: 60_000,
}, async (t) => {
  const { page, requests } = await openReport(t, [{
    id: "done-fixture", title: "Fixture", kind: "evaluate", input: posting, status: "done", steps: [], text: "",
    startedAt: 1, endedAt: 2, evaluationSections: ["summary"], cost: { tokens: 40_000, usd: 0.5 },
  }]);
  const toggle = page.getByRole("button", { name: "Re-score", exact: true });
  await toggle.click();
  const panel = page.getByRole("group", { name: "Re-score", exact: true });
  assert.match(await panel.innerText(), /40k tokens · ≈ \$0\.50/);
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await panel.count(), 0);
  assert.equal(requests.length, 0, "nothing runs before the confirm");

  await toggle.click();
  const request = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/run");
  await panel.getByRole("button", { name: "Re-score now", exact: true }).click();
  await request;
  await page.waitForURL(/\/jobs\/job-/);
  assert.deepEqual(requests.map((r) => [r.kind, r.input, r.evaluationSections]), [["evaluate", posting, ["summary"]]]);
});

test("a stopped evaluation is opened for review instead of run again", {
  skip: liveServerSkip("REPORT_RESCORE_TEST_URL"), timeout: 60_000,
}, async (t) => {
  const { page } = await openReport(t, [{
    id: "stopped-fixture", title: "Fixture", kind: "evaluate", input: posting, status: "gated", steps: [], text: "", startedAt: 1, endedAt: 2,
    gate: { reason: "dealbreaker", message: "Check the location requirement.", confirmationRequired: true },
  }]);
  const link = page.locator("main").getByRole("link", { name: "Needs review", exact: true });
  await link.waitFor();
  assert.equal(await link.getAttribute("href"), "/jobs/stopped-fixture");
  assert.equal(await page.getByRole("button", { name: "Re-score", exact: true }).count(), 0);
});
