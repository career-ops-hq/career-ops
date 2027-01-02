// Disposable fictional inbox; AI calls are intercepted and never reach a CLI.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";
import { FULL_EVALUATION } from "../../src/lib/evaluation-options.mjs";

const url = process.env.EVALUATION_OPTIONS_TEST_URL;
test("evaluation choices survive navigation and reach pasted-URL and shortlist workers", {
  skip: liveServerSkip("EVALUATION_OPTIONS_TEST_URL"), timeout: 60_000,
}, async (t) => {
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const requests = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("career-ops:config", JSON.stringify({ cliId: "fixture-cli" }));
    localStorage.setItem("career-ops:first-score-seen", "1");
  });
  // Refuse all unhandled writes, including accidental real AI calls.
  await page.route("**/api/**", (route) => route.request().method() === "GET"
    ? route.continue() : route.fulfill({ status: 400, json: { error: "Fixture blocks writes" } }));
  await page.route("**/api/clis", (route) => route.fulfill({ json: { clis: [{ id: "fixture-cli", installed: true }] } }));
  await page.route("**/api/run", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 422, json: { error: "Fixture: no AI run" } });
  });
  async function scoreQuick(input) {
    const request = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/run");
    await page.getByPlaceholder("Paste a job URL to evaluate…").fill(input);
    await page.getByRole("button", { name: "Evaluate", exact: true }).click();
    await request;
  }
  await page.goto(url);
  await page.getByText("Evaluation options · full evaluation", { exact: true }).click();
  const options = page.getByRole("group", { name: "Evaluation sections" });
  assert.equal(await options.getByRole("checkbox").count(), FULL_EVALUATION.length);
  assert.equal(await options.getByRole("checkbox", { checked: true }).count(), FULL_EVALUATION.length);
  await scoreQuick("https://example.com/fixture-full");
  assert.deepEqual(requests.at(-1).evaluationSections, [...FULL_EVALUATION]);
  await options.getByRole("button", { name: "Essentials", exact: true }).click();
  await options.getByRole("checkbox", { name: /Job summary/ }).uncheck();
  await scoreQuick("https://example.com/fixture-fit-only");
  assert.deepEqual(requests.at(-1).evaluationSections, []);
  await options.getByRole("checkbox", { name: /Interview preparation/ }).check();
  await page.reload();
  await page.getByText("Evaluation options · 1 optional sections", { exact: true }).click();
  assert.equal(await options.getByRole("checkbox", { name: /Interview preparation/ }).isChecked(), true);
  assert.equal(await options.getByRole("checkbox", { checked: true }).count(), 1);

  await page.goto(`${url}/pipeline`);
  await page.locator("li:visible").filter({ hasText: "Fixture Alpha" }).getByRole("button", { name: /Save/ }).click();
  await page.getByRole("button", { name: /^Score 1 ·/ }).click();
  assert.equal(await options.getByRole("checkbox", { name: /Interview preparation/ }).isChecked(), true);
  await options.getByRole("button", { name: "Essentials", exact: true }).click();
  const request = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/run");
  await page.getByRole("button", { name: "Score 1 now", exact: true }).click();
  await request;
  assert.equal(requests.at(-1).input, "https://example.com/fixture-alpha");
  assert.deepEqual(requests.at(-1).evaluationSections, ["summary"]);
  assert.equal(requests.length, 3);
  assert.deepEqual(errors, []);
});

test("invalid evaluation selections are rejected before CLI discovery", {
  skip: liveServerSkip("EVALUATION_OPTIONS_TEST_URL"),
}, async () => {
  const response = await fetch(`${url}/api/run`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "evaluate", input: "https://example.com/fixture", cliId: "nonexistent", evaluationSections: ["invented"] }) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /valid evaluation sections/);
});

test("scoring a saved shortlist leaves a stopped evaluation in review", {
  skip: liveServerSkip("EVALUATION_OPTIONS_TEST_URL"), timeout: 60_000,
}, async (t) => {
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const alpha = "https://example.com/fixture-alpha";
  const beta = "https://example.com/fixture-beta";
  await page.addInitScript(({ alpha, beta }) => {
    localStorage.setItem("career-ops:config", JSON.stringify({ cliId: "fixture-cli" }));
    localStorage.setItem("career-ops:first-score-seen", "1");
    localStorage.setItem("career-ops:shortlist", JSON.stringify([
      { url: alpha, company: "Fixture Alpha", role: "Engineer" },
      { url: beta, company: "Fixture Beta", role: "Designer" },
    ]));
    localStorage.setItem("career-ops:jobs", JSON.stringify([{
      id: "stopped-fixture", title: "Fixture Alpha", kind: "evaluate", status: "gated", input: alpha,
      gate: { reason: "dealbreaker", message: "Check the location requirement.", confirmationRequired: true },
      steps: [], text: "", startedAt: 1, endedAt: 2,
    }]));
  }, { alpha, beta });
  const requests = [];
  await page.route("**/api/**", (route) => route.request().method() === "GET"
    ? route.continue() : route.abort());
  await page.route("**/api/clis", (route) => route.fulfill({ json: { clis: [{ id: "fixture-cli", installed: true }] } }));
  await page.route("**/api/run", (route) => {
    requests.push(route.request().postDataJSON().input);
    return route.fulfill({ status: 422, json: { error: "Fixture: no AI run" } });
  });

  await page.goto(`${url}/pipeline`);
  await page.getByText("1 posting needs review. Open the stopped evaluations from the inbox.", { exact: true }).waitFor();
  await page.getByRole("button", { name: /^Score 1 ·/ }).click();
  const request = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/run");
  await page.getByRole("button", { name: "Score 1 now", exact: true }).click();
  await request;
  await page.getByRole("button", { name: "Shortlist (1)" }).waitFor();
  assert.deepEqual(requests, [beta]);
  assert.equal(await page.getByRole("button", { name: /^Score \d/ }).count(), 0);
});

test("a run that finished an earlier save shows the kept report's score", {
  skip: liveServerSkip("EVALUATION_OPTIONS_TEST_URL"), timeout: 60_000,
}, async (t) => {
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  await page.addInitScript(() => {
    localStorage.setItem("career-ops:config", JSON.stringify({ cliId: "fixture-cli" }));
    localStorage.setItem("career-ops:first-score-seen", "1");
  });
  await page.route("**/api/**", (route) => route.request().method() === "GET"
    ? route.continue() : route.abort());
  await page.route("**/api/clis", (route) => route.fulfill({ json: { clis: [{ id: "fixture-cli", installed: true }] } }));
  await page.route("**/api/run", (route) => route.fulfill({
    contentType: "application/x-ndjson",
    body: [
      { type: "text", text: "VERDICT: 3.1/5 — Second opinion\n" },
      { type: "done", tokens: 10, reportN: 1, verdict: "VERDICT: 4.2/5 — Earlier evaluation kept, report 001" },
    ].map((event) => JSON.stringify(event) + "\n").join(""),
  }));
  await page.route("**/api/runs/save", (route) => route.fulfill({ json: { ok: true } }));

  await page.goto(url);
  await page.getByPlaceholder("Paste a job URL to evaluate…").fill("https://example.com/fixture-kept");
  const saved = page.waitForRequest("**/api/runs/save");
  await page.getByRole("button", { name: "Evaluate", exact: true }).click();
  const { result } = (await saved).postDataJSON();
  assert.equal(result.score, 4.2);
  assert.equal(result.summary, "Earlier evaluation kept, report 001");
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("career-ops:jobs") || "[]")[0]?.result?.score === 4.2);
});
