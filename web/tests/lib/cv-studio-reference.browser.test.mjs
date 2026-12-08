// CV Studio reference panel (#7409): the archived job description and the
// report beside the editor. Needs CV_STUDIO_REFERENCE_TEST_URL and
// CV_STUDIO_REFERENCE_TEST_ROOT, or `npm run test:browser`. The fixture
// (tests/fixtures/cv-studio-reference.mjs) is fictional.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.CV_STUDIO_REFERENCE_TEST_URL;
const root = process.env.CV_STUDIO_REFERENCE_TEST_ROOT;
const skip = liveServerSkip("CV_STUDIO_REFERENCE_TEST_URL", "CV_STUDIO_REFERENCE_TEST_ROOT");
const DRAFT = "Kept the Tuesday review, reworded but not applied yet.";

function checkRoot() {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.match(fs.readFileSync(path.join(root, "cv.md"), "utf8"), /Not a real candidate/);
  return origin;
}

async function open(t, viewport) {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return { page, errors };
}

const tab = (page, name) => page.getByRole("tablist", { name: "Reference source" }).getByRole("tab", { name, exact: true });
const status = (page) => page.getByRole("status").filter({ hasText: /^(?:Unsaved|Saving|Saved)$/ });

test("desktop: the job description and report sit beside the editor, switching keeps edits and sends nothing", { skip, timeout: 180_000 }, async (t) => {
  const origin = checkRoot();
  const reportFile = path.join(root, "reports", "021-fixture-delta-2026-10-28.md");
  const reportBefore = fs.readFileSync(reportFile, "utf8");
  const { page, errors } = await open(t, { width: 1440, height: 900 });

  await page.goto(`${origin.origin}/pipeline/21/cv-studio`);
  await page.getByRole("heading", { name: "Fixture Delta", exact: true }).waitFor();
  await status(page).filter({ hasText: /^Saved$/ }).waitFor();

  // Preview stays the default view, as before.
  assert.equal(await tab(page, "Preview").getAttribute("aria-selected"), "true");
  const frame = page.frameLocator('iframe[title="Tailored CV preview"]');
  await frame.getByText("Kept the Tuesday review.").waitFor();
  // A marker in the preview document: it is lost if a switch reloads or remounts the iframe.
  await page.evaluate(() => { document.querySelector('iframe[title="Tailored CV preview"]').contentWindow.__studioMarker = 1; });

  // From here, changing the reference must not fetch, save or re-render the
  // Studio route. Production builds also prefetch the sidebar's links at idle;
  // those are other pages, so only the API and this route are counted.
  const requests = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith("/api/") || pathname === "/pipeline/21/cv-studio") requests.push(`${request.method()} ${pathname}`);
  });

  // An unsaved wording draft survives every switch.
  await page.getByRole("button", { name: "Edit wording" }).first().click();
  const draft = page.getByRole("textbox", { name: "Edit bullet" });
  await draft.fill(DRAFT);
  await tab(page, "Job description").click();
  const jd = page.getByTestId("studio-jd-text");
  await jd.waitFor();
  const jdText = await jd.innerText();
  assert.match(jdText, /Fixture Delta is hiring a coordinator/);
  assert.match(jdText, /Fictional responsibility 60:/);
  // The posting is text, never markup.
  assert.match(jdText, /<script>window\.__jdInjected = true<\/script>/);
  assert.equal(await page.evaluate(() => window.__jdInjected ?? null), null);
  assert.equal(await page.locator('[role="tabpanel"] script, [role="tabpanel"] img').count(), 0);
  await page.getByText("Archived in the evaluation report").waitFor();
  // The live posting stays apart from the archive, labelled as possibly changed.
  const live = page.getByRole("link", { name: "Live posting" });
  assert.equal(await live.getAttribute("href"), "https://jobs.example.com/fixture-delta");
  assert.match(await live.locator("xpath=..").innerText(), /the live page may have changed since the evaluation/);

  await tab(page, "Report").click();
  const reportPanel = page.getByRole("tabpanel", { name: "Report" });
  await reportPanel.getByRole("heading", { name: "Role Summary" }).waitFor();
  await reportPanel.getByRole("table").waitFor();
  // A report link must not navigate the Studio away from an open draft.
  const reportLink = reportPanel.getByRole("link", { name: "fixture notes" });
  assert.equal(await reportLink.getAttribute("target"), "_blank");
  assert.match(await reportLink.getAttribute("rel"), /noopener/);
  await tab(page, "Preview").click();
  await tab(page, "Job description").click();
  assert.equal(await draft.inputValue(), DRAFT);
  assert.deepEqual(requests, [], "switching the reference sent requests");
  assert.equal(await page.evaluate(() => document.querySelector('iframe[title="Tailored CV preview"]').contentWindow.__studioMarker ?? null), 1, "a switch reloaded the preview");

  // Long reference content scrolls in its own panel, not the page sideways.
  const layout = await page.evaluate(() => {
    const panel = document.querySelector('[data-testid="studio-jd-text"]').closest('[role="tabpanel"]');
    return { pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth, scrolls: panel.scrollHeight > panel.clientHeight, panelOverflow: panel.scrollWidth > panel.clientWidth + 1 };
  });
  assert.deepEqual(layout, { pageOverflow: false, scrolls: true, panelOverflow: false });

  // Keyboard: arrows move and select, Home and End jump, focus follows.
  await tab(page, "Job description").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await tab(page, "Report").getAttribute("aria-selected"), "true");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Report");
  await page.keyboard.press("Home");
  assert.equal(await tab(page, "Preview").getAttribute("aria-selected"), "true");
  await page.keyboard.press("End");
  assert.equal(await tab(page, "Report").getAttribute("aria-selected"), "true");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await tab(page, "Job description").getAttribute("aria-selected"), "true");

  // The page estimate beside the tabs is the preview's own, kept current while
  // the preview is out of sight.
  const estimate = page.getByTestId("studio-page-estimate");
  await estimate.filter({ hasText: /^2 pages \(estimate\)$/ }).waitFor();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Hide Work Experience section", exact: true }).click();
  await estimate.filter({ hasText: /^1 page \(estimate\)$/ }).waitFor();
  await status(page).filter({ hasText: /^Saved$/ }).waitFor();
  await tab(page, "Preview").click();
  const header = (await page.locator('section[aria-label="Live preview"] .justify-between').innerText()).replace(/\s+/g, " ").trim();
  assert.equal(header, "Live preview 1 page (estimate)");
  assert.equal(await estimate.count(), 0, "the compact estimate hides while the preview shows its own");

  // Undo and autosave behave as before, after any number of switches.
  await tab(page, "Report").click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await estimate.filter({ hasText: /^2 pages \(estimate\)$/ }).waitFor();
  await status(page).filter({ hasText: /^Saved$/ }).waitFor();
  const saved = JSON.parse(fs.readFileSync(path.join(root, ".career-ops-web", "cv-studio", "021.json"), "utf8"));
  assert.deepEqual(saved.hidden, []);
  assert.equal(fs.readFileSync(reportFile, "utf8"), reportBefore, "the Studio never writes the report");

  // The way back is unchanged.
  assert.equal(await page.getByRole("link", { name: "Report #21" }).getAttribute("href"), "/pipeline/21");
  assert.deepEqual(errors, []);
});

test("desktop: a jds/ capture, a missing description and an unsupported layout each say what they are", { skip, timeout: 120_000 }, async (t) => {
  const origin = checkRoot();
  const { page, errors } = await open(t, { width: 1280, height: 800 });

  await page.goto(`${origin.origin}/pipeline/22/cv-studio`);
  await page.getByRole("heading", { name: "Fixture Echo", exact: true }).waitFor();
  await tab(page, "Job description").click();
  assert.equal((await page.getByTestId("studio-jd-text").innerText()).trim(), "Fixture Echo coordinator posting, captured as text.\n\nRequirements\n- Fictional requirement from the capture.");
  await page.getByText("jds/022-fixture-echo-coordinator.md").waitFor();

  await page.goto(`${origin.origin}/pipeline/23/cv-studio`);
  await page.getByRole("heading", { name: "Fixture Foxtrot", exact: true }).waitFor();
  await tab(page, "Job description").click();
  const panel = page.getByRole("tabpanel", { name: "Job description" });
  await panel.getByText("No archived job description", { exact: true }).waitFor();
  assert.equal(await page.getByTestId("studio-jd-text").count(), 0);
  // The editor works without a job description.
  await page.getByRole("button", { name: "Hide bullet", exact: true }).click();
  await page.getByRole("button", { name: "Show bullet", exact: true }).waitFor();
  await page.getByRole("button", { name: "Undo", exact: true }).click();

  await page.goto(`${origin.origin}/pipeline/24/cv-studio`);
  await page.getByRole("heading", { name: "This CV layout is not supported yet" }).waitFor();
  assert.equal(await page.getByRole("tablist", { name: "Reference source" }).count(), 0);
  assert.deepEqual(errors.filter((e) => !/status of 422/.test(e)), []);
});

test("mobile: one column, the Edit CV / Reference switch keeps the draft and the preview stays reachable", { skip, timeout: 120_000 }, async (t) => {
  const origin = checkRoot();
  const { page, errors } = await open(t, { width: 375, height: 812 });

  await page.goto(`${origin.origin}/pipeline/21/cv-studio`);
  await page.getByRole("heading", { name: "Fixture Delta", exact: true }).waitFor();
  const view = page.getByRole("group", { name: "Studio view" });
  const editor = page.getByRole("region", { name: "CV editor" });
  assert.equal(await view.getByRole("button", { name: "Edit CV" }).getAttribute("aria-pressed"), "true");
  await editor.getByRole("button", { name: "Edit wording" }).first().click();
  await page.getByRole("textbox", { name: "Edit bullet" }).fill("A draft that is not applied yet.");

  // The reference is out of reach while editing: not focusable, not announced.
  // The page estimate stays in view beside the switch.
  assert.equal(await page.getByRole("tablist", { name: "Reference source" }).count(), 0);
  await page.getByTestId("studio-page-estimate-narrow").filter({ hasText: /^2 pages \(estimate\)$/ }).waitFor();
  await view.getByRole("button", { name: "Reference" }).click();
  assert.equal(await editor.isVisible(), false);
  assert.equal(await page.getByTestId("studio-page-estimate-narrow").count(), 0);
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await tab(page, "Job description").click();
  await page.getByTestId("studio-jd-text").waitFor();
  assert.ok((await sideways()) <= 0, "the long job description scrolls sideways on a phone");
  await tab(page, "Report").click();
  await page.getByRole("tabpanel", { name: "Report" }).getByRole("table").waitFor();
  assert.ok((await sideways()) <= 0, "the report scrolls sideways on a phone");
  await tab(page, "Preview").click();
  await page.frameLocator('iframe[title="Tailored CV preview"]').getByText("Kept the Tuesday review.").waitFor();

  await view.getByRole("button", { name: "Edit CV" }).click();
  assert.equal(await page.getByRole("textbox", { name: "Edit bullet" }).inputValue(), "A draft that is not applied yet.");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `no sideways scroll on a phone (${overflow}px)`);
  assert.deepEqual(errors, []);
});
