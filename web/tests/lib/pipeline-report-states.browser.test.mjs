// Optional browser regression: use the disposable fixture created by
// node tests/fixtures/pipeline-report-states.mjs as CAREER_OPS_ROOT for a local
// server. Set PIPELINE_REPORT_STATES_TEST_URL and PIPELINE_REPORT_STATES_TEST_ROOT
// to run this suite.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.PIPELINE_REPORT_STATES_TEST_URL;
const root = process.env.PIPELINE_REPORT_STATES_TEST_ROOT;

test("Unreadable and missing reports keep the app shell and a way back", { skip: liveServerSkip("PIPELINE_REPORT_STATES_TEST_URL", "PIPELINE_REPORT_STATES_TEST_ROOT"), timeout: 120_000 }, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inline-status-fixture"), "utf8").trim(), "fictional-only");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const sidebar = () => page.getByRole("complementary").getByRole("navigation");
  const main = () => page.getByRole("main");
  const back = () => main().getByRole("link", { name: /pipeline/i });
  const query = "tab=EVALUATED&min=3.5&sort=company&dir=1&q=Fixture";

  await page.goto(`${origin.origin}/pipeline/12?${query}`);
  await main().getByRole("heading", { name: /#12\b/ }).waitFor({ timeout: 15_000 });
  assert.ok(await sidebar().isVisible(), "sidebar navigation stays on an unreadable report");
  const tryAgain = main().getByRole("button", { name: "Try again" });
  assert.ok(await tryAgain.isVisible(), "unreadable report offers Try again");
  await tryAgain.click();
  await main().getByRole("heading", { name: /#12\b/ }).waitFor({ timeout: 15_000 });
  assert.equal(await back().getAttribute("href"), `/pipeline?${query}`, "unreadable report preserves pipeline filters");
  await back().click();
  await main().getByRole("heading", { name: "Pipeline", level: 1 }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/pipeline", "back link reaches the pipeline list");
  assert.equal(new URL(page.url()).search.slice(1), query, "back link preserves pipeline filters");

  await page.goto(`${origin.origin}/pipeline/999?${query}`);
  await main().getByRole("heading", { name: /#999\b/ }).waitFor({ timeout: 15_000 });
  assert.ok(await sidebar().isVisible(), "sidebar navigation stays on a missing report");
  assert.equal(await back().getAttribute("href"), `/pipeline?${query}`, "missing report preserves pipeline filters");

  await page.goto(`${origin.origin}/pipeline/12`);
  await main().getByRole("heading", { name: /#12\b/ }).waitFor({ timeout: 15_000 });
  const broken = path.join(root, "reports/012-fixture-broken.md");
  fs.rmdirSync(broken);
  fs.writeFileSync(broken, "# Fixture Broken Co — Designer\n\n**URL:** https://jobs.fixture-broken.example/designer\n\nFictional browser test report.\n");
  await main().getByRole("button", { name: "Try again" }).click();
  await main().getByRole("heading", { name: "Fixture Broken Co", exact: true }).waitFor({ timeout: 15_000 });
  await main().getByText("Fictional browser test report.", { exact: true }).waitFor({ timeout: 15_000 });
  assert.equal(await page.getByText("Report #12 could not be read").count(), 0, "Try again shows the repaired report");

  await page.goto(`${origin.origin}/pipeline/11`);
  await main().getByRole("heading", { name: "Fixture States Co", exact: true }).waitFor({ timeout: 15_000 });
  assert.equal(await main().getByRole("button", { name: "Try again" }).count(), 0, "a readable report renders normally");
  assert.deepEqual(errors, []);
});

// The page is addressed by tracker row, and its CV links sent that number where
// /api/cv-pdf reads a report number. A re-evaluated role opened its outdated CV,
// and a row numbered like another role's report opened that role's CV. The PDF
// job and CV Studio do take the row number, and must keep getting it.
for (const [label, row, company, report, wrongReport] of [
  ["a re-evaluated role's CV links open the CV of its current report, not the outdated one", 13, "Fixture Again Co", "014", "013"],
  ["the CV links of a row numbered like another role's report open its own CV", 14, "Fixture Other Co", "015", "014"],
]) {
  test(label, { skip: liveServerSkip("PIPELINE_REPORT_STATES_TEST_URL", "PIPELINE_REPORT_STATES_TEST_ROOT"), timeout: 120_000 }, async (t) => {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const { origin } = new URL(url);
    const cvFor = (number) => `%PDF-1.4\n% CV for report ${number}\n`;
    const served = async (href) => (await page.request.get(new URL(href, origin).href)).text();
    assert.equal(await served(`/api/cv-pdf?n=${row}&company=${encodeURIComponent(company)}`), cvFor(wrongReport), "setup: the row number opens the wrong CV");
    // Answered here: the real route opens the file manager.
    await page.route(/\/api\/cv-reveal\?/, (route) => route.fulfill({ status: 204 }));
    // Refused here, so Regenerate starts no AI run.
    await page.route("**/api/clis", (route) => route.fulfill({ json: { clis: [{ id: "fixture-cli", installed: true }] } }));
    await page.route("**/api/run", (route) => route.fulfill({ status: 422, json: { error: "Fixture: no AI run" } }));
    await page.goto(`${origin}/pipeline/${row}`);
    const main = page.getByRole("main");
    const linked = async (name) => served(await main.getByRole("link", { name }).getAttribute("href"));

    const view = await linked("View tailored CV");
    const download = await linked("Download PDF");
    const [request] = await Promise.all([
      page.waitForRequest(/\/api\/cv-reveal\?/),
      main.getByRole("button", { name: "Show in Finder" }).click(),
    ]);
    // Both routes find the file with locateTailoredPdf, so the PDF route shows
    // which one this query reveals.
    const reveal = await served(`/api/cv-pdf${new URL(request.url()).search}`);

    const own = cvFor(report);
    assert.deepEqual({ view, download, reveal }, { view: own, download: own, reveal: own });

    const studio = await main.getByRole("link", { name: "Review and customize" }).getAttribute("href");
    const [run] = await Promise.all([
      page.waitForRequest("**/api/run"),
      main.getByRole("button", { name: "Regenerate the tailored CV" }).click(),
    ]);
    const { kind, input } = run.postDataJSON();
    assert.deepEqual({ studio, kind, input }, { studio: `/pipeline/${row}/cv-studio`, kind: "pdf", input: String(row) }, "CV Studio and the PDF job take the row number");
  });
}
