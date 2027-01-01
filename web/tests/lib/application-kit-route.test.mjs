import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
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
  // merge-tracker joins a later re-evaluation on with ". ".
  assert.equal(hasKitMarker("Applied via Workspace; Application kit: kit-1. Re-eval 2026-12-20 (3.5→4.5)", "kit-1"), true);
  assert.equal(hasKitMarker("Applied via Workspace; Application kit: kit-10. Re-eval 2026-12-20 (3.5→4.5)", "kit-1"), false);
  // Without a Report column it adds the link after a space.
  assert.equal(hasKitMarker("Applied via Workspace; Application kit: kit-1 Report: [001](reports/001-acme.md).", "kit-1"), true);
  assert.equal(hasKitMarker("Applied via Workspace; Application kit: kit-1-b Report: [001](reports/001-acme.md).", "kit-1"), false);
  assert.equal(hasKitMarker("Application kit: kit-1  Re-eval 2026-12-20 (3.5→4.5)", "kit-1"), true);
  // A note that mentions the kit is not its marker.
  assert.equal(hasKitMarker("Duplicate of #7. Application kit: kit-1", "kit-1"), false);
  assert.equal(hasKitMarker("Not this one; Application kit: kit-1 is for the other job", "kit-1"), false);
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

test("GET lists the saved kits next to a macOS ._ companion file", async () => {
  // On a disk that cannot hold extended attributes, such as an exFAT stick,
  // macOS keeps them in a binary ._<name> file beside each file.
  const companion = join(root, "data", "application-kits", `._${kitId}.json`);
  const { kits } = await (await GET()).json();
  assert.ok(kits.some((kit) => kit.id === kitId));
  await writeFile(companion, Buffer.from("00051607000200004d6163204f532058", "hex"));
  try {
    const res = await GET();
    const data = await res.json();
    assert.equal(res.status, 200, data.error);
    assert.deepEqual(data.kits, kits);
  } finally {
    await rm(companion);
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

// merge-tracker refuses a tracker with no table in it, after the report
// and the tracker addition are on disk. A busy tracker, a full disk or a stopped
// app cut a save short at the same place.
async function withInterruptedSave(kit, run) {
  const keys = ["CAREER_OPS_ROOT", "CAREER_OPS_TRACKER", "CAREER_OPS_BATCH_STATE"];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const altRoot = await mkdtemp(join(tmpdir(), "career-ops-kit-interrupted-"));
  const trackerPath = join(altRoot, "data", "applications.md");
  const additionsDir = join(altRoot, "batch", "tracker-additions");
  await mkdir(join(altRoot, "data"), { recursive: true });
  await writeFile(trackerPath, "My applications\n");
  process.env.CAREER_OPS_ROOT = altRoot;
  process.env.CAREER_OPS_BATCH_STATE = join(altRoot, "batch", "batch-state.tsv");
  delete process.env.CAREER_OPS_TRACKER;
  const files = async (dir) => (await readdir(dir)).filter((name) => /\.(md|tsv)$/.test(name)).sort();
  try {
    await assert.rejects(syncKitToTracker({ ...kit }), /merge-tracker failed/);
    await writeFile(trackerPath, "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n");
    await run({
      altRoot,
      additionsDir,
      trackerPath,
      reports: () => files(join(altRoot, "reports")),
      waiting: () => files(additionsDir),
      rows: async () => (await readFile(trackerPath, "utf8")).split("\n").filter((line) => /^\| \d/.test(line)),
    });
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await rm(altRoot, { recursive: true, force: true });
  }
}

test("saving again after an interrupted save finishes that save", async () => {
  const kit = { id: "kit-again", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ reports, waiting, rows }) => {
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md"]);
    assert.deepEqual(await waiting(), ["001-retry-co.tsv"]);

    // A day later, so a second save would name its report differently.
    const again = { ...kit, appliedAt: "2026-12-15" };
    const result = await syncKitToTracker(again);
    assert.deepEqual(result, { rowNum: 1, reportLink: "reports/001-retry-co-2026-12-14.md" });
    assert.equal(again.reportLink, result.reportLink);
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md"]);
    assert.deepEqual(await waiting(), []);
    const [row, ...others] = await rows();
    assert.equal(others.length, 0);
    assert.match(row, /\| Applied \|/);
    assert.match(row, /001-retry-co-2026-12-14\.md/);
    assert.doesNotMatch(row, /Re-eval/);
  });
});

test("finishing an interrupted save writes a report that has gone missing", async () => {
  const kit = { id: "kit-no-report", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ altRoot, reports, rows }) => {
    await rm(join(altRoot, "reports", "001-retry-co-2026-12-14.md"));
    await syncKitToTracker({ ...kit, appliedAt: "2026-12-15" });
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md"]);
    const report = await readFile(join(altRoot, "reports", "001-retry-co-2026-12-14.md"), "utf8");
    assert.match(report, /# Application: Retry Co — Engineer/);
    assert.match(report, /\*\*Date:\*\* 2026-12-14/);
    assert.equal((await rows()).length, 1);
  });
});

// A volume without hard links refuses with a different code on each platform.
const noHardLinks = (t) => t.mock.method(fs, "linkSync", () => { throw Object.assign(new Error("not supported"), { code: "EISDIR" }); });

for (const hardLinks of [true, false]) {
  const volume = hardLinks ? "" : ", on a volume without hard links";
  test(`a report restored while a save is being finished is not replaced${volume}`, async (t) => {
    const kit = { id: "kit-restored", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
    await withInterruptedSave(kit, async ({ altRoot, rows }) => {
      const report = join(altRoot, "reports", "001-retry-co-2026-12-14.md");
      await rm(report);
      if (!hardLinks) noHardLinks(t);
      const write = fs.writeFileSync;
      // Put back right before the save writes its own.
      t.mock.method(fs, "writeFileSync", (file, ...rest) => {
        if (String(file).includes("001-retry-co-2026-12-14.md")) write(report, "# The original\n");
        return write(file, ...rest);
      });
      await syncKitToTracker({ ...kit });
      assert.equal(await readFile(report, "utf8"), "# The original\n");
      assert.equal((await rows()).length, 1);
    });
  });
}

test("a missing report is written on a volume without hard links", async (t) => {
  const kit = { id: "kit-no-links", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ altRoot }) => {
    const report = join(altRoot, "reports", "001-retry-co-2026-12-14.md");
    const original = await readFile(report, "utf8");
    await rm(report);
    noHardLinks(t);
    await syncKitToTracker({ ...kit });
    assert.equal(await readFile(report, "utf8"), original);
    // No temporary file is left either.
    assert.deepEqual(await readdir(join(altRoot, "reports")), ["001-retry-co-2026-12-14.md"]);
  });
});

test("finishing a save writes nothing in reports/ when its report is there", async (t) => {
  const kit = { id: "kit-has-report", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ rows }) => {
    const write = fs.writeFileSync;
    t.mock.method(fs, "writeFileSync", (file, ...rest) => {
      if (String(file).includes("001-retry-co-2026-12-14.md")) throw Object.assign(new Error("read-only"), { code: "EACCES" });
      return write(file, ...rest);
    });
    await syncKitToTracker({ ...kit });
    assert.equal((await rows()).length, 1);
  });
});

test("an addition waiting for another kit is not taken over", async () => {
  // kit-1 is a prefix of kit-10, and both are at one company.
  const kit = { id: "kit-10", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ reports, rows }) => {
    const result = await syncKitToTracker({ id: "kit-1", company: "Retry Co", role: "Accountant", appliedAt: "2026-12-14" });
    assert.equal(result.reportLink, "reports/002-retry-co-2026-12-14.md");
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md", "002-retry-co-2026-12-14.md"]);
    assert.equal((await rows()).length, 2);
  });
});

test("a waiting addition the merge refuses does not stop the kit from being saved", async () => {
  const kit = { id: "kit-refused", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ waiting, rows }) => {
    // merge-tracker keeps the addition of a report number a batch run marked failed.
    await writeFile(process.env.CAREER_OPS_BATCH_STATE, "id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\n1\t-\tfailed\t-\t-\t001\n");
    const { reportLink } = await syncKitToTracker({ ...kit });
    assert.equal(reportLink, "reports/002-retry-co-2026-12-14.md");
    assert.deepEqual(await waiting(), ["001-retry-co.tsv"]);
    assert.equal((await rows()).length, 1);
  });
});

test("an addition that cannot be read does not stop a kit whose role is tracked", async () => {
  const kit = { id: "kit-unreadable", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ additionsDir, rows }) => {
    await syncKitToTracker({ ...kit });
    await mkdir(join(additionsDir, "unreadable.tsv"));
    await syncKitToTracker({ ...kit, id: "kit-other" });
    assert.equal((await rows()).length, 1);
  });
});

test("finishing an interrupted save works on a tracker that has been emptied", async () => {
  const kit = { id: "kit-blank", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ altRoot, reports, rows }) => {
    await writeFile(join(altRoot, "data", "applications.md"), "");
    await syncKitToTracker({ ...kit });
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md"]);
    assert.equal((await rows()).length, 1);
  });
});

test("PATCH finishes an interrupted save and stores the row and report on the kit", async () => {
  const kit = { ...initialKit, id: "kit-patch", company: "Retry Co" };
  await withInterruptedSave(kit, async ({ altRoot, reports, rows }) => {
    const kitFile = join(altRoot, "data", "application-kits", "kit-patch.json");
    await mkdir(join(altRoot, "data", "application-kits"), { recursive: true });
    await writeFile(kitFile, JSON.stringify(kit));
    const response = await patch({ id: "kit-patch", coverLetter: "A truthful letter." });
    assert.equal(response.status, 200);
    const [report, ...others] = await reports();
    assert.deepEqual(others, []);
    assert.equal((await rows()).length, 1);
    const saved = JSON.parse(await readFile(kitFile, "utf8"));
    assert.equal(saved.trackerNum, 1);
    assert.equal(saved.reportLink, `reports/${report}`);
  });
});

test("finishing an interrupted save uses the similar-title row the merge chose", async () => {
  const kit = { id: "kit-similar", company: "Retry Co", role: "Customer Success Manager", appliedAt: "2026-12-14", matchScore: 4 };
  await withInterruptedSave(kit, async ({ trackerPath, reports, rows }) => {
    const header = await readFile(trackerPath, "utf8");
    await writeFile(trackerPath, `${header}| 7 | 2026-12-01 | Retry Co | Customer Success Manager (Remote) | 3/5 | Evaluated | ❌ | — | Existing |\n`);
    const result = await syncKitToTracker({ ...kit });
    // The row has a score of its own, so the kit adds no report to it.
    assert.deepEqual(result, { rowNum: 7, reportLink: "" });
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md"]);
    const [row, ...others] = await rows();
    assert.equal(others.length, 0);
    assert.match(row, /\| Applied \|/);
  });
});

test("a kit on a similar-title row can be saved again", async () => {
  const kit = { id: "kit-similar-again", company: "Retry Co", role: "Customer Success Manager", appliedAt: "2026-12-14", matchScore: 4 };
  await withInterruptedSave(kit, async ({ trackerPath, reports, rows }) => {
    const header = await readFile(trackerPath, "utf8");
    // Stopped after the merge, before the row was marked Applied.
    await writeFile(trackerPath, `${header}| 7 | 2026-12-14 | Retry Co | Customer Success Manager (Remote) | 4/5 | Evaluated | ❌ | [001](../reports/001-retry-co-2026-12-14.md) | Applied via Workspace; Application kit: kit-similar-again |\n`);
    await rm(join(trackerPath, "..", "..", "batch", "tracker-additions"), { recursive: true });
    for (const attempt of ["finishes the save", "saves it again"]) {
      const { rowNum } = await syncKitToTracker({ ...kit });
      assert.equal(rowNum, 7, attempt);
    }
    const [row, ...others] = await rows();
    assert.equal(others.length, 0);
    assert.match(row, /Customer Success Manager \(Remote\) .*\| Applied \|/);
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md"]);
  });
});

test("saving a kit marks its row Applied only before that stage", async () => {
  const applied = ["Evaluated", "Speculative", "Applied", "SKIP"];
  const kept = ["Responded", "Assessment", "Interview", "Offer", "Hired", "Rejected", "Timeout", "Offline", "Discarded"];
  const { states } = yaml.load(await readFile(join(repoRoot, "templates", "states.yml"), "utf8"));
  assert.deepEqual([...applied, ...kept].sort(), states.map(({ label }) => label).sort(), "every state is listed here");
  // Cells older trackers hold: no status, a date beside it, bold.
  const cases = [
    ...[...applied, "", "—", "--"].map((status) => [status, "Applied"]),
    ...[...kept, "Interview 2026-12-10", "**Offer**"].map((status) => [status, status]),
  ];
  const kit = { id: "kit-stage", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ altRoot, trackerPath, rows }) => {
    const header = await readFile(trackerPath, "utf8");
    await rm(join(altRoot, "batch", "tracker-additions"), { recursive: true });
    await writeFile(trackerPath, header + cases.map(([status], i) =>
      `| ${i + 1} | 2026-12-01 | Company ${i + 1} | Engineer | 3/5 | ${status} | ❌ | — | Existing |\n`).join(""));
    for (const i of cases.keys()) {
      await syncKitToTracker({ ...kit, id: `kit-stage-${i + 1}`, company: `Company ${i + 1}` });
    }
    const cells = (await rows()).map((row) => row.split("|").map((cell) => cell.trim()));
    assert.deepEqual(cells.map((row) => row[6]), cases.map(([, expected]) => expected));
    assert.deepEqual(cells.map((row) => row[9]), cases.map((_, i) => `Existing; Application kit: kit-stage-${i + 1}`));
    const log = await readFile(join(altRoot, "data", "status-log.tsv"), "utf8");
    assert.doesNotMatch(log, /\t(Responded|Assessment|Interview|Offer|Hired|Rejected|Timeout|Offline|Discarded)\t/);
  });
});

for (const before of ["Evaluated", "", "--"]) test(`a status that moves on from "${before}" while a save waits for the tracker is not taken back`, async () => {
  const { acquireTrackerLock, canonicalizeTrackerPath, trackerLockDirFor } = await import(pathToFileURL(join(repoRoot, "tracker-utils.mjs")).href);
  const kit = { id: "kit-stage-race", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ altRoot, trackerPath, rows }) => {
    const header = await readFile(trackerPath, "utf8");
    await rm(join(altRoot, "batch", "tracker-additions"), { recursive: true });
    const tracker = (status) => `${header}| 1 | 2026-12-01 | Retry Co | Engineer | 3/5 | ${status} | ❌ | — | Existing |\n`;
    await writeFile(trackerPath, tracker(before));
    const lock = await acquireTrackerLock(trackerLockDirFor(canonicalizeTrackerPath(trackerPath)), { timeoutMs: 5000, retryMs: 50, staleMs: 600000, tracker: trackerPath });
    let saving;
    try {
      saving = syncKitToTracker({ ...kit }).then(() => null, (error) => error);
      // Long enough for the save to have read the row and be waiting.
      await new Promise((done) => setTimeout(done, 1500));
      await writeFile(trackerPath, tracker("Interview"));
    } finally {
      lock.release();
    }
    const error = await saving;
    if (error) assert.match(error.message, /is now Interview, not/);
    assert.match((await rows())[0], /\| Interview \|/);
    // Saving again adds the marker and leaves the new status.
    await syncKitToTracker({ ...kit });
    assert.match((await rows())[0], /\| Interview \|.*Application kit: kit-stage-race/);
  });
});

test("a kit merged into a similar-title row leaves its later status alone", async () => {
  const kit = { id: "kit-similar-stage", company: "Retry Co", role: "Customer Success Manager", appliedAt: "2026-12-14", matchScore: 4 };
  await withInterruptedSave(kit, async ({ altRoot, trackerPath, rows }) => {
    const header = await readFile(trackerPath, "utf8");
    await rm(join(altRoot, "batch", "tracker-additions"), { recursive: true });
    await writeFile(trackerPath, `${header}| 7 | 2026-12-01 | Retry Co | Customer Success Manager (Remote) | 3/5 | Interview | ❌ | — | Existing |\n`);
    for (const attempt of ["first save", "saved again"]) {
      const { rowNum } = await syncKitToTracker({ ...kit });
      assert.equal(rowNum, 7, attempt);
      const [row, ...others] = await rows();
      assert.equal(others.length, 0, attempt);
      assert.match(row, /\| Interview \|.*Application kit: kit-similar-stage/, attempt);
    }
  });
});

test("a kit on a similar-title row can be saved again after that row is re-evaluated", async () => {
  const kit = { id: "kit-re-evaluated", company: "Retry Co", role: "Customer Success Manager", appliedAt: "2026-12-14", matchScore: 3.5 };
  await withInterruptedSave(kit, async ({ altRoot, additionsDir, trackerPath, reports, rows, waiting }) => {
    const header = await readFile(trackerPath, "utf8");
    await rm(join(additionsDir, "001-retry-co.tsv"));
    await writeFile(trackerPath, `${header}| 7 | 2026-12-01 | Retry Co | Customer Success Manager (Remote) | 3/5 | Evaluated | ❌ | — | Existing |\n`);
    await syncKitToTracker({ ...kit });
    await writeFile(join(altRoot, "reports", "050-retry-co-2026-12-20.md"), "# Evaluation\n");
    await writeFile(join(additionsDir, "050-retry-co.tsv"), "num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n050\t2026-12-20\tRetry Co\tCustomer Success Manager (Remote)\tEvaluated\t4.5/5\t❌\t[050](reports/050-retry-co-2026-12-20.md)\tSecond look\n");
    execFileSync(process.execPath, [join(repoRoot, "merge-tracker.mjs")], { env: { ...process.env }, stdio: "pipe" });
    const before = await reports();
    assert.match((await rows())[0], /Application kit: kit-re-evaluated\. Re-eval/);

    const { rowNum } = await syncKitToTracker({ ...kit });
    assert.equal(rowNum, 7);
    const [row, ...others] = await rows();
    assert.equal(others.length, 0);
    assert.match(row, /\| 4\.5\/5 \| Applied \|.*\[050\]/);
    assert.deepEqual(await reports(), before);
    assert.deepEqual(await waiting(), []);
  });
});

test("two waiting additions of one kit are finished on a similar-title row", async () => {
  const kit = { id: "kit-two-similar", company: "Retry Co", role: "Customer Success Manager", appliedAt: "2026-12-14", matchScore: 3.5 };
  await withInterruptedSave(kit, async ({ altRoot, additionsDir, trackerPath, reports, rows, waiting }) => {
    const header = await readFile(trackerPath, "utf8");
    const first = await readFile(join(additionsDir, "001-retry-co.tsv"), "utf8");
    await writeFile(join(additionsDir, "002-retry-co.tsv"), first.replaceAll("001", "002"));
    await writeFile(join(altRoot, "reports", "002-retry-co-2026-12-14.md"), "# Application\n");
    await writeFile(trackerPath, `${header}| 7 | 2026-12-01 | Retry Co | Customer Success Manager (Remote) | 3/5 | Evaluated | ❌ | — | Existing |\n`);
    const { rowNum } = await syncKitToTracker({ ...kit });
    assert.equal(rowNum, 7);
    const [row, ...others] = await rows();
    assert.equal(others.length, 0);
    assert.match(row, /\| Applied \|/);
    assert.deepEqual(await waiting(), []);
    // Another row may link to a report of an interrupted save, so both stay.
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md", "002-retry-co-2026-12-14.md"]);
  });
});

// Such a tracker is supported: merge-tracker writes "Report: <link>." in the notes.
const NO_REPORT_COLUMN = "| # | Date | Company | Role | Score | Status | PDF | Notes |\n|---|------|---------|------|-------|--------|-----|-------|\n";

test("a tracker without a Report column keeps the report of a finished save", async () => {
  const kit = { id: "kit-no-column", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ trackerPath, reports, rows }) => {
    await writeFile(trackerPath, NO_REPORT_COLUMN);
    const finished = { ...kit };
    const { reportLink } = await syncKitToTracker(finished);
    assert.equal(reportLink, "reports/001-retry-co-2026-12-14.md");
    assert.equal(finished.reportLink, reportLink);
    const again = await syncKitToTracker({ ...kit });
    assert.ok(again.reportLink.includes(reportLink), again.reportLink);
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md"]);
    assert.equal((await rows()).length, 1);
  });
});

test("a link in the notes that is not to a report is not stored as the kit's report", async () => {
  const kit = { id: "kit-receipt", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ additionsDir, trackerPath }) => {
    await rm(additionsDir, { recursive: true });
    const row = (notes) => `${NO_REPORT_COLUMN}| 7 | 2026-12-01 | Retry Co | Engineer | 3/5 | Evaluated | ❌ | ${notes} |\n`;
    await writeFile(trackerPath, row("Expense report: [receipt](docs/r.pdf)."));
    assert.equal((await syncKitToTracker({ ...kit })).reportLink, "");
    await writeFile(trackerPath, row("Report: [005](reports/005-old.md). Expense report: [receipt](docs/r.pdf)."));
    assert.equal((await syncKitToTracker({ ...kit })).reportLink, "[005](reports/005-old.md)");
  });
});

test("a kit can be saved to a similar-title row of a tracker without a Report column", async () => {
  const kit = { id: "kit-no-column-similar", company: "Retry Co", role: "Customer Success Manager", appliedAt: "2026-12-14", matchScore: 4 };
  await withInterruptedSave(kit, async ({ altRoot, additionsDir, trackerPath, reports, rows }) => {
    await rm(additionsDir, { recursive: true });
    await rm(join(altRoot, "reports"), { recursive: true });
    await writeFile(trackerPath, `${NO_REPORT_COLUMN}| 7 | 2026-12-01 | Retry Co | Customer Success Manager (Remote) | 3/5 | Evaluated | ❌ | Existing. Report: [005](reports/005-old.md). |\n`);
    for (const attempt of ["first save", "saved again"]) {
      const { rowNum, reportLink } = await syncKitToTracker({ ...kit });
      assert.equal(rowNum, 7, attempt);
      assert.equal(reportLink, "[005](reports/005-old.md)", attempt);
      assert.deepEqual(await reports(), [], attempt);
    }
    const [row, ...others] = await rows();
    assert.equal(others.length, 0);
    assert.match(row, /\| Applied \|/);
  });
});

// A kit is not an evaluation: a row that has one keeps it.
for (const [label, matchScore] of [["without a score", null], ["with a score", 3.5]]) {
  test(`a kit ${label} marks an evaluated similar-title row Applied and keeps its evaluation`, async () => {
    const kit = { ...initialKit, id: "kit-keeps", company: "Retry Co", role: "Customer Success Manager", matchScore };
    await withInterruptedSave({ ...kit, appliedAt: "2026-12-14" }, async ({ altRoot, additionsDir, trackerPath, reports, rows, waiting }) => {
      await rm(additionsDir, { recursive: true });
      await rm(join(altRoot, "reports"), { recursive: true });
      await mkdir(join(altRoot, "reports"));
      await writeFile(join(altRoot, "reports", "001-retry-co-2026-12-01.md"), "# Evaluation\n");
      const header = await readFile(trackerPath, "utf8");
      await writeFile(trackerPath, `${header}| 1 | 2026-12-01 | Retry Co | Customer Success Manager (Remote) | 4.6/5 | Interview | ✅ | [001](../reports/001-retry-co-2026-12-01.md) | Mine |\n`);
      for (const attempt of ["first save", "saved again"]) {
        const saved = { ...kit };
        const { rowNum, reportLink } = await syncKitToTracker(saved);
        assert.equal(rowNum, 1, attempt);
        assert.match(reportLink, /001-retry-co-2026-12-01\.md/, attempt);
        assert.equal(saved.reportLink, reportLink, attempt);
        const [row, ...others] = await rows();
        assert.equal(others.length, 0, attempt);
        assert.match(row, /\| 2026-12-01 \|.*\| 4\.6\/5 \| Interview \| ✅ \| \[001\]/, attempt);
        assert.match(row, /\| Mine\. Applied via Workspace; Application kit: kit-keeps \|/, attempt);
        assert.deepEqual(await reports(), ["001-retry-co-2026-12-01.md"], attempt);
        assert.deepEqual(await waiting(), [], attempt);
      }
    });
  });
}

test("finishing an interrupted save keeps the evaluation of a similar-title row", async () => {
  const kit = { ...initialKit, id: "kit-keeps-late", company: "Retry Co", role: "Customer Success Manager" };
  await withInterruptedSave({ ...kit, appliedAt: "2026-02-03" }, async ({ altRoot, trackerPath, reports, rows, waiting }) => {
    await writeFile(join(altRoot, "reports", "050-retry-co-2026-01-10.md"), "# Evaluation\n");
    const header = await readFile(trackerPath, "utf8");
    await writeFile(trackerPath, `${header}| 7 | 2026-01-10 | Retry Co | Customer Success Manager (Remote) | 4.5/5 | Evaluated | ❌ | [050](../reports/050-retry-co-2026-01-10.md) | Mine |\n`);
    const saved = await saveLate(altRoot, kit);
    assert.equal(saved.status, 200);
    assert.equal(saved.applied, "2026-02-03");
    const [row, ...others] = await rows();
    assert.equal(others.length, 0);
    assert.match(row, /^\| 7 \| 2026-01-10 \|.*\| 4\.5\/5 \| Applied \|.*\[050\].*Application kit: kit-keeps-late/);
    assert.deepEqual(await waiting(), []);
    assert.deepEqual(await reports(), ["001-retry-co-2026-02-03.md", "050-retry-co-2026-01-10.md"]);
  });
});

test("a kit saved to a row that spells the company differently can be saved again", async () => {
  const kit = { id: "kit-spelling", company: "Retry", role: "Customer Success Manager", appliedAt: "2026-12-14", matchScore: 3.5 };
  await withInterruptedSave(kit, async ({ additionsDir, trackerPath, rows }) => {
    await rm(additionsDir, { recursive: true });
    const header = await readFile(trackerPath, "utf8");
    await writeFile(trackerPath, `${header}| 7 | 2026-12-01 | Retry Co | Customer Success Manager (Remote) | 3.2/5 | Evaluated | ❌ | — | Mine |\n`);
    for (const attempt of ["first save", "saved again"]) {
      assert.equal((await syncKitToTracker({ ...kit })).rowNum, 7, attempt);
    }
    const [row, ...others] = await rows();
    assert.equal(others.length, 0);
    assert.match(row, /\| 3\.2\/5 \| Applied \|/);
  });
});

test("a kit fills a similar-title row that has no evaluation", async () => {
  const kit = { ...initialKit, id: "kit-fills", company: "Retry Co", role: "Customer Success Manager", matchScore: 3.5 };
  await withInterruptedSave({ ...kit, appliedAt: "2026-12-14" }, async ({ additionsDir, trackerPath, rows }) => {
    await rm(additionsDir, { recursive: true });
    const header = await readFile(trackerPath, "utf8");
    await writeFile(trackerPath, `${header}| 7 | 2026-12-01 | Retry Co | Customer Success Manager (Remote) | N/A | Evaluated | ❌ | — | Mine |\n`);
    const { rowNum, reportLink } = await syncKitToTracker({ ...kit });
    assert.equal(rowNum, 7);
    const [row, ...others] = await rows();
    assert.equal(others.length, 0);
    assert.match(row, /\| 3\.5\/5 \| Applied \|/);
    assert.ok(row.includes(reportLink.replace("reports/", "")), reportLink);
  });
});

test("a kit's report stays when the row names it by number", async () => {
  const kit = { ...initialKit, id: "kit-superseded", company: "Retry Co", role: "Customer Success Manager", matchScore: 3.5 };
  await withInterruptedSave({ ...kit, appliedAt: "2026-12-14" }, async ({ altRoot, additionsDir, trackerPath, reports, rows }) => {
    await rm(join(additionsDir, "001-retry-co.tsv"));
    await rm(join(altRoot, "reports", "001-retry-co-2026-12-14.md"), { force: true });
    await writeFile(join(altRoot, "reports", "900-retry-co-2099-01-15.md"), "# Evaluation\n");
    // A lower-scored evaluation left waiting, which the same merge puts on the row
    // after the kit. It names the report it replaces by number only.
    await writeFile(join(additionsDir, "950-retry-co.tsv"),
      "num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n950\t2099-01-15\tRetry Co\tCustomer Success Manager\tEvaluated\t2/5\t❌\t[900](reports/900-retry-co-2099-01-15.md)\tFull read\n");
    const header = await readFile(trackerPath, "utf8");
    await writeFile(trackerPath, `${header}| 7 | 2026-12-01 | Retry Co | Customer Success Manager (Remote) | N/A | Evaluated | ❌ | — | Mine |\n`);
    const { reportLink } = await syncKitToTracker({ ...kit });
    assert.match(reportLink, /900-retry-co-2099-01-15\.md/);
    const [row, ...others] = await rows();
    assert.equal(others.length, 0);
    const [, number] = row.match(/Superseded report \[(\d+)\]/);
    assert.ok((await reports()).some((name) => Number.parseInt(name, 10) === Number(number)), row);
  });
});

test("a kit's report stays when someone wrote in it during the save", async (t) => {
  const kit = { ...initialKit, id: "kit-edited", company: "Retry Co", role: "Customer Success Manager", matchScore: 3.5 };
  await withInterruptedSave({ ...kit, appliedAt: "2026-12-14" }, async ({ altRoot, additionsDir, trackerPath }) => {
    await rm(additionsDir, { recursive: true });
    await rm(join(altRoot, "reports"), { recursive: true });
    await mkdir(join(altRoot, "reports"));
    const header = await readFile(trackerPath, "utf8");
    await writeFile(trackerPath, `${header}| 7 | 2026-12-01 | Retry Co | Customer Success Manager (Remote) | 4.6/5 | Evaluated | ❌ | — | Mine |\n`);
    // The edit lands right before the save looks at its report to delete it.
    const { readFileSync: read } = fs;
    let report;
    let written;
    t.mock.method(fs, "readFileSync", (file, ...args) => {
      if (!report && /reports[\\/]\d+-retry-co-.*\.md$/.test(String(file)) && fs.existsSync(file)) {
        report = file;
        written = read(report, "utf8");
        fs.appendFileSync(report, "My own line\n");
      }
      return read(file, ...args);
    });
    await syncKitToTracker({ ...kit });
    assert.ok(report, "the save looks at its report before it deletes it");
    assert.match(written, /# Application: Retry Co/);
    assert.equal(await readFile(report, "utf8"), `${written}My own line\n`);
  });
});

test("a first save that cannot mark its row leaves the kit unsaved, so it can be retried", async () => {
  const kit = { id: "kit-not-marked", company: "Retry Co", role: "Customer Success Manager", appliedAt: "2026-12-14", matchScore: 3.5 };
  await withInterruptedSave(kit, async ({ altRoot, additionsDir, trackerPath, rows }) => {
    const header = await readFile(trackerPath, "utf8");
    await rm(join(additionsDir, "001-retry-co.tsv"));
    const kitFile = join(altRoot, "kit-not-marked.json");
    await writeFile(kitFile, JSON.stringify({ ...kit, appliedAt: null }));
    // set-status refuses a row number that two rows share.
    await writeFile(trackerPath, `${header}| 7 | 2026-12-01 | Retry Co | Customer Success Manager (Remote) | 3/5 | Evaluated | ❌ | — | Existing |\n| 7 | 2026-12-01 | Other Co | Engineer | 3/5 | Evaluated | ❌ | — | Existing |\n`);
    await assert.rejects(syncKitToTracker({ ...kit }, kitFile), /set-status failed for row #7/);
    assert.equal(JSON.parse(await readFile(kitFile, "utf8")).appliedAt, null);

    await writeFile(trackerPath, (await readFile(trackerPath, "utf8")).replace(/^\| 7 (?=.*Other Co)/m, "| 8 "));
    await syncKitToTracker({ ...kit }, kitFile);
    const saved = JSON.parse(await readFile(kitFile, "utf8"));
    assert.equal(saved.appliedAt, kit.appliedAt);
    assert.equal(saved.trackerNum, 7);
    assert.match((await rows()).find((row) => row.includes("Retry Co")), /\| Applied \|.*Application kit: kit-not-marked/);
  });
});

test("a kit marker on another company's row still stops the save", async () => {
  const kit = { id: "kit-other-company", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ trackerPath }) => {
    const header = await readFile(trackerPath, "utf8");
    const tracker = `${header}| 7 | 2026-12-14 | Other Co | Engineer | — | Evaluated | ❌ | — | Application kit: kit-other-company |\n`;
    await writeFile(trackerPath, tracker);
    await assert.rejects(syncKitToTracker({ ...kit }), /identity conflicts/);
    assert.equal(await readFile(trackerPath, "utf8"), tracker);
  });
});

test("a report put back for an addition the merge refuses stays for a later merge", async () => {
  const kit = { id: "kit-refused-report", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ altRoot, reports, rows, waiting }) => {
    await rm(join(altRoot, "reports", "001-retry-co-2026-12-14.md"));
    await writeFile(process.env.CAREER_OPS_BATCH_STATE, "id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\n1\t-\tfailed\t-\t-\t001\n");
    const { reportLink } = await syncKitToTracker({ ...kit });
    assert.equal(reportLink, "reports/002-retry-co-2026-12-14.md");
    assert.equal((await rows()).length, 1);
    // The refused addition still waits, and links to report 001.
    assert.deepEqual(await waiting(), ["001-retry-co.tsv"]);
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md", "002-retry-co-2026-12-14.md"]);
  });
});

test("a finished save stores the report its row links to", async () => {
  const kit = { id: "kit-two", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ altRoot, additionsDir, rows }) => {
    // The pair an earlier version left behind: two additions for one kit.
    const first = await readFile(join(additionsDir, "001-retry-co.tsv"), "utf8");
    await writeFile(join(additionsDir, "002-retry-co.tsv"), first.replaceAll("001", "002").replace("\n1\t", "\n2\t"));
    await writeFile(join(altRoot, "reports", "002-retry-co-2026-12-14.md"), "# Second\n");
    const { reportLink } = await syncKitToTracker({ ...kit });
    const [row, ...others] = await rows();
    assert.equal(others.length, 0);
    assert.match(row, /001-retry-co-2026-12-14\.md/);
    assert.equal(reportLink, "reports/001-retry-co-2026-12-14.md");
  });
});

test("finishing two interrupted saves writes both missing reports, each with its own date", async () => {
  const kit = { id: "kit-two-missing", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ altRoot, additionsDir, reports, rows }) => {
    const first = await readFile(join(additionsDir, "001-retry-co.tsv"), "utf8");
    await writeFile(
      join(additionsDir, "002-retry-co.tsv"),
      first.replaceAll("001", "002").replaceAll("2026-12-14", "2026-12-15").replace("\n1\t", "\n2\t"),
    );
    await rm(join(altRoot, "reports", "001-retry-co-2026-12-14.md"));
    const { reportLink } = await syncKitToTracker({ ...kit, appliedAt: "2026-12-16" });
    assert.equal(reportLink, "reports/001-retry-co-2026-12-14.md");
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md", "002-retry-co-2026-12-15.md"]);
    assert.match(await readFile(join(altRoot, "reports", "001-retry-co-2026-12-14.md"), "utf8"), /\*\*Date:\*\* 2026-12-14/);
    assert.match(await readFile(join(altRoot, "reports", "002-retry-co-2026-12-15.md"), "utf8"), /\*\*Date:\*\* 2026-12-15/);
    assert.equal((await rows()).length, 1);
  });
});

test("a save stops before writing anything when the waiting additions cannot be listed", async (t) => {
  const kit = { id: "kit-unlisted", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ additionsDir, reports, waiting, rows }) => {
    const readdirSync = fs.readdirSync;
    const listing = t.mock.method(fs, "readdirSync", (dir, ...args) => {
      if (dir === additionsDir) throw Object.assign(new Error("EMFILE: too many open files"), { code: "EMFILE" });
      return readdirSync(dir, ...args);
    });
    await assert.rejects(syncKitToTracker({ ...kit }), /EMFILE/);
    listing.mock.restore();
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md"]);
    assert.deepEqual(await waiting(), ["001-retry-co.tsv"]);
    assert.equal((await rows()).length, 0);

    const { reportLink } = await syncKitToTracker({ ...kit });
    assert.equal(reportLink, "reports/001-retry-co-2026-12-14.md");
  });
});

test("a kit with a tracker row is saved when the waiting additions cannot be listed", async (t) => {
  const kit = { id: "kit-has-row", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ additionsDir, reports, rows, trackerPath }) => {
    await syncKitToTracker({ ...kit });
    await writeFile(trackerPath, (await readFile(trackerPath, "utf8")).replace("| Applied |", "| Evaluated |"));
    const readdirSync = fs.readdirSync;
    const listing = t.mock.method(fs, "readdirSync", (dir, ...args) => {
      if (dir === additionsDir) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      return readdirSync(dir, ...args);
    });
    const { rowNum, reportLink } = await syncKitToTracker({ ...kit });
    assert.ok(listing.mock.calls.some(({ arguments: [dir] }) => dir === additionsDir));
    listing.mock.restore();
    assert.equal(rowNum, 1);
    assert.match(reportLink, /reports\/001-retry-co-2026-12-14\.md/);
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md"]);
    const [row, ...others] = await rows();
    assert.equal(others.length, 0);
    assert.match(row, /\| Applied \|/);
  });
});

test("a save stops before writing anything when a waiting addition cannot be read", async (t) => {
  const kit = { id: "kit-unread", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ additionsDir, reports, waiting, rows }) => {
    const addition = join(additionsDir, "001-retry-co.tsv");
    const readFileSync = fs.readFileSync;
    const reading = t.mock.method(fs, "readFileSync", (file, ...args) => {
      if (file === addition) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
      return readFileSync(file, ...args);
    });
    // The merge runs in another process and can read the file, so a second
    // addition would merge into the first as a re-evaluation.
    await assert.rejects(syncKitToTracker({ ...kit }), /EIO/);
    reading.mock.restore();
    assert.deepEqual(await reports(), ["001-retry-co-2026-12-14.md"]);
    assert.deepEqual(await waiting(), ["001-retry-co.tsv"]);
    assert.equal((await rows()).length, 0);

    const { reportLink } = await syncKitToTracker({ ...kit });
    assert.equal(reportLink, "reports/001-retry-co-2026-12-14.md");
  });
});

test("an addition another merge takes while a kit is saved does not stop it", async (t) => {
  const kit = { id: "kit-taken", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14" };
  await withInterruptedSave(kit, async ({ additionsDir, rows }) => {
    const addition = join(additionsDir, "001-retry-co.tsv");
    const readFileSync = fs.readFileSync;
    const reading = t.mock.method(fs, "readFileSync", (file, ...args) => {
      if (file === addition) fs.rmSync(addition, { force: true });
      return readFileSync(file, ...args);
    });
    await syncKitToTracker({ ...kit, id: "kit-next", company: "Other Co" });
    assert.ok(reading.mock.calls.some(({ arguments: [file] }) => file === addition));
    reading.mock.restore();
    const [row, ...others] = await rows();
    assert.equal(others.length, 0);
    assert.match(row, /Other Co .*\| Applied \|/);
  });
});

/** Swaps the tracker right after the route has first read it, before set-status takes the lock. */
function changeTrackerAfterRead(t, change) {
  const read = fs.readFileSync;
  let changed = false;
  t.mock.method(fs, "readFileSync", (file, ...options) => {
    const content = read(file, ...options);
    if (!changed && String(file).endsWith("applications.md")) {
      changed = true;
      writeFileSync(file, change(String(content)));
    }
    return content;
  });
  return () => changed;
}

for (const [change, row, edited] of [
  ["whose number went to another job", "| 7 | 2026-12-15 | Other Co | Designer | 3/5 | Evaluated | ❌ | — | Mine |", null],
  ["whose notes were edited", "| 7 | 2026-12-14 | Retry Co | Engineer | 4/5 | Evaluated | ❌ | — | Call them back; Application kit: kit-moved |", 7],
]) {
  test(`a save stops when it read a row ${change}, and can be repeated`, async (t) => {
    const kit = { id: "kit-moved", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14", matchScore: 4 };
    await withInterruptedSave(kit, async ({ additionsDir, trackerPath, rows }) => {
      await rm(additionsDir, { recursive: true });
      const header = await readFile(trackerPath, "utf8");
      await writeFile(trackerPath, `${header}| 7 | 2026-12-14 | Retry Co | Engineer | 4/5 | Evaluated | ❌ | — | Application kit: kit-moved |\n`);
      const changed = changeTrackerAfterRead(t, () => `${header}${row}\n`);
      await assert.rejects(syncKitToTracker({ ...kit }), /Status update failed for row #7.*changed since review/s);
      assert.ok(changed());
      assert.deepEqual(await rows(), [row]);

      const { rowNum } = await syncKitToTracker({ ...kit });
      const after = await rows();
      if (edited) assert.equal(rowNum, edited);
      else assert.ok(after.includes(row));
      const own = after.filter((line) => line.includes("Retry Co"));
      assert.equal(own.length, 1);
      assert.match(own[0], /\| Applied \|/);
    });
  });
}

/** Saves an unsaved kit through the page's request, and reads every place that holds the applied date. */
async function saveLate(altRoot, kit) {
  const kitFile = join(altRoot, "data", "application-kits", `${kit.id}.json`);
  await mkdir(join(altRoot, "data", "application-kits"), { recursive: true });
  await writeFile(kitFile, JSON.stringify(kit));
  const response = await patch({ id: kit.id, coverLetter: "A truthful letter." });
  const text = async (name) => readFile(join(altRoot, "data", name), "utf8").catch(() => "");
  return {
    status: response.status,
    applied: applicationDate(JSON.parse(await readFile(kitFile, "utf8")).appliedAt),
    ledger: (await text("status-log.tsv")).split("\n").filter((line) => line.includes("Applied")).map((line) => line.split("\t")[1]),
    followups: await text("follow-ups.md"),
  };
}

for (const stopped of ["before", "after"]) {
  test(`a save stopped ${stopped} the merge keeps the day of the first click`, async () => {
    const kit = { ...initialKit, id: "kit-late", company: "Retry Co", matchScore: 4 };
    await withInterruptedSave({ ...kit, appliedAt: "2026-02-03" }, async ({ altRoot, reports, rows }) => {
      if (stopped === "after") {
        execFileSync(process.execPath, [join(repoRoot, "merge-tracker.mjs")], { env: process.env });
        assert.match((await rows())[0], /\| Evaluated \|/);
      }
      const saved = await saveLate(altRoot, kit);
      assert.equal(saved.status, 200);
      assert.equal(saved.applied, "2026-02-03");
      assert.deepEqual(saved.ledger, ["2026-02-03"]);
      // A week after the click, not after the retry.
      assert.match(saved.followups, /next #1 2026-02-10 /);
      assert.deepEqual(await reports(), ["001-retry-co-2026-02-03.md"]);
      assert.match((await rows())[0], /\| 2026-02-03 \|.*\| Applied \|/);
    });
  });
}

test("the first of several stopped saves gives the applied date, also on a row added since", async () => {
  const kit = { ...initialKit, id: "kit-late-twice", company: "Retry Co", matchScore: 4 };
  await withInterruptedSave({ ...kit, appliedAt: "2026-02-03" }, async ({ altRoot, additionsDir, trackerPath }) => {
    const first = await readFile(join(additionsDir, "001-retry-co.tsv"), "utf8");
    await writeFile(join(additionsDir, "002-retry-co.tsv"), first.replaceAll("2026-02-03", "2026-02-05").replaceAll("001", "002"));
    const header = await readFile(trackerPath, "utf8");
    await writeFile(trackerPath, `${header}| 7 | 2026-02-04 | Retry Co | Engineer | 4/5 | Evaluated | ❌ | — | Mine |\n`);
    assert.equal((await saveLate(altRoot, kit)).applied, "2026-02-03");
  });
});

const LEDGER_HEADER = "num\tdate\tfrom\tto\tsource\tnote\n";
const FIRST_MOVE = "1\t2026-02-03\tEvaluated\tApplied\tweb\t\n";
for (const [stopped, ledger, pin] of [
  ["the history line", null, null],
  ["the follow-up", FIRST_MOVE, null],
  ["the kit was stored", FIRST_MOVE, "- next #1 2026-02-10 (set 2026-02-03)\n"],
]) {
  test(`a save cut off before ${stopped} is finished with nothing missing or doubled`, async () => {
    const kit = { ...initialKit, id: "kit-cut", company: "Retry Co", matchScore: 4 };
    await withInterruptedSave({ ...kit, appliedAt: "2026-02-03" }, async ({ altRoot, trackerPath }) => {
      execFileSync(process.execPath, [join(repoRoot, "merge-tracker.mjs")], { env: process.env });
      const tracker = await readFile(trackerPath, "utf8");
      await writeFile(trackerPath, tracker.replace("| Evaluated |", "| Applied |"));
      if (ledger) await writeFile(join(altRoot, "data", "status-log.tsv"), LEDGER_HEADER + ledger);
      if (pin) await writeFile(join(altRoot, "data", "follow-ups.md"), pin);
      const saved = await saveLate(altRoot, kit);
      assert.equal(saved.status, 200);
      assert.equal(saved.applied, "2026-02-03");
      assert.deepEqual(saved.ledger, ["2026-02-03"]);
      assert.deepEqual(saved.followups.match(/next #1 \S+/g), ["next #1 2026-02-10"]);

      // Once the kit is saved, a follow-up the user removes stays removed.
      await writeFile(join(altRoot, "data", "follow-ups.md"), "");
      const again = await patch({ id: kit.id, coverLetter: "Edited." });
      assert.equal(again.status, 200);
      assert.equal(await readFile(join(altRoot, "data", "follow-ups.md"), "utf8"), "");
    });
  });
}

test("a cut-off save is finished on a row that has moved to Interview since", async () => {
  const kit = { ...initialKit, id: "kit-cut-stage", company: "Retry Co", matchScore: 4 };
  await withInterruptedSave({ ...kit, appliedAt: "2026-02-03" }, async ({ altRoot, trackerPath, rows }) => {
    execFileSync(process.execPath, [join(repoRoot, "merge-tracker.mjs")], { env: process.env });
    const tracker = await readFile(trackerPath, "utf8");
    await writeFile(trackerPath, tracker.replace("| Evaluated |", "| Interview |"));
    const saved = await saveLate(altRoot, kit);
    assert.equal(saved.status, 200);
    assert.match((await rows())[0], /\| Interview \|/);
    assert.deepEqual(saved.ledger, []);
    assert.doesNotMatch(saved.followups, /next #/);
  });
});

for (const [name, title, waiting] of [
  ["its own", "Engineer", false],
  ["a similar-title", "Customer Success Manager (Remote)", true],
]) {
  test(`a first save adds no history or follow-up when the user had set ${name} row to Applied`, async () => {
    const kit = { ...initialKit, id: "kit-own", company: "Retry Co", role: waiting ? "Customer Success Manager" : "Engineer", matchScore: 4 };
    await withInterruptedSave({ ...kit, appliedAt: "2026-02-03" }, async ({ altRoot, additionsDir, trackerPath, rows }) => {
      if (!waiting) await rm(additionsDir, { recursive: true });
      const header = await readFile(trackerPath, "utf8");
      await writeFile(trackerPath, `${header}| 7 | 2026-01-05 | Retry Co | ${title} | 4/5 | Applied | ❌ | — | Mine |\n`);
      const saved = await saveLate(altRoot, kit);
      assert.equal(saved.status, 200);
      const [row, ...others] = await rows();
      assert.equal(others.length, 0);
      assert.match(row, /^\| 7 \|.*\| Applied \|.*Application kit: kit-own/);
      assert.deepEqual(saved.ledger, []);
      assert.doesNotMatch(saved.followups, /next #/);
    });
  });
}

test("a kit uses today when nothing tells the day of its first click", async () => {
  const kit = { ...initialKit, id: "kit-today", company: "Retry Co", matchScore: 4 };
  for (const [name, addition] of [
    ["the row was evaluated earlier and has the marker", null],
    ["the addition has a date to come", "2999-01-01"],
    ["the addition has no real date", "2026-02-30"],
  ]) {
    await withInterruptedSave({ ...kit, appliedAt: "2026-02-03" }, async ({ altRoot, additionsDir, trackerPath }) => {
      const header = await readFile(trackerPath, "utf8");
      await writeFile(trackerPath, `${header}| 7 | 2026-01-05 | Retry Co | Engineer | 4/5 | Evaluated | ❌ | — | Application kit: kit-today |\n`);
      const waiting = join(additionsDir, "001-retry-co.tsv");
      const content = await readFile(waiting, "utf8");
      await rm(waiting);
      if (addition) {
        await mkdir(join(additionsDir, "merged"), { recursive: true });
        await writeFile(join(additionsDir, "merged", "001-retry-co.tsv"), content.replace("\t2026-02-03\t", `\t${addition}\t`));
      }
      const before = applicationDate(undefined);
      const { status, applied, ledger } = await saveLate(altRoot, kit);
      assert.equal(status, 200, name);
      assert.ok([before, applicationDate(undefined)].includes(applied), name);
      assert.deepEqual(ledger, [applied], name);
    });
  }
});

test("a kit that is already saved keeps its own applied date", async () => {
  const kit = { ...initialKit, id: "kit-kept-date", company: "Retry Co", matchScore: 4 };
  await withInterruptedSave({ ...kit, appliedAt: "2026-02-03" }, async ({ altRoot }) => {
    // Midday here, so that it is this day in every time zone.
    const saved = await saveLate(altRoot, { ...kit, appliedAt: new Date("2026-02-10T12:00:00").toISOString() });
    assert.equal(saved.applied, "2026-02-10");
    assert.deepEqual(saved.ledger, ["2026-02-10"]);
  });
});

test("an empty Report cell is not stored as the kit's report", async () => {
  const kit = { id: "kit-dash", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14", matchScore: 4 };
  await withInterruptedSave(kit, async ({ additionsDir, trackerPath }) => {
    await rm(additionsDir, { recursive: true });
    const header = await readFile(trackerPath, "utf8");
    for (const cell of ["—", "-", "N/A", ""]) {
      for (const [notes, link] of [
        ["Application kit: kit-dash Report: [001](../reports/001-retry-co-2026-12-14.md).", "[001](../reports/001-retry-co-2026-12-14.md)"],
        ["Application kit: kit-dash", ""],
      ]) {
        await writeFile(trackerPath, `${header}| 7 | 2026-12-14 | Retry Co | Engineer | 4/5 | Evaluated | ❌ | ${cell} | ${notes} |\n`);
        assert.equal((await syncKitToTracker({ ...kit })).reportLink, link, `${cell || "empty"} / ${notes}`);
      }
    }
  });
});

test("a file that cannot be read does not hide the day of the first click", async (t) => {
  const kit = { ...initialKit, id: "kit-unreadable-date", company: "Retry Co", matchScore: 4 };
  for (const where of ["waiting", "merged"]) {
    await withInterruptedSave({ ...kit, appliedAt: "2026-02-03" }, async ({ altRoot, additionsDir, trackerPath }) => {
      const header = await readFile(trackerPath, "utf8");
      await writeFile(trackerPath, `${header}| 7 | 2026-01-05 | Retry Co | Engineer | 4/5 | Evaluated | ❌ | — | Mine |\n`);
      const merged = join(additionsDir, "merged");
      await mkdir(merged, { recursive: true });
      if (where === "merged") fs.renameSync(join(additionsDir, "001-retry-co.tsv"), join(merged, "001-retry-co.tsv"));
      // A folder with an addition's name cannot be read as a file, on any system.
      await mkdir(join(where === "merged" ? merged : additionsDir, "000-other.tsv"));
      const saved = await saveLate(altRoot, kit);
      assert.equal(saved.status, 200, where);
      assert.equal(saved.applied, "2026-02-03", where);
    });
  }
  await withInterruptedSave({ ...kit, appliedAt: "2026-02-03" }, async ({ altRoot, additionsDir, trackerPath }) => {
    const header = await readFile(trackerPath, "utf8");
    await writeFile(trackerPath, `${header}| 7 | 2026-01-05 | Retry Co | Engineer | 4/5 | Evaluated | ❌ | — | Mine |\n`);
    const list = fs.readdirSync;
    t.mock.method(fs, "readdirSync", (dir, ...options) => {
      if (String(dir).endsWith("merged")) throw Object.assign(new Error("denied"), { code: "EACCES" });
      return list(dir, ...options);
    });
    const saved = await saveLate(altRoot, kit);
    assert.equal(saved.status, 200);
    assert.equal(saved.applied, "2026-02-03");
  });
});

test("a kit saved under a new number keeps the day of its first click", async () => {
  const kit = { ...initialKit, id: "kit-late-new", company: "Retry Co", matchScore: 4 };
  await withInterruptedSave({ ...kit, appliedAt: "2026-02-03" }, async ({ altRoot, additionsDir, trackerPath, reports, rows }) => {
    // A later evaluation of another job there does not change that day.
    const header = await readFile(trackerPath, "utf8");
    await writeFile(trackerPath, `${header}| 7 | 2026-02-10 | Retry Co | Accountant | 4.5/5 | Evaluated | ❌ | — | Mine |\n`);
    // The first addition was merged, and its row was deleted since.
    await mkdir(join(additionsDir, "merged"), { recursive: true });
    fs.renameSync(join(additionsDir, "001-retry-co.tsv"), join(additionsDir, "merged", "001-retry-co.tsv"));
    const saved = await saveLate(altRoot, kit);
    assert.equal(saved.status, 200);
    assert.equal(saved.applied, "2026-02-03");
    assert.deepEqual(saved.ledger, ["2026-02-03"]);
    assert.match((await rows()).find((row) => row.includes("| Engineer |")) ?? "", /\| 2026-02-03 \|.*\| Applied \|/);
    assert.ok((await reports()).every((name) => name.endsWith("-2026-02-03.md")));
  });
});

// A kit is taken by a row that was evaluated after its first click, too.
for (const [stopped, company, date] of [["before", "Retry Co", "2026-02-10"], ["after", "Retry", "2026-02-10"], ["before", "Retry Co", "2026-02-30"], ["before", "Retry Co", "2099-01-15"]]) {
  test(`a save stopped ${stopped} the merge is finished on a similar-title row of ${company} evaluated since, on ${date}`, async () => {
    const kit = { ...initialKit, id: "kit-late-newer", company: "Retry Co", role: "Customer Success Manager", matchScore: 4 };
    await withInterruptedSave({ ...kit, appliedAt: "2026-02-03" }, async ({ altRoot, trackerPath, reports, rows, waiting }) => {
      await writeFile(join(altRoot, "reports", "050-retry-co-2026-02-10.md"), "# Evaluation\n");
      const header = await readFile(trackerPath, "utf8");
      await writeFile(trackerPath, `${header}| 7 | ${date} | ${company} | Customer Success Manager (Remote) | 4.5/5 | Evaluated | ❌ | [050](../reports/050-retry-co-2026-02-10.md) | Mine |\n`);
      if (stopped === "after") execFileSync(process.execPath, [join(repoRoot, "merge-tracker.mjs")], { env: process.env, stdio: "pipe" });
      const saved = await saveLate(altRoot, kit);
      assert.equal(saved.status, 200);
      assert.equal(saved.applied, "2026-02-03");
      assert.deepEqual(saved.ledger, ["2026-02-03"]);
      const [row, ...others] = await rows();
      assert.equal(others.length, 0);
      assert.match(row, /^\| 7 \|.*\| Applied \|.*Application kit: kit-late-newer/);
      assert.deepEqual(await waiting(), []);
      // An interrupted save leaves the report written for the kit.
      assert.deepEqual(await reports(), ["001-retry-co-2026-02-03.md", "050-retry-co-2026-02-10.md"]);
    });
  });
}

test("a kit is saved to a row with an indent or a zero-padded number", async () => {
  const kit = { id: "kit-layout", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14", matchScore: 4 };
  await withInterruptedSave(kit, async ({ additionsDir, trackerPath, reports }) => {
    await rm(additionsDir, { recursive: true });
    const before = await reports();
    const header = await readFile(trackerPath, "utf8");
    const cells = "2026-12-01 | Retry Co | Engineer | 4/5 | Evaluated | ❌ | — | Mine |";
    for (const row of [`  | 7 | ${cells}`, `| 007 | ${cells}`]) {
      await writeFile(trackerPath, `${header}${row}\n`);
      assert.equal((await syncKitToTracker({ ...kit })).rowNum, 7, row);
      assert.match(await readFile(trackerPath, "utf8"), /Applied.*Mine; Application kit: kit-layout/, row);
      assert.deepEqual(await reports(), before, row);
    }
  });
});

test("a save stops at a row whose note has a pipe left of the status", async () => {
  const kit = { id: "kit-pipe", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14", matchScore: 4 };
  await withInterruptedSave(kit, async ({ additionsDir, trackerPath }) => {
    await rm(additionsDir, { recursive: true });
    // The pipe moves the cells after it, so the status would land on the score.
    const tracker = "| # | Date | Company | Role | Notes | Score | Status | PDF | Report |\n|---|---|---|---|---|---|---|---|---|\n| 7 | 2026-12-01 | Retry Co | Engineer | a|b | 4/5 | Evaluated | ❌ | — |\n";
    await writeFile(trackerPath, tracker);
    await assert.rejects(syncKitToTracker({ ...kit }), /Status update failed for row #7/);
    assert.equal(await readFile(trackerPath, "utf8"), tracker);
  });
});

test("a row without a plain number does not make a kit's row ambiguous", async () => {
  const kit = { id: "kit-numbers", company: "Retry Co", role: "Engineer", appliedAt: "2026-12-14", matchScore: 4 };
  await withInterruptedSave(kit, async ({ additionsDir, trackerPath }) => {
    await rm(additionsDir, { recursive: true });
    const header = await readFile(trackerPath, "utf8");
    const row = "| 7 | 2026-12-01 | Retry Co | Engineer | 4/5 | Evaluated | ❌ | — | Mine |";
    for (const other of [
      "| 12 (old) | 2026-11-01 | Retry Co | Engineer | 4/5 | Rejected | ❌ | — | Older |",
      "| 12 (old) | 2026-11-01 | Retry Co | Engineer | 4/5 | Rejected | ❌ | — | 12 |",
      "\n## Interviews\n\n| Day | Time | Company | Role | Round | Who | How | Link | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 2026-12-05 | 10:00 | Retry Co | Engineer | 1 | Sam | video | — | prep |",
    ]) {
      await writeFile(trackerPath, `${header}${row}\n${other}\n`);
      assert.equal((await syncKitToTracker({ ...kit })).rowNum, 7);
      const after = await readFile(trackerPath, "utf8");
      assert.match(after, /^\| 7 .*\| Applied \|/m);
      assert.ok(after.includes(other));
    }
  });
});

for (const existing of [true, false]) {
  test(`PATCH retries a partial save on a later day: ${existing ? "existing" : "new"} row, failed follow-up`, {
    skip: process.platform === "win32" || process.getuid?.() === 0 ? "requires POSIX write permissions" : false,
  }, async (t) => {
    const altRoot = await mkdtemp(join(tmpdir(), "career-ops-kit-partial-date-"));
    const savedEnv = { ...process.env };
    const trackerPath = join(altRoot, "data", "applications.md");
    const kitFile = join(altRoot, "data", "application-kits", "kit-partial-date.json");
    const followupsDir = join(altRoot, "followups");
    const kit = { ...initialKit, id: "kit-partial-date", company: "Partial Co" };
    process.env.CAREER_OPS_ROOT = altRoot;
    process.env.CAREER_OPS_BATCH_STATE = join(altRoot, "batch", "batch-state.tsv");
    process.env.CAREER_OPS_FOLLOWUPS = join(followupsDir, "follow-ups.md");
    delete process.env.CAREER_OPS_TRACKER;
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-18T12:00:00").getTime() });
    try {
      await mkdir(join(altRoot, "data", "application-kits"), { recursive: true });
      await writeFile(kitFile, JSON.stringify(kit));
      if (existing) {
        await writeFile(trackerPath, "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|------|---------|------|-------|--------|-----|--------|-------|-----|\n| 1 | 2026-11-01 | Partial Co | Engineer | 4/5 | Evaluated | ❌ | reports/001.md | | |\n");
      }
      await mkdir(followupsDir, { mode: 0o555 });

      const failed = await patch({ id: kit.id, coverLetter: "Edited letter." });
      assert.equal(failed.status, 500);
      assert.match((await failed.json()).error, /Save again to finish/);
      assert.deepEqual(JSON.parse(await readFile(kitFile, "utf8")), kit);
      const expectedRowDate = existing ? "2026-11-01" : "2026-11-18";
      assert.match(await readFile(trackerPath, "utf8"), new RegExp(`\\| 1 \\| ${expectedRowDate} \\| Partial Co \\| Engineer \\|.*\\| Applied \\|`));

      // The page still offers a retry; it must fail again until repair works.
      t.mock.timers.setTime(new Date("2026-11-20T12:00:00").getTime());
      assert.equal((await patch({ id: kit.id })).status, 500);
      assert.deepEqual(JSON.parse(await readFile(kitFile, "utf8")), kit);
      fs.chmodSync(followupsDir, 0o755);
      const repaired = await patch({ id: kit.id, coverLetter: "Edited letter." });
      assert.equal(repaired.status, 200);
      const stored = JSON.parse(await readFile(kitFile, "utf8"));
      assert.equal(applicationDate(stored.appliedAt), "2026-11-18");
      assert.equal(stored.trackerNum, 1);
      assert.equal(stored.coverLetter, "Edited letter.");
      const tracker = await readFile(trackerPath, "utf8");
      assert.match(tracker, new RegExp(`\\| 1 \\| ${expectedRowDate} \\| Partial Co \\|`));
      assert.equal(tracker.split("\n").filter((line) => line.includes("Partial Co")).length, 1);
      const ledger = await readFile(join(altRoot, "data", "status-log.tsv"), "utf8");
      assert.match(ledger, /^1\t2026-11-18\t.*\tApplied\tweb\t/m);
      assert.doesNotMatch(ledger, /2026-11-20/);
      assert.match(await readFile(process.env.CAREER_OPS_FOLLOWUPS, "utf8"), /next #1 2026-11-25 /);
    } finally {
      t.mock.timers.reset();
      fs.chmodSync(followupsDir, 0o755);
      for (const key of ["CAREER_OPS_ROOT", "CAREER_OPS_BATCH_STATE", "CAREER_OPS_FOLLOWUPS", "CAREER_OPS_TRACKER"]) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
      await rm(altRoot, { recursive: true, force: true });
    }
  });
}

test("date-recovery propagates non-ENOENT read errors from additions directory", {
  skip: process.platform === "win32" || process.getuid?.() === 0 ? "requires POSIX write permissions" : false,
}, async () => {
  const altRoot = await mkdtemp(join(tmpdir(), "career-ops-kit-read-err-"));
  const savedEnv = { ...process.env };
  const additionsDir = join(altRoot, "batch", "tracker-additions");
  process.env.CAREER_OPS_ROOT = altRoot;
  delete process.env.CAREER_OPS_TRACKER;
  try {
    await mkdir(additionsDir, { recursive: true });
    fs.chmodSync(additionsDir, 0o000);
    const kit = { id: "kit-read-err", company: "Err Co", role: "Engineer" };
    await assert.rejects(syncKitToTracker(kit), (err) => err.code === "EACCES" || err.code === "EPERM");
  } finally {
    try { fs.chmodSync(additionsDir, 0o755); } catch {}
    await rm(altRoot, { recursive: true, force: true });
    for (const key of ["CAREER_OPS_ROOT", "CAREER_OPS_TRACKER"]) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
});

// An unsaved marked row is a partial save, not a fresh application. Its row
// date can still be the evaluation date, and pending additions may be older.
async function markedPartialSave(t, ledger = "") {
  const altRoot = await mkdtemp(join(tmpdir(), "career-ops-kit-ledger-"));
  const keys = ["CAREER_OPS_ROOT", "CAREER_OPS_TRACKER", "CAREER_OPS_BATCH_STATE", "CAREER_OPS_FOLLOWUPS"];
  const savedEnv = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.CAREER_OPS_ROOT = altRoot;
  process.env.CAREER_OPS_BATCH_STATE = join(altRoot, "batch", "batch-state.tsv");
  process.env.CAREER_OPS_FOLLOWUPS = join(altRoot, "followups", "follow-ups.md");
  delete process.env.CAREER_OPS_TRACKER;
  const kit = { ...initialKit, id: "kit-ledger", company: "Ledger Co" };
  const kitFile = join(altRoot, "data", "application-kits", "kit-ledger.json");
  await mkdir(join(altRoot, "data", "application-kits"), { recursive: true });
  await writeFile(kitFile, JSON.stringify(kit));
  await writeFile(join(altRoot, "data", "applications.md"), "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|------|---------|------|-------|--------|-----|--------|-------|-----|\n| 1 | 2026-11-01 | Ledger Co | Engineer | 4/5 | Applied | | reports/001.md | Application kit: kit-ledger | |\n");
  await writeFile(join(altRoot, "data", "status-log.tsv"), ledger);
  t.after(async () => {
    t.mock.restoreAll();
    t.mock.timers.reset();
    for (const key of keys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await rm(altRoot, { recursive: true, force: true });
  });
  return { altRoot, kit, kitFile };
}

for (const [name, edits] of [
  ["corrected application date", "1\t2026-11-18\tEvaluated\tApplied\tcorrection\tcorrect date\n"],
  ["undo and reapplication", "1\t2026-11-11\tApplied\t-\tweb\tundo\n1\t2026-11-18\tEvaluated\tApplied\tweb\t\n"],
  ["later reapplication", "1\t2026-11-11\tApplied\tEvaluated\tweb\t\n1\t2026-11-18\tEvaluated\tapplied\tweb\t\n"],
]) {
  test(`partial-save ledger recovery respects ${name} and keeps failed repair unsaved`, {
    skip: process.platform === "win32" || process.getuid?.() === 0 ? "requires POSIX write permissions" : false,
  }, async (t) => {
    const ledger = `1\t2026-11-10\tEvaluated\tApplied\tweb\t\n${edits}`;
    const { altRoot, kit, kitFile } = await markedPartialSave(t, ledger);
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T12:00:00").getTime() });
    const followupsDir = join(altRoot, "followups");
    await mkdir(followupsDir, { mode: 0o555 });
    try {
      const failed = await patch({ id: kit.id });
      assert.equal(failed.status, 500);
      assert.match((await failed.json()).error, /Save again to finish/);
      assert.deepEqual(JSON.parse(await readFile(kitFile, "utf8")), kit);
      fs.chmodSync(followupsDir, 0o755);
      assert.equal((await patch({ id: kit.id })).status, 200);
      assert.equal(applicationDate(JSON.parse(await readFile(kitFile, "utf8")).appliedAt), "2026-11-18");
      assert.match(await readFile(process.env.CAREER_OPS_FOLLOWUPS, "utf8"), /next #1 2026-11-25 /);
      assert.equal(await readFile(join(altRoot, "data", "status-log.tsv"), "utf8"), ledger);
    } finally {
      fs.chmodSync(followupsDir, 0o755);
    }
  });
}

for (const where of ["waiting", "merged"]) {
  for (const [operation, code] of [["readdirSync", "EACCES"], ["readFileSync", "EACCES"], ["readdirSync", "ENOTDIR"], ["readFileSync", "EISDIR"]]) {
    test(`partial-save date recovery rejects ${where} ${operation} ${code}`, async (t) => {
      // The ledger is known, but the unreadable addition may carry an earlier
      // first-click date. Falling back to the ledger would silently lose it.
      const { altRoot, kit, kitFile } = await markedPartialSave(t, "1\t2026-11-18\tEvaluated\tApplied\tweb\t\n");
      const additionsDir = join(altRoot, "batch", "tracker-additions", ...(where === "merged" ? ["merged"] : []));
      await mkdir(additionsDir, { recursive: true });
      const addition = join(additionsDir, "pending.tsv");
      await writeFile(addition, "number\tdate\tcompany\trole\tscore\tstatus\tpdf\treport\tnotes\n1\t2026-11-17\tLedger Co\tEngineer\t4/5\tApplied\t\t[001](reports/001.md)\tApplication kit: kit-ledger\n");
      const target = operation === "readdirSync" ? additionsDir : addition;
      const original = fs[operation];
      t.mock.method(fs, operation, (file, ...args) => {
        if (String(file) === target) throw Object.assign(new Error(`unreadable addition: ${code}`), { code });
        return original(file, ...args);
      });
      const tracker = await readFile(join(altRoot, "data", "applications.md"), "utf8");
      await assert.rejects(syncKitToTracker(kit, kitFile), (error) => error.code === code);
      assert.equal(kit.appliedAt, null);
      assert.deepEqual(JSON.parse(await readFile(kitFile, "utf8")), kit);
      assert.equal(await readFile(join(altRoot, "data", "applications.md"), "utf8"), tracker);
    });
  }
}

test("date recovery does not query status-log when additions provide an application date, ignoring ledger read errors", async (t) => {
  const { altRoot, kit, kitFile } = await markedPartialSave(t, "");
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T12:00:00").getTime() });
  const additionsDir = join(altRoot, "batch", "tracker-additions", "merged");
  await mkdir(additionsDir, { recursive: true });
  await writeFile(
    join(additionsDir, "001-ledger-co-engineer.tsv"),
    `num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n1\t2026-11-12\tLedger Co\tEngineer\tEvaluated\t4/5\t❌\t[001](reports/001.md)\tApplied via Workspace; Application kit: ${kit.id}\n`
  );
  const statusLogPath = join(altRoot, "data", "status-log.tsv");
  await writeFile(statusLogPath, "INVALID_HEADER_LOG_CORRUPT");
  const originalRead = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (String(file) === statusLogPath) throw Object.assign(new Error("status log read error: EACCES"), { code: "EACCES" });
    return originalRead(file, ...args);
  });

  const res = await patch({ id: kit.id });
  assert.equal(res.status, 200);
  assert.equal(applicationDate(JSON.parse(await readFile(kitFile, "utf8")).appliedAt), "2026-11-12");
});

test("interrupted retry on pre-existing row without Applied ledger entry uses save day instead of evaluation date", async (t) => {
  const { altRoot, kit, kitFile } = await markedPartialSave(t, "");
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T12:00:00").getTime() });
  const appPath = join(altRoot, "data", "applications.md");
  const content = await readFile(appPath, "utf8");
  await writeFile(appPath, content.replace("2026-11-10", "2026-08-01"));

  const res = await patch({ id: kit.id });
  assert.equal(res.status, 200);
  assert.equal(applicationDate(JSON.parse(await readFile(kitFile, "utf8")).appliedAt), "2026-11-20");
});
