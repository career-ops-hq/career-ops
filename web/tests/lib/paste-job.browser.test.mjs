// Browser regression for Add job → Paste text and Choose file (#7854), on the inbox-undo
// fixture's disposable fictional root. Set PASTE_JOB_TEST_URL and
// PASTE_JOB_TEST_ROOT, or run `npm run test:browser paste-job`.
//
// The capture route runs for real (it writes the fixture's pipeline.md and
// jds/); /api/run is intercepted, so no AI CLI is ever started.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.PASTE_JOB_TEST_URL;
const root = process.env.PASTE_JOB_TEST_ROOT;

/** A real one-page PDF with a text layer, one text line per entry. */
function pdfFixture(lines) {
  const stream = "BT /F1 10 Tf 40 760 Td " + lines.map((line, i) => `${i ? "0 -14 Td " : ""}(${line}) Tj`).join("\n") + " ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const at = Buffer.byteLength(out);
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

const JD = (n) => `Fixture Platform Engineer ${n}\n\n${"Own the fictional deploy pipeline and its build cache. ".repeat(8)}`;

test("Paste text: keyboard tabs, validation with focus, Add to pipeline and Evaluate", {
  skip: liveServerSkip("PASTE_JOB_TEST_URL", "PASTE_JOB_TEST_ROOT"), timeout: 120_000,
}, async (t) => {
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname));
  const relative = path.relative(os.tmpdir(), fs.realpathSync(root));
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inbox-undo-fixture"), "utf8").trim(), "fictional-only");
  const pipelinePath = path.join(root, "data", "pipeline.md");
  const jdsDir = path.join(root, "jds");
  const jds = () => (fs.existsSync(jdsDir) ? fs.readdirSync(jdsDir) : []);

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("career-ops:config", JSON.stringify({ cliId: "fixture-cli" }));
    localStorage.setItem("career-ops:first-score-seen", "1");
  });
  const runs = [];
  const captures = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/pipeline/capture") captures.push(request.postDataJSON());
  });
  await page.route("**/api/clis", (route) => route.fulfill({ json: { clis: [{ id: "fixture-cli", installed: true }] } }));
  await page.route("**/api/run", (route) => {
    runs.push(route.request().postDataJSON());
    return route.fulfill({ status: 422, json: { error: "Fixture: no AI run" } });
  });

  await page.goto(url);
  const linkTab = page.getByRole("tab", { name: "Link", exact: true });
  const pasteTab = page.getByRole("tab", { name: "Paste text", exact: true });
  assert.equal(await linkTab.getAttribute("aria-selected"), "true");
  assert.equal(await pasteTab.getAttribute("tabindex"), "-1", "one tab stop for the tab list");

  // Keyboard: ArrowRight selects and focuses Paste text; the URL field hides.
  await linkTab.focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await pasteTab.getAttribute("aria-selected"), "true");
  assert.equal(await pasteTab.evaluate((el) => el === document.activeElement), true);
  assert.equal(await page.getByPlaceholder("Paste a job URL to evaluate…").isVisible(), false);

  const panel = page.getByRole("tabpanel", { name: "Paste text" });
  const text = panel.getByRole("textbox", { name: "Job description" });
  const evaluate = panel.getByRole("button", { name: "Evaluate", exact: true });
  const add = panel.getByRole("button", { name: "Add to pipeline", exact: true });

  // An empty paste is answered inline, focus returns to the text, nothing is sent.
  await evaluate.click();
  await panel.getByRole("status").filter({ hasText: "Paste the job description first." }).waitFor();
  assert.equal(await text.evaluate((el) => el === document.activeElement), true);
  assert.equal(await text.getAttribute("aria-invalid"), "true");
  await text.fill("Fixture Engineer at Fixture Co");
  await add.click();
  await panel.getByRole("status").filter({ hasText: /only 30 characters/ }).waitFor();
  assert.deepEqual(captures, []);
  assert.deepEqual(runs, []);

  // Add to pipeline: an Inbox row for the saved reference, no worker.
  const before = fs.readFileSync(pipelinePath, "utf8");
  await text.fill(JD(1));
  await panel.getByRole("textbox", { name: /Company/ }).fill("Fixture Paste Co");
  await panel.getByRole("textbox", { name: /Role/ }).fill("Platform Engineer");
  await add.click();
  await panel.getByRole("status").filter({ hasText: "Added to pipeline — not evaluated, job description saved." }).waitFor();
  assert.equal(await text.inputValue(), "", "the form clears after a save");
  assert.equal(captures.at(-1).pipeline, true);
  const added = fs.readFileSync(pipelinePath, "utf8");
  const row = added.split("\n").find((line) => line.includes("Fixture Paste Co"));
  assert.match(row ?? "", /^- \[ \] local:jds\/\S+\.md \| Fixture Paste Co \| Platform Engineer$/);
  const addedLines = new Set(added.split("\n"));
  for (const line of before.split("\n").filter((l) => l.trim())) assert.ok(addedLines.has(line), `kept: ${line}`);
  assert.equal(jds().length, 1);
  assert.deepEqual(runs, []);

  // Evaluate: archived without a row, then the evaluate worker gets the reference.
  await text.fill(JD(2));
  await evaluate.click();
  // Each action gets its own 15 s, so earlier steps cannot spend a later wait.
  const waitForRuns = async (count) => {
    const start = Date.now();
    while (runs.length < count && Date.now() - start < 15_000) await page.waitForTimeout(50);
    assert.equal(runs.length, count, `evaluate request ${count} was sent`);
  };
  await waitForRuns(1);
  assert.equal(runs.length, 1, "Evaluate started one run");
  assert.equal(runs[0].kind, "evaluate");
  assert.match(runs[0].input, /^local:jds\/[^/]+\.md$/);
  assert.ok(jds().includes(runs[0].input.slice("local:jds/".length)), "the run names the archive just written");
  assert.equal(captures.at(-1).pipeline, false);
  assert.equal(fs.readFileSync(pipelinePath, "utf8"), added, "Evaluate adds no Inbox row");

  // Add to pipeline after Evaluate: the missing row, citing Evaluate's archive.
  const status = (hasText) => panel.getByRole("status").filter({ hasText }).waitFor();
  await text.fill(JD(2));
  await add.click();
  await status("Added to pipeline — not evaluated, job description saved.");
  const rowsFor = (reference) => fs.readFileSync(pipelinePath, "utf8").split("\n").filter((line) => line.includes(reference));
  assert.deepEqual(rowsFor(runs[0].input), [`- [ ] ${runs[0].input}`]);
  assert.equal(jds().length, 2, "no second archive");
  await text.fill(JD(2));
  await add.click();
  await status("That job description is already in your pipeline — nothing changed.");
  assert.equal(rowsFor(runs[0].input).length, 1);

  // Evaluate after Add to pipeline: the run cites the row's archive, nothing is added.
  const withRows = fs.readFileSync(pipelinePath, "utf8");
  const firstRef = row.split(" | ")[0].replace(/^- \[ \] /, "");
  await text.fill(JD(1));
  await evaluate.click();
  await waitForRuns(2);
  assert.equal(runs[1].input, firstRef);
  assert.equal(fs.readFileSync(pipelinePath, "utf8"), withRows);
  assert.equal(jds().length, 2);

  // Back to Link with ArrowLeft: the URL flow is the one it always was.
  await pasteTab.focus();
  await page.keyboard.press("ArrowLeft");
  assert.equal(await linkTab.getAttribute("aria-selected"), "true");
  await page.getByPlaceholder("Paste a job URL to evaluate…").fill("https://example.com/fixture-url");
  await page.getByRole("tabpanel", { name: "Link" }).getByRole("button", { name: "Evaluate", exact: true }).click();
  await waitForRuns(3);
  assert.equal(runs[2].input, "https://example.com/fixture-url");

  assert.deepEqual(errors, []);
});

test("Choose file: keyboard opens the picker, the text lands in the box for review, refusals return focus", {
  skip: liveServerSkip("PASTE_JOB_TEST_URL", "PASTE_JOB_TEST_ROOT"), timeout: 120_000,
}, async (t) => {
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname));
  assert.equal(fs.readFileSync(path.join(root, ".inbox-undo-fixture"), "utf8").trim(), "fictional-only");
  const pipelinePath = path.join(root, "data", "pipeline.md");
  const jdsDir = path.join(root, "jds");
  const jds = () => (fs.existsSync(jdsDir) ? fs.readdirSync(jdsDir) : []);
  const { docxFixture } = await import("../helpers/docx-fixture.mjs");

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("career-ops:config", JSON.stringify({ cliId: "fixture-cli" }));
    localStorage.setItem("career-ops:first-score-seen", "1");
  });
  const extracts = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/jd/extract") extracts.push(request.url());
  });
  // One listener for the whole page, added before it loads. Playwright turns
  // file chooser interception on when a listener is added and off when the last
  // one goes, asynchronously, so a fresh waitForEvent per picker can miss one
  // opened straight after it is added: the native picker shows instead.
  const choosers = [];
  let nextChooser = null;
  page.on("filechooser", (chooser) => {
    if (nextChooser) nextChooser(chooser);
    else choosers.push(chooser);
    nextChooser = null;
  });
  await page.route("**/api/clis", (route) => route.fulfill({ json: { clis: [{ id: "fixture-cli", installed: true }] } }));
  await page.route("**/api/run", (route) => route.fulfill({ status: 422, json: { error: "Fixture: no AI run" } }));

  await page.goto(url);
  await page.getByRole("tab", { name: "Paste text", exact: true }).click();
  const panel = page.getByRole("tabpanel", { name: "Paste text" });
  await panel.waitFor({ state: "visible" });
  const text = panel.getByRole("textbox", { name: "Job description" });
  const choose = panel.getByRole("button", { name: "Choose file", exact: true });
  const status = panel.getByRole("status");
  const isFocused = (locator) => locator.evaluate((el) => el === document.activeElement);
  // Enter on the focused Choose file button, and the picker it opens.
  const openPicker = async (step) => {
    try {
      choosers.length = 0;
      let timer;
      const opened = new Promise((resolve, reject) => {
        nextChooser = (chooser) => {
          clearTimeout(timer);
          resolve(chooser);
        };
        timer = setTimeout(() => reject(new Error("no filechooser event within 10 s")), 10_000);
      });
      await page.keyboard.press("Enter");
      return await opened;
    } catch (error) {
      const state = await choose.evaluate((el) => ({ focused: el === document.activeElement, active: document.activeElement?.outerHTML.slice(0, 120), ariaDisabled: el.getAttribute("aria-disabled") }));
      throw new Error(`${step}: no file picker opened (${JSON.stringify(state)}): ${error.message}`);
    }
  };

  // Keyboard: Tab reaches the button from the text box, Enter opens the picker.
  await text.focus();
  let reached = false;
  for (let i = 0; i < 6 && !reached; i++) {
    await page.keyboard.press("Tab");
    reached = await isFocused(choose);
  }
  assert.ok(reached, "Choose file is in the tab order after the text box");
  const POSTING = `Fixture Upload Engineer\n${"Run the fictional upload service and its queue. ".repeat(8).trim()}`;
  const chooser = await openPicker("first file");
  await chooser.setFiles({ name: "fixture-posting.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: docxFixture(POSTING) });
  await status.filter({ hasText: /^Read [\d,]+ characters from fixture-posting\.docx\. Check the text/ }).waitFor();
  assert.equal(await text.inputValue(), POSTING);
  await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
  assert.notEqual(await text.getAttribute("aria-invalid"), "true");

  // Saving it is the pasted-text save: one local:jds row, one archive.
  const jdsBefore = jds().length;
  await panel.getByRole("textbox", { name: /Company/ }).fill("Fixture Upload Co");
  await panel.getByRole("button", { name: "Add to pipeline", exact: true }).click();
  await status.filter({ hasText: "Added to pipeline — not evaluated, job description saved." }).waitFor();
  const row = fs.readFileSync(pipelinePath, "utf8").split("\n").find((line) => line.includes("Fixture Upload Co"));
  assert.match(row ?? "", /^- \[ \] local:jds\/\S+\.md \| Fixture Upload Co$/);
  assert.equal(jds().length, jdsBefore + 1);
  const saved = fs.readFileSync(path.join(jdsDir, row.match(/local:jds\/(\S+\.md)/)[1]), "utf8");
  assert.ok(saved.includes(POSTING), "the archive holds the text that was read");

  // A damaged file is refused by the server; focus goes back to the button.
  await choose.focus();
  const broken = await openPicker("damaged file");
  await broken.setFiles({ name: "damaged.docx", mimeType: "application/octet-stream", buffer: docxFixture(POSTING, { crc: 1 }) });
  await status.filter({ hasText: /damaged and could not be read/ }).waitFor();
  assert.equal(await isFocused(choose), true);
  assert.equal(await text.inputValue(), "", "nothing was put in the box");
  assert.notEqual(await text.getAttribute("aria-invalid"), "true", "the text box is not what is wrong");
  const described = (await choose.getAttribute("aria-describedby")).split(" ");
  assert.ok(described.includes(await status.getAttribute("id")), "the refusal is part of the focused button's description");

  // A PDF is read by the server's PDF reader process, in the built app.
  await choose.focus();
  const pdfChooser = await openPicker("PDF");
  const pdfLines = ["Fixture PDF Engineer", ...Array.from({ length: 5 }, (_, i) => `Requirement ${i + 1}: run the fictional PDF intake queue.`)];
  await pdfChooser.setFiles({ name: "fixture-posting.pdf", mimeType: "application/pdf", buffer: pdfFixture(pdfLines) });
  await status.filter({ hasText: /^Read [\d,]+ characters from fixture-posting\.pdf\. Check the text/ }).waitFor();
  for (const line of pdfLines) assert.ok((await text.inputValue()).includes(line), line);

  // A .doc is refused in the browser, before any request.
  const sent = extracts.length;
  await panel.locator('input[type="file"]').setInputFiles({ name: "old.doc", mimeType: "application/msword", buffer: Buffer.from("legacy") });
  await status.filter({ hasText: /Old Word \.doc files/ }).waitFor();
  assert.equal(extracts.length, sent);
  assert.equal(await isFocused(choose), true);

  // Too little text is put in the box anyway, and flagged at once.
  await panel.locator('input[type="file"]').setInputFiles({ name: "title-only.txt", mimeType: "text/plain", buffer: Buffer.from("Fixture Engineer") });
  await status.filter({ hasText: /Read only 16 characters from title-only\.txt, too few/ }).waitFor();
  assert.equal(await text.inputValue(), "Fixture Engineer");
  assert.equal(await text.getAttribute("aria-invalid"), "true");

  assert.deepEqual(errors, []);
});
