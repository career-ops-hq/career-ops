import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { register } from "node:module";
import { after, before, test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as yaml from "js-yaml";

import "../helpers/web-ts-alias-loader.mjs";

const routeSource = readFileSync(new URL("../../src/app/api/application-kit/route.ts", import.meta.url), "utf8");
const previousRoot = process.env.CAREER_OPS_ROOT;
const previousCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
const previousTracker = process.env.CAREER_OPS_TRACKER;
const previousBatchState = process.env.CAREER_OPS_BATCH_STATE;
const root = await mkdtemp(join(tmpdir(), "career-ops-application-kit-"));
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const kitId = "kit-1";
const kitPath = join(root, "data", "application-kits", `${kitId}.json`);
const initialKit = {
  id: kitId,
  company: "Example Co",
  role: "Engineer",
  createdAt: "2026-11-18T00:00:00.000Z",
  appliedAt: null,
  fitSummary: "",
  matchScore: null,
  gaps: [],
  answers: [],
  coverLetter: "",
  tailoredCvMarkdown: "# CV",
  cvFile: "data/application-kits/kit-1-cv.md",
};

process.env.CAREER_OPS_ROOT = root;
process.env.CAREER_OPS_CODE_ROOT = repoRoot;
delete process.env.CAREER_OPS_TRACKER;
// reserve-report-num.mjs and merge-tracker.mjs also read the checkout's
// batch/batch-state.tsv, whatever the data root, and treat a failed row's
// report number as taken. Point them at a scratch file so a failed batch run
// in the developer's checkout cannot change the numbers these tests expect.
process.env.CAREER_OPS_BATCH_STATE = join(root, "batch", "batch-state.tsv");
const clisUrl = pathToFileURL(join(repoRoot, "web/src/lib/clis.ts")).href;
const cliStub = `import { KNOWN } from ${JSON.stringify(clisUrl)};
export const resolveCli = (id) => {
  const spec = KNOWN.find((cli) => cli.id === id);
  return spec ? { spec, binPath: "/fixture/never-run" } : null;
};`;
const spawnStub = `import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
export function spawnHeadlessCli() {
  const plan = globalThis.__fakeKitRun;
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  setImmediate(() => {
    child.stdout.end(JSON.stringify(plan.kit));
    child.stderr.end(plan.stderr || "");
    child.emit("close", plan.code, plan.signal);
  });
  return child;
}`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    const stubs = ${JSON.stringify({ "@/lib/clis": cliStub, "@/lib/spawn-cli.mjs": spawnStub })};
    if (Object.hasOwn(stubs, specifier)) return { url: "data:text/javascript," + encodeURIComponent(stubs[specifier]), shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);
const {
  GET,
  POST,
  PATCH,
  syncKitToTracker,
  writeAtomicBatch,
  applicationDate,
  missingKitSource,
  hasKitMarker,
  loadProfileData,
  withKitLock,
} = await import("../../src/app/api/application-kit/route.ts");

async function patch(body) {
  return PATCH(new Request("http://localhost/api/application-kit", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
}

before(async () => {
  await mkdir(join(root, "data", "application-kits"), { recursive: true });
  await writeFile(kitPath, `${JSON.stringify(initialKit, null, 2)}\n`);
  const trackerPath = join(root, "data", "applications.md");
  await writeFile(trackerPath, "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n");
});

after(() => {
  if (previousRoot === undefined) delete process.env.CAREER_OPS_ROOT;
  else process.env.CAREER_OPS_ROOT = previousRoot;
  if (previousCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
  else process.env.CAREER_OPS_CODE_ROOT = previousCodeRoot;
  if (previousTracker === undefined) delete process.env.CAREER_OPS_TRACKER;
  else process.env.CAREER_OPS_TRACKER = previousTracker;
  if (previousBatchState === undefined) delete process.env.CAREER_OPS_BATCH_STATE;
  else process.env.CAREER_OPS_BATCH_STATE = previousBatchState;
});

for (const [label, code, signal, expectedStatus, expectedError] of [
  ["nonzero exit", 1, null, 500, /CLI exited with code 1/],
  ["signal termination", null, "SIGTERM", 500, /CLI terminated by signal SIGTERM/],
  ["signal with zero code", 0, "SIGTERM", 500, /CLI terminated by signal SIGTERM/],
  ["clean success", 0, null, 200, null],
]) {
  test(`POST persists valid CLI JSON only on clean success: ${label}`, async () => {
    const scratch = await mkdtemp(join(tmpdir(), "career-ops-kit-exit-"));
    process.env.CAREER_OPS_ROOT = scratch;
    const generated = { company: "Fixture Co", role: "Engineer", tailoredCvMarkdown: "# Synthetic CV", answers: [], gaps: [] };
    globalThis.__fakeKitRun = { code, signal, kit: generated };
    try {
      await mkdir(join(scratch, "config"), { recursive: true });
      await writeFile(join(scratch, "cv.md"), "# Synthetic source CV");
      await writeFile(join(scratch, "config/profile.yml"), "name: Synthetic Candidate\n");
      const response = await POST(new Request("http://fixture.invalid/api/application-kit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cliId: "claude", jobDescription: "Synthetic engineer role" }),
      }));
      assert.equal(response.status, expectedStatus);
      const body = await response.json();
      const dir = join(scratch, "data/application-kits");
      if (expectedError) {
        assert.match(body.error, expectedError);
        const files = await readdir(dir).catch((error) => {
          if (error.code === "ENOENT") return [];
          throw error;
        });
        assert.deepEqual(files, [], "failed CLI must create neither kit nor CV");
      } else {
        assert.equal(body.kit.company, generated.company);
        assert.equal(await readFile(join(scratch, body.kit.cvFile), "utf8"), generated.tailoredCvMarkdown);
        const saved = JSON.parse(await readFile(join(dir, `${body.kit.id}.json`), "utf8"));
        assert.equal(saved.tailoredCvMarkdown, generated.tailoredCvMarkdown);
        assert.deepEqual((await readdir(dir)).sort(), [`${body.kit.id}-cv.md`, `${body.kit.id}.json`].sort());
      }
    } finally {
      process.env.CAREER_OPS_ROOT = root;
      delete globalThis.__fakeKitRun;
      await rm(scratch, { recursive: true, force: true });
    }
  });
}

test("PATCH persists valid edits and leaves unsupported report conclusions absent", async () => {
  const response = await patch({
    id: kitId,
    coverLetter: "A truthful letter.",
    outreach: { postApplicationEmail: "Thanks for your time." },
    answers: [{ question: "Why?", answer: "Because", needsConfirmation: false }],
    cvFile: "data/application-kits/kit-1-cv.md",
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.kit.coverLetter, "A truthful letter.");
  assert.equal(data.kit.answers[0].answer, "Because");
  const report = await readFile(join(root, data.trackerInfo.reportLink), "utf8");
  assert.match(report, /score: null/);
  assert.doesNotMatch(report, /High Confidence|final_decision|Direct match based on candidate profile|PDF:/);
});

test("missing application-kit source files produce actionable errors", () => {
  assert.equal(missingKitSource(root, () => false), "Create cv.md first.");
  assert.equal(missingKitSource(root, (filePath) => filePath.endsWith("cv.md")), "Create the configured profile first.");
  assert.equal(missingKitSource(root, () => true), null);
});

test("a tracker the route creates has the core's header, URL column included", async () => {
  const { NEW_TRACKER_CONTENT } = await import(pathToFileURL(join(repoRoot, "tracker-parse.mjs")).href);
  const literal = routeSource.match(/const defaultHeader = ("(?:[^"\\]|\\.)*");/)?.[1];
  assert.ok(literal, "route.ts has no defaultHeader string");
  assert.equal(JSON.parse(literal), NEW_TRACKER_CONTENT);
});

test("application-kit route spills oversized prompts before spawning", () => {
  assert.match(routeSource, /spillOversizedPrompt/);
  assert.match(routeSource, /spill\.args/);
  assert.match(routeSource, /spill\?\.cleanup\?\.\(\)/);
});

test("PATCH rejects malformed values without modifying the kit or tracker", async () => {
  const kitBefore = await readFile(kitPath, "utf8");
  const trackerPath = join(root, "data", "applications.md");
  const trackerBefore = await readFile(trackerPath, "utf8");
  const rejected = [
    { id: kitId, coverLetter: { text: "wrong" } },
    { id: kitId, outreach: { unexpected: "wrong" } },
    { id: kitId, answers: [{ question: "Why?", answer: 42 }] },
    { id: kitId, cvFile: "../../outside.md" },
    { id: kitId, coverLetter: "x".repeat(40_001) },
    { id: kitId, extra: true },
    { coverLetter: "missing id" },
  ];
  for (const body of rejected) {
    const response = await patch(body);
    assert.equal(response.status, 400);
    assert.ok((await response.json()).error);
    assert.equal(await readFile(kitPath, "utf8"), kitBefore);
    assert.equal(await readFile(trackerPath, "utf8"), trackerBefore);
  }
});

test("tracker preserves unrelated rows and separates roles at the same company", async () => {
  const trackerPath = join(root, "data", "applications.md");
  const header = "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n";
  const unrelated = "| 8 | 2026-11-01 | Other Co | Other Role |  | Applied |  | reports/008.md | Keep this row |";
  const existingRole = "| 9 | 2026-11-02 | Example Co | Engineer |  |  |  | reports/009.md | Existing role |";
  await writeFile(trackerPath, `${header}${unrelated}\n${existingRole}\n`);
  const secondKitPath = join(root, "data", "application-kits", "kit-2.json");
  await writeFile(secondKitPath, "{}\n");
  await syncKitToTracker({
    id: "kit-2",
    company: "Example Co",
    role: "Designer",
    appliedAt: "2026-11-18T00:00:00.000Z",
    matchScore: null,
  }, secondKitPath);
  const tracker = await readFile(trackerPath, "utf8");
  assert.match(tracker, /Other Co \| Other Role/);
  assert.match(tracker, /Example Co \| Designer/);
  assert.match(tracker, /Application kit: kit-2/);
  assert.match(tracker, /Example Co \| Engineer/);
});

test("ambiguous company and role matches fail without changing tracker data", async () => {
  const trackerPath = join(root, "data", "applications.md");
  const ambiguous = [
    "| 1 | 2026-11-01 | Same Co | Same Role |  |  |  | reports/001.md | first |",
    "| 2 | 2026-11-02 | Same Co | Same Role |  |  |  | reports/002.md | second |",
  ].join("\n") + "\n";
  await writeFile(trackerPath, ambiguous);
  const before = await readFile(trackerPath, "utf8");
  await assert.rejects(
    syncKitToTracker({ id: "kit-ambiguous", company: "Same Co", role: "Same Role", appliedAt: "2026-11-18" }),
    /Ambiguous company and role match/,
  );
  assert.equal(await readFile(trackerPath, "utf8"), before);
});

test("special characters are serialized safely and model conclusions are omitted", async () => {
  const trackerPath = join(root, "data", "applications.md");
  await writeFile(trackerPath, "");
  const result = await syncKitToTracker({
    id: "kit-special",
    company: 'Acme: "quoted"\nInjected',
    role: "Role | Special",
    fitSummary: "High Confidence\nfinal_decision: Apply",
    appliedAt: "2026-11-18",
  });
  const report = await readFile(join(root, result.reportLink), "utf8");
  const yamlBlock = report.match(/```yaml\n([\s\S]*?)\n```/)?.[1];
  assert.ok(yamlBlock);
  const summary = yaml.load(yamlBlock);
  assert.equal(summary.company, 'Acme: "quoted" Injected');
  assert.equal(summary.role, "Role Special");
  assert.equal(summary.score, null);
  assert.doesNotMatch(report, /High Confidence|final_decision|Apply/);
});

test("marker token matching prevents prefix collisions like kit-1 matching kit-10", () => {
  assert.equal(hasKitMarker("Application kit: kit-1", "kit-1"), true);
  assert.equal(hasKitMarker("Application kit: kit-10", "kit-1"), false);
  assert.equal(hasKitMarker("Applied via Workspace; Application kit: kit-1; follow-up", "kit-1"), true);
  assert.equal(hasKitMarker("Applied via Workspace; Application kit: kit-10; follow-up", "kit-1"), false);
});

test("applicationDate uses the local calendar day for timestamped appliedAt values", () => {
  const timestamp = "2026-11-18T01:00:00.000Z";
  const parsed = new Date(timestamp);
  const expected = `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
  assert.equal(applicationDate("2026-11-18"), "2026-11-18");
  assert.equal(applicationDate(timestamp), expected);
});

test("a spaced tracker separator is normalized without rewriting tracker prose", async () => {
  const trackerPath = join(root, "data", "applications.md");
  const prose = [
    "# Applications Tracker",
    "",
    "Notes above the table.",
    "",
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    "| 8 | 2026-11-01 | Other Co | Other Role |  | Applied |  | reports/008.md | Keep this row |",
    "",
  ].join("\n");
  await writeFile(trackerPath, prose);
  await syncKitToTracker({
    id: "kit-spaced",
    company: "Spaced Co",
    role: "Engineer",
    appliedAt: "2026-11-18T00:00:00.000Z",
  });
  const tracker = await readFile(trackerPath, "utf8");
  assert.match(tracker, /Notes above the table\./);
  assert.match(tracker, /Other Co \| Other Role/);
  assert.match(tracker, /Spaced Co \| Engineer/);
  assert.equal(tracker.match(/# Applications Tracker/g)?.length, 1);
  assert.equal(tracker.match(/\| # \| Date/g)?.length, 1);
});

test("atomic batch restores earlier files after report or tracker write failures", async () => {
  const dir = await mkdtemp(join(tmpdir(), "career-ops-atomic-"));
  const report = join(dir, "report.md");
  const tracker = join(dir, "applications.md");
  const kit = join(dir, "kit.json");
  const original = new Map([[report, "old report"], [tracker, "old tracker"], [kit, "old kit"]]);
  for (const [file, content] of original) writeFileSync(file, content);

  const failingWriter = (file, content) => {
    writeFileSync(file, content);
    if (file === report || file === tracker) throw new Error(`write failed: ${file}`);
    return null;
  };
  for (const failedPath of [report, tracker]) {
    assert.throws(() => writeAtomicBatch([
      { path: report, content: "new report" },
      { path: tracker, content: "new tracker" },
      { path: kit, content: "new kit" },
    ], (file, content) => {
      writeFileSync(file, content);
      if (file === failedPath) throw new Error("injected failure");
      return null;
    }), /injected failure/);
    for (const [file, content] of original) assert.equal(readFileSync(file, "utf8"), content);
  }
  assert.throws(() => writeAtomicBatch([{ path: report, content: "new report" }], failingWriter), /write failed/);
  assert.equal(readFileSync(report, "utf8"), "old report");
});

test("GET returns 500 when a saved kit is unreadable or malformed JSON (not ENOENT)", async () => {
  const corruptKitPath = join(root, "data", "application-kits", "corrupt.json");
  await writeFile(corruptKitPath, "{ corrupt json");
  try {
    const res = await GET();
    assert.equal(res.status, 500);
    const data = await res.json();
    assert.match(data.error, /Failed to read or parse saved kit corrupt\.json/);
  } finally {
    const { unlink } = await import("node:fs/promises");
    await unlink(corruptKitPath);
  }
});

test("profile loading surfaces YAML parse errors and distinguishes ENOENT", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "career-ops-profile-test-"));
  const previous = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = testRoot;
  try {
    // Missing profile -> returns empty fallback {}
    const emptyResult = loadProfileData();
    assert.deepEqual(emptyResult, {});

    // Malformed YAML -> throws actionable error
    const profilePath = join(testRoot, "config", "profile.yml");
    await mkdir(join(testRoot, "config"), { recursive: true });
    await writeFile(profilePath, "");
    assert.deepEqual(loadProfileData(), {});
    await writeFile(profilePath, "# comment only\n");
    assert.deepEqual(loadProfileData(), {});
    await writeFile(profilePath, ": invalid: yaml: {");
    assert.throws(() => loadProfileData(), /Failed to load profile/);
  } finally {
    if (previous === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previous;
  }
});

test("syncKitToTracker delegates status transition to canonical set-status workflow", async () => {
  await syncKitToTracker({
    id: kitId,
    company: "Example Co",
    role: "Engineer",
    appliedAt: "2026-11-18T00:00:00.000Z",
  });
  const statusLogPath = join(root, "data", "status-log.tsv");
  const logContent = await readFile(statusLogPath, "utf8");
  assert.match(logContent, /Applied\tweb/);
});

test("withKitLock serializes concurrent updates", async () => {
  const file = join(root, "data", "application-kits", "lock-test.json");
  const executionOrder = [];
  const p1 = withKitLock(file, async () => {
    executionOrder.push("start-1");
    await new Promise((r) => setTimeout(r, 50));
    executionOrder.push("end-1");
  });
  const p2 = withKitLock(file, async () => {
    executionOrder.push("start-2");
    executionOrder.push("end-2");
  });
  await Promise.all([p1, p2]);
  assert.deepEqual(executionOrder, ["start-1", "end-1", "start-2", "end-2"]);
});

test("syncKitToTracker resolves header-based columns through CAREER_OPS_TRACKER", async () => {
  const altRoot = await mkdtemp(join(tmpdir(), "career-ops-kit-tracker-"));
  const previousRoot = process.env.CAREER_OPS_ROOT;
  const previousTracker = process.env.CAREER_OPS_TRACKER;
  const trackerPath = join(altRoot, "custom-tracker.md");
  const header = "# Applications Tracker\n\n| # | Role | Company | Report | Notes | Status | Date | Score | PDF |\n|---|------|---------|--------|-------|--------|------|-------|-----|\n";
  await writeFile(trackerPath, `${header}| 1 | Engineer | Example Co | reports/001.md | existing role | Evaluated | 2026-11-01 | 3/5 | ❌ |\n`);
  process.env.CAREER_OPS_ROOT = altRoot;
  process.env.CAREER_OPS_TRACKER = trackerPath;
  try {
    const result = await syncKitToTracker({
      id: "kit-header",
      company: "Example Co",
      role: "Engineer",
      appliedAt: "2026-11-18T00:00:00.000Z",
    });
    assert.equal(result.rowNum, 1);
    const tracker = await readFile(trackerPath, "utf8");
    assert.match(tracker, /\| 1 \| Engineer \| Example Co \|/);
    assert.match(tracker, /Application kit: kit-header/);
    const statusLog = await readFile(join(altRoot, "status-log.tsv"), "utf8");
    assert.match(statusLog, /^1\t.*\tApplied\tweb/m);
  } finally {
    if (previousRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previousRoot;
    if (previousTracker === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = previousTracker;
  }
});

test("syncKitToTracker creates the header at the CAREER_OPS_TRACKER path", async () => {
  const altRoot = await mkdtemp(join(tmpdir(), "career-ops-kit-tracker-header-"));
  const previousRoot = process.env.CAREER_OPS_ROOT;
  const previousTracker = process.env.CAREER_OPS_TRACKER;
  const trackerPath = join(altRoot, "custom-tracker.md");
  await writeFile(trackerPath, "");
  process.env.CAREER_OPS_ROOT = altRoot;
  process.env.CAREER_OPS_TRACKER = trackerPath;
  try {
    await syncKitToTracker({
      id: "kit-header-create",
      company: "Header Co",
      role: "Engineer",
      appliedAt: "2026-11-18T00:00:00.000Z",
    });
    const tracker = await readFile(trackerPath, "utf8");
    assert.match(tracker, /^# Applications Tracker\n\n\| # \|/);
    assert.match(tracker, /Header Co \| Engineer/);
    await assert.rejects(readFile(join(altRoot, "data", "applications.md")), { code: "ENOENT" });
  } finally {
    if (previousRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previousRoot;
    if (previousTracker === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = previousTracker;
  }
});

test("syncKitToTracker uses the row chosen by merge-tracker when it renumbers the addition", async () => {
  const altRoot = await mkdtemp(join(tmpdir(), "career-ops-kit-renumber-"));
  const previousRoot = process.env.CAREER_OPS_ROOT;
  const previousTracker = process.env.CAREER_OPS_TRACKER;
  const trackerPath = join(altRoot, "data", "applications.md");
  const additionsDir = join(altRoot, "batch", "tracker-additions");
  const header = "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n";
  await mkdir(join(altRoot, "data"), { recursive: true });
  await mkdir(additionsDir, { recursive: true });
  await writeFile(trackerPath, `${header}| 1 | 2026-11-01 | Existing Co | Existing Role | 3/5 | Evaluated | ❌ | reports/001.md | Existing |\n`);
  await writeFile(join(additionsDir, "002-aaa.tsv"), [
    "num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes",
    "2\t2026-11-01\tOther Co\tOther Role\tEvaluated\t3/5\t❌\t[900](reports/900-aaa.md)\tpreexisting",
    "",
  ].join("\n"));
  delete process.env.CAREER_OPS_TRACKER;
  process.env.CAREER_OPS_ROOT = altRoot;
  try {
    const result = await syncKitToTracker({
      id: "kit-renumber",
      company: "Renumber Co",
      role: "Engineer",
      appliedAt: "2026-11-18",
    });
    assert.equal(result.rowNum, 3);
    const tracker = await readFile(trackerPath, "utf8");
    assert.match(tracker, /\| 3 \| 2026-11-18 \| Renumber Co \| Engineer \|/);
    assert.match(tracker, /Application kit: kit-renumber/);
    const statusLog = await readFile(join(altRoot, "data", "status-log.tsv"), "utf8");
    assert.match(statusLog, /^3\t.*\tApplied\tweb/m);
  } finally {
    if (previousRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previousRoot;
    if (previousTracker === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = previousTracker;
  }
});


for (const [company, expectedSlug] of [
  ["Société Générale", "societe-generale"],
  ["Ørsted", "orsted"],
  ["Socie\u0301te\u0301 Ge\u0301ne\u0301rale", "societe-generale"],
  ["Example Inc. Ltd. GmbH", "example-inc-ltd-gmbh"],
  ["東京", "application"],
]) {
  test(`syncKitToTracker names report and TSV consistently for ${company}`, async () => {
    const altRoot = await mkdtemp(join(tmpdir(), "career-ops-kit-slug-"));
    const savedRoot = process.env.CAREER_OPS_ROOT;
    const savedTracker = process.env.CAREER_OPS_TRACKER;
    const savedBatchState = process.env.CAREER_OPS_BATCH_STATE;
    process.env.CAREER_OPS_ROOT = altRoot;
    process.env.CAREER_OPS_BATCH_STATE = join(altRoot, "batch", "batch-state.tsv");
    delete process.env.CAREER_OPS_TRACKER;
    try {
      const kit = { id: "kit-slug", company, role: "Platform Engineer", appliedAt: "2026-12-14" };
      const result = await syncKitToTracker(kit);
      const reportLink = `reports/001-${expectedSlug}-2026-12-14.md`;
      assert.equal(result.rowNum, 1);
      assert.equal(result.reportLink, reportLink);
      assert.equal(kit.reportLink, reportLink);
      const report = await readFile(join(altRoot, reportLink), "utf8");
      assert.ok(report.includes(company));
      const tsv = await readFile(join(altRoot, "batch", "tracker-additions", "merged", `001-${expectedSlug}.tsv`), "utf8");
      assert.ok(tsv.includes(`[001](${reportLink})`));
      const tracker = await readFile(join(altRoot, "data", "applications.md"), "utf8");
      assert.ok(tracker.includes(reportLink));
      assert.ok(tracker.includes(company));
      assert.match(tracker, /\| Applied \|/);
    } finally {
      if (savedRoot === undefined) delete process.env.CAREER_OPS_ROOT;
      else process.env.CAREER_OPS_ROOT = savedRoot;
      if (savedTracker === undefined) delete process.env.CAREER_OPS_TRACKER;
      else process.env.CAREER_OPS_TRACKER = savedTracker;
      if (savedBatchState === undefined) delete process.env.CAREER_OPS_BATCH_STATE;
      else process.env.CAREER_OPS_BATCH_STATE = savedBatchState;
    }
  });
}

test("a kit is not stored as applied when its follow-up could not be written, and saving again finishes it (#10526)", async () => {
  const altRoot = await mkdtemp(join(tmpdir(), "career-ops-kit-followup-"));
  const previousRoot = process.env.CAREER_OPS_ROOT;
  const previousFollowups = process.env.CAREER_OPS_FOLLOWUPS;
  const followupsDir = join(altRoot, "followups");
  const followupsPath = join(followupsDir, "follow-ups.md");
  const kitFile = join(altRoot, "data", "application-kits", "kit-fu.json");
  const kit = { id: "kit-fu", company: "Followup Co", role: "Engineer", appliedAt: "2026-11-18T00:00:00.000Z" };
  process.env.CAREER_OPS_ROOT = altRoot;
  process.env.CAREER_OPS_FOLLOWUPS = followupsPath;
  try {
    await mkdir(join(altRoot, "data", "application-kits"), { recursive: true });
    await writeFile(join(altRoot, "data", "applications.md"), "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|------|---------|------|-------|--------|-----|--------|-------|-----|\n| 1 | 2026-11-01 | Followup Co | Engineer | 4.0/5 | Evaluated | ❌ | [1](reports/001-followup-co-2026-11-01.md) | | |\n");
    await writeFile(kitFile, `${JSON.stringify({ ...kit, appliedAt: null })}\n`);
    // A file where the follow-ups folder belongs: the follow-up write cannot succeed.
    await writeFile(followupsDir, "");
    await assert.rejects(syncKitToTracker({ ...kit }, kitFile), /Save again to finish/);
    const stored = JSON.parse(await readFile(kitFile, "utf8"));
    assert.equal(stored.appliedAt, null);
    assert.match(await readFile(join(altRoot, "data", "applications.md"), "utf8"), /Applied/);

    await rm(followupsDir);
    await mkdir(followupsDir);
    const result = await syncKitToTracker({ ...kit }, kitFile);
    assert.ok(result.rowNum);
    assert.equal(JSON.parse(await readFile(kitFile, "utf8")).trackerNum, result.rowNum);
    assert.match(await readFile(followupsPath, "utf8"), /next #1 /);
  } finally {
    if (previousRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previousRoot;
    if (previousFollowups === undefined) delete process.env.CAREER_OPS_FOLLOWUPS;
    else process.env.CAREER_OPS_FOLLOWUPS = previousFollowups;
  }
});

test("retrying a partial save preserves the original committed application date (#10549)", async () => {
  const altRoot = await mkdtemp(join(tmpdir(), "career-ops-kit-preserve-date-"));
  const previousRoot = process.env.CAREER_OPS_ROOT;
  const previousFollowups = process.env.CAREER_OPS_FOLLOWUPS;
  const followupsDir = join(altRoot, "followups");
  const followupsPath = join(followupsDir, "follow-ups.md");
  const kitFile = join(altRoot, "data", "application-kits", "kit-pd.json");
  const kit = { id: "kit-pd", company: "Preserve Co", role: "Developer" };
  process.env.CAREER_OPS_ROOT = altRoot;
  process.env.CAREER_OPS_FOLLOWUPS = followupsPath;
  try {
    await mkdir(join(altRoot, "data", "application-kits"), { recursive: true });
    await writeFile(
      join(altRoot, "data", "applications.md"),
      "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|------|---------|------|-------|--------|-----|--------|-------|-----|\n| 1 | 2026-11-01 | Preserve Co | Developer | 4.0/5 | Evaluated | ❌ | [1](reports/001-preserve-co-2026-11-01.md) | Application kit: kit-pd | |\n",
    );
    await writeFile(kitFile, `${JSON.stringify({ ...kit, appliedAt: null })}\n`);
    await writeFile(followupsDir, "");
    await assert.rejects(syncKitToTracker({ ...kit, appliedAt: null }, kitFile), /Save again to finish/);
    const storedPartial = JSON.parse(await readFile(kitFile, "utf8"));
    assert.equal(storedPartial.appliedAt, null);

    await rm(followupsDir);
    await mkdir(followupsDir);
    const result = await syncKitToTracker({ ...kit, appliedAt: null }, kitFile);
    assert.equal(result.rowNum, 1);
    const storedFinal = JSON.parse(await readFile(kitFile, "utf8"));
    assert.equal(storedFinal.appliedAt, "2026-11-01");
    const updatedApps = await readFile(join(altRoot, "data", "applications.md"), "utf8");
    assert.match(updatedApps, /\| 1 \| 2026-11-01 \| Preserve Co \|/);
  } finally {
    if (previousRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previousRoot;
    if (previousFollowups === undefined) delete process.env.CAREER_OPS_FOLLOWUPS;
    else process.env.CAREER_OPS_FOLLOWUPS = previousFollowups;
  }
});
