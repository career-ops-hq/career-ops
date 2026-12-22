// POST /api/tracker/delete takes the job the page DISPLAYS as expectJob. A
// tracker number is free again once its row is deleted, so a page left open can
// point at another application. Driven for real: the handler runs under the @/
// loader against this checkout's tracker.mjs and merge-tracker.mjs.

import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const codeRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const dataRoot = mkdtempSync(join(tmpdir(), "co-delete-displayed-"));
const tracker = join(dataRoot, "data", "applications.md");
const additions = join(dataRoot, "batch", "tracker-additions");
const ENV_KEYS = ["CAREER_OPS_CODE_ROOT", "CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR", "CAREER_OPS_TRACKER"];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

before(() => {
  process.env.CAREER_OPS_CODE_ROOT = codeRoot;
  process.env.CAREER_OPS_ROOT = dataRoot;
  process.env.CAREER_OPS_DATA_DIR = "";
  process.env.CAREER_OPS_TRACKER = tracker;
});

after(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  rmSync(dataRoot, { recursive: true, force: true });
});

const HEAD = "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n";
beforeEach(() => {
  rmSync(dataRoot, { recursive: true, force: true });
  mkdirSync(join(dataRoot, "data"), { recursive: true });
  mkdirSync(additions, { recursive: true });
  writeFileSync(tracker, `# Applications Tracker\n\n${HEAD}`
    + "| 1 | 2026-02-01 | Fixture Alpha | Engineer | N/A | Applied | ❌ | - | |\n"
    + "| 2 | 2026-02-02 | Fixture Beta | Designer | N/A | Evaluated | ❌ | - | |\n");
});

const companies = () => readFileSync(tracker, "utf8").split("\n").filter((l) => /^\| \d/.test(l)).map((l) => l.split("|")[3].trim());

async function shown(n) {
  const { findApplication } = await import("@/lib/career-ops.ts");
  const { displayedJob } = await import("../../src/lib/displayed-job.mjs");
  return displayedJob(findApplication(n));
}

async function post(body) {
  const { POST } = await import("@/app/api/tracker/delete/route.ts");
  const res = await POST(new Request("http://127.0.0.1/api/tracker/delete", { method: "POST", body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
}

/** Delete #2 elsewhere, then merge a new job: with nothing else holding the number, it becomes #2. */
function reuseNumberTwo() {
  const run = (...args) => execFileSync(process.execPath, args, { cwd: codeRoot, env: process.env, stdio: "pipe" });
  run(join(codeRoot, "tracker.mjs"), "delete", "--num", "2");
  writeFileSync(join(additions, "2-gamma.tsv"),
    "num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n2\t2026-03-01\tFixture Gamma\tAnalyst\tEvaluated\tN/A\t❌\t-\tnew\n");
  run(join(codeRoot, "merge-tracker.mjs"));
}

test("a page whose number moved to another job can't preview or delete that job", async () => {
  const expectJob = await shown("2");
  reuseNumberTwo();
  assert.deepEqual(companies(), ["Fixture Alpha", "Fixture Gamma"], "the new job took #2");

  for (const dryRun of [true, false]) {
    const { status, body } = await post({ n: "2", dryRun, expectJob });
    assert.equal(status, 409, JSON.stringify(body));
    assert.equal(body.code, "row-changed");
    assert.match(body.error, /Reload/);
  }
  assert.deepEqual(companies(), ["Fixture Alpha", "Fixture Gamma"]);

  // Reloaded, the page shows Gamma, and now deletes what it shows.
  assert.equal((await post({ n: "2", expectJob: await shown("2") })).status, 200);
  assert.deepEqual(companies(), ["Fixture Alpha"]);
});

test("a second row for the same role on the same day is told apart by its report", async () => {
  const swap = (from, to) => writeFileSync(tracker, readFileSync(tracker, "utf8").replace(from, to));
  swap("| 2 | 2026-02-02 | Fixture Beta | Designer | N/A | Evaluated | ❌ | - |", "| 2 | 2026-02-02 | Fixture Beta | Designer | 3.0/5 | Evaluated | ❌ | [2](reports/002-beta.md) |");
  const expectJob = await shown("2");
  // Deleted and evaluated again: same number, company, role and date, new report.
  swap("[2](reports/002-beta.md)", "[3](reports/003-beta.md)");
  assert.equal((await post({ n: "2", expectJob })).status, 409);
  assert.deepEqual(companies(), ["Fixture Alpha", "Fixture Beta"]);
});

test("the displayed job is deleted, also after its status, score or notes changed", async () => {
  const expectJob = await shown("2");
  writeFileSync(tracker, readFileSync(tracker, "utf8").replace("N/A | Evaluated | ❌ | - | |\n", "4.1/5 | Interview | ✅ | - | call Friday |\n"));
  const { status, body } = await post({ n: "2", expectJob });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(companies(), ["Fixture Alpha"]);
});

test("a row that is already gone is still the 404 it was", async () => {
  const expectJob = await shown("2");
  assert.equal((await post({ n: "2", expectJob })).status, 200);
  assert.equal((await post({ n: "2", expectJob })).status, 404);
});

test("a row too short for the page to read is not deleted in place of the displayed job", async () => {
  const expectJob = await shown("2");
  // A hand edit left #2 with too few cells: the web app doesn't list it, but
  // tracker.mjs, which looks at the number cell alone, would delete it.
  const beta = "| 2 | 2026-02-02 | Fixture Beta | Designer | N/A | Evaluated | ❌ | - | |";
  writeFileSync(tracker, readFileSync(tracker, "utf8").replace(beta, "| 2 | 2026-03-01 | Fixture Gamma | Analyst |"));
  for (const dryRun of [true, false]) {
    const { status, body } = await post({ n: "2", dryRun, expectJob });
    assert.equal(status, 404, JSON.stringify(body));
    assert.match(body.error, /Reload/);
  }
  assert.deepEqual(companies(), ["Fixture Alpha", "Fixture Gamma"]);
});

test("the row checked is the row tracker.mjs deletes: 05 is not 5", async () => {
  const expectJob = await shown("2");
  // Beta's number was padded by hand, and another job has the plain one.
  writeFileSync(tracker, readFileSync(tracker, "utf8").replace("| 2 | 2026-02-02 |", "| 02 | 2026-02-02 |")
    + "| 2 | 2026-03-01 | Fixture Gamma | Analyst | N/A | Evaluated | ❌ | - | |\n");
  assert.equal((await post({ n: "2", expectJob })).status, 409);
  assert.deepEqual(companies(), ["Fixture Alpha", "Fixture Beta", "Fixture Gamma"]);
  assert.equal((await post({ n: "02", expectJob })).status, 200);
  assert.deepEqual(companies(), ["Fixture Alpha", "Fixture Gamma"]);
});

test("an unusable expectJob is a 400, never a silently dropped guard", async () => {
  for (const expectJob of [null, "Fixture Beta", 2, [], {}, { company: "Fixture Beta" }]) {
    const { status, body } = await post({ n: "2", expectJob });
    assert.equal(status, 400, JSON.stringify({ expectJob, body }));
  }
  assert.deepEqual(companies(), ["Fixture Alpha", "Fixture Beta"]);
});

test("a caller that sends no expectJob deletes by number, as before", async () => {
  assert.equal((await post({ n: "2" })).status, 200);
  assert.deepEqual(companies(), ["Fixture Alpha"]);
});

test("the confirm step names the job, not only its number", () => {
  const src = readFileSync(new URL("../../src/components/delete-from-tracker.tsx", import.meta.url), "utf8");
  assert.match(src, /\{job\.company\}[^\n]*\{job\.role\}/);
});

test("every delete button is given the job its page shows, and sends it both times", () => {
  const src = (f) => readFileSync(new URL(`../../src/components/${f}`, import.meta.url), "utf8");
  const buttons = src("report-view.tsx").match(/<DeleteFromTracker\b[^>]*>/g);
  assert.ok(buttons.length > 0);
  // app.n, not the number in the address: /pipeline/7 also opens a row numbered 007.
  for (const b of buttons) assert.match(b, /n=\{app\.n\} job=\{displayedJob\(app\)\}/, b);
  const bodies = src("delete-from-tracker.tsx").match(/JSON\.stringify\([^)]*\)/g);
  assert.equal(bodies.length, 2);
  for (const b of bodies) assert.match(b, /expectJob: job/, b);
});
