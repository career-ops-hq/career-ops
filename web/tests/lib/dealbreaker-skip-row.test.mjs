// A dealbreaker stop in the web app writes the same SKIP tracker row the
// headless CLI/batch run writes (score N/A, the broken rule and the JD sentence
// in the notes), and evaluating the posting anyway updates that row instead of
// adding a second one (#10740).
//
// Run:  node --experimental-strip-types --test tests/lib/dealbreaker-skip-row.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { classifyEvaluationGate } from "../../src/lib/evaluation-gate.mjs";
import { evaluateRunOutcome, evaluationOutcomeEvent, persistDealbreakerSkip, persistEvaluation, dealbreakerSkipTsv } from "../../src/lib/report-persist.mjs";
import { parseReportEnvelope } from "../../src/lib/report-envelope.mjs";
import { buildPrompt } from "../../src/lib/run-prompts.mjs";

// persistDealbreakerSkip and persistEvaluation read the tracker themselves; a
// setting in the shell must not send them to another one.
for (const key of Object.keys(process.env)) if (key.startsWith("CAREER_OPS_")) delete process.env[key];

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const URL_ONE = "https://jobs.example.test/10740";
const HEADER = "| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|---|---|---|---|---|---|---|---|---|\n";
const stopText = (fields) => `Stopped before Block A.\n\n<<evaluation-gate>>\n${JSON.stringify(fields)}\n<</evaluation-gate>>\nVERDICT: N/A/5 — The rule is broken.`;
const dealbreaker = {
  status: "needs_confirmation",
  reason: "dealbreaker",
  message: "This breaks your rule: no fully on-site roles.",
  company: "Fabrikam",
  role: "Product Designer",
  rule: "No fully on-site roles",
  jd_line: "This role is on site five days a week.",
};

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "co-web-dealbreaker-"));
  mkdirSync(join(dir, "data"));
  mkdirSync(join(dir, "reports"));
  mkdirSync(join(dir, "batch", "tracker-additions"), { recursive: true });
  writeFileSync(join(dir, "data", "applications.md"), `# Applications Tracker\n\n${HEADER}`);
  writeFileSync(join(dir, "data", "pipeline.md"), `# Pipeline\n\n## Pending\n\n- [ ] ${URL_ONE} | Fabrikam | Product Designer\n`);
  return dir;
}

// merge-tracker.mjs and reserve-report-num.mjs resolve the data root from
// CAREER_OPS_ROOT (as the web server does), so point it at the temp workspace.
async function withRoot(dir, fn) {
  const saved = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = dir;
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = saved;
  }
}

const trackerRows = (dir) => readFileSync(join(dir, "data", "applications.md"), "utf8")
  .split("\n").filter((line) => line.startsWith("| ") && !line.startsWith("| #"));

test("a structured dealbreaker stop carries the rule, JD sentence, company and role", () => {
  const gate = classifyEvaluationGate(stopText(dealbreaker));
  assert.deepEqual(gate, {
    reason: "dealbreaker",
    message: "This breaks your rule: no fully on-site roles.",
    confirmationRequired: true,
    company: "Fabrikam",
    role: "Product Designer",
    rule: "No fully on-site roles",
    jdLine: "This role is on site five days a week.",
  });
  // An older three-key stop still classifies, without inventing details.
  const legacy = classifyEvaluationGate(stopText({ status: "needs_confirmation", reason: "dealbreaker", message: "Stopped." }));
  assert.deepEqual(legacy, { reason: "dealbreaker", message: "Stopped.", confirmationRequired: true });
  // Extra keys stay forbidden, and only a dealbreaker stop may carry the four fields.
  assert.equal(classifyEvaluationGate(stopText({ ...dealbreaker, score: 4 })), null);
  assert.equal(classifyEvaluationGate(stopText({ ...dealbreaker, reason: "agency_confirmation" })), null);
  assert.equal(classifyEvaluationGate(stopText({ ...dealbreaker, rule: "  " })), null);
});

test("the gated outcome keeps the stop details while the stream event stays the public shape", () => {
  const text = stopText(dealbreaker);
  const missing = { ok: false, error: "The agent emitted no <<report-md>> envelope, so there is no report to save." };
  const outcome = evaluateRunOutcome({ envelope: parseReportEnvelope(text) ?? missing, noOutputMessage: null, sawError: false, cleanExit: true, text });
  assert.equal(outcome.gated, true);
  assert.equal(outcome.company, "Fabrikam");
  assert.equal(outcome.role, "Product Designer");
  assert.equal(outcome.rule, "No fully on-site roles");
  assert.equal(outcome.jdLine, "This role is on site five days a week.");
  assert.deepEqual(evaluationOutcomeEvent(outcome, { tokens: 12, costUsd: 0.01 }), {
    type: "gated", reason: "dealbreaker", message: dealbreaker.message, confirmationRequired: true, tokens: 12, costUsd: 0.01,
  });
});

test("the evaluate prompt lets an explicit answer evaluate the posting anyway, for dealbreakers only", () => {
  const base = { kind: "evaluate", input: URL_ONE, memory: "", today: "2027-01-01" };
  const ordinary = buildPrompt(base);
  const anyway = buildPrompt({ ...base, evaluateAnyway: true });
  const focused = buildPrompt({ ...base, evaluationInstructions: "Selected canonical evaluation sections.", evaluateAnyway: true });
  for (const prompt of [anyway, focused]) {
    assert.match(prompt, /explicitly answered this posting's dealbreaker stop: evaluate it anyway/);
    assert.match(prompt, /does not override the agency confirmation or any other gate/);
  }
  assert.doesNotMatch(ordinary, /explicitly answered this posting's dealbreaker stop/);
});

test("the SKIP row builder writes the headless shape, including a pasted JD reference", () => {
  const row = dealbreakerSkipTsv({
    num: "007", today: "2027-01-01", company: "Fabrikam", role: "Product Designer",
    rule: "No\ton-site\nroles", jdLine: "On site five days.", url: URL_ONE, jdReference: "",
  });
  const [labels, cells] = row.trim().split("\n").map((line) => line.split("\t"));
  assert.deepEqual(labels, ["num", "date", "company", "role", "status", "score", "pdf", "report", "notes", "url"]);
  assert.deepEqual(cells.slice(0, 8), ["007", "2027-01-01", "Fabrikam", "Product Designer", "SKIP", "N/A", "❌", "-"]);
  assert.equal(cells[8], 'Dealbreaker: "No on-site roles" vs "On site five days."');
  assert.equal(cells[9], URL_ONE);
  const pasted = dealbreakerSkipTsv({
    num: "008", today: "2027-01-01", company: "Fabrikam", role: "Product Designer",
    rule: "No on-site roles", jdLine: "On site five days.", url: "", jdReference: "local:jds/x.md",
  });
  assert.doesNotMatch(pasted, /\turl\n/);
  assert.match(pasted, /Dealbreaker: "No on-site roles" vs "On site five days\."; JD: local:jds\/x\.md/);
});

test("a dealbreaker stop writes the SKIP row, and evaluating it anyway updates that row only", async () => {
  const dir = workspace();
  try {
    await withRoot(dir, async () => {
      const stopped = await persistDealbreakerSkip({
        spawnFn: spawn, execPath: process.execPath, root: dir, coreRoot: ROOT,
        url: URL_ONE, today: "2027-01-01", company: "Fabrikam", role: "Product Designer",
        rule: "No fully on-site roles", jdLine: "This role is on site five days a week.",
      });
      assert.equal(stopped.ok, true, stopped.error);
      assert.deepEqual(stopped.warnings, []);
      let rows = trackerRows(dir);
      assert.equal(rows.length, 1, "one SKIP row is in the tracker");
      assert.match(rows[0], /\| Fabrikam \| Product Designer \| N\/A \| SKIP \|/);
      assert.ok(rows[0].includes('Dealbreaker: "No fully on-site roles" vs "This role is on site five days a week."'), rows[0]);
      const rowCells = rows[0].split("|").map((cell) => cell.trim());
      assert.equal(rowCells[rowCells.length - 2], URL_ONE);
      assert.deepEqual(readdirSync(join(dir, "batch", "tracker-additions")).filter((f) => f.endsWith(".tsv")), []);
      assert.ok(readFileSync(join(dir, "data", "pipeline.md"), "utf8").includes(`- [x] ${URL_ONE}`), "the inbox item is marked done");

      const markdown = `# Evaluation: Fabrikam — Product Designer\n\n## Machine Summary\n\`\`\`yaml\ncompany: Fabrikam\nrole: Product Designer\nscore: 4.2\nvia: null\n\`\`\`\n\n## A) Role Summary\nSynthetic evaluation.\n`;
      const saved = await persistEvaluation({
        spawnFn: spawn, execPath: process.execPath, root: dir, coreRoot: ROOT,
        markdown, url: URL_ONE, today: "2027-01-02",
      });
      assert.equal(saved.ok, true, saved.error);
      rows = trackerRows(dir);
      assert.equal(rows.length, 1, "evaluating anyway updates the SKIP row and adds no second row");
      assert.match(rows[0], /\| 4\.2\/5 \| SKIP \|/);
      assert.ok(rows[0].includes(`[${saved.num}](../reports/${saved.reportFile})`), rows[0]);
      assert.ok(rows[0].includes("Dealbreaker:"), "the original SKIP reason stays in the notes");
      assert.ok(existsSync(join(dir, "reports", saved.reportFile)), "the report was written");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stop without company/role/rule details writes nothing and says why", async () => {
  const dir = workspace();
  try {
    const result = await withRoot(dir, () => persistDealbreakerSkip({
      spawnFn: spawn, execPath: process.execPath, root: dir, coreRoot: ROOT,
      url: URL_ONE, today: "2027-01-01", company: "Fabrikam", role: "", rule: "No on-site", jdLine: "On site.",
    }));
    assert.equal(result.ok, false);
    assert.match(result.error, /did not name its role/);
    assert.equal(trackerRows(dir).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
