// persistEvaluation for a pasted job description (#7854): the report and the
// tracker addition are the canonical ones, the TSV url stays empty (there is no
// posting URL to key on), the `local:jds/…` reference goes in the notes where
// outcome.mjs looks for it, and the Inbox row it came from is checked off.
//
// Same fake child processes as report-persist.test.mjs: the real writer
// (persist-evaluation-report.mjs) runs in-process, nothing is spawned.
//
// Run (from web/):  node --test tests/lib/report-persist-local-jd.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { persistEvaluation } from "../../src/lib/report-persist.mjs";
import { writeEvaluationArtifacts } from "../../../persist-evaluation-report.mjs";
import { captureJd, pastedCaptureName } from "../../../capture-jd.mjs";
import { resolveTsvColumns } from "../../../tracker-parse.mjs";

function routerSpawn(routes) {
  const calls = [];
  const spawnFn = (execPath, args, opts) => {
    const call = { args, opts, stdin: "" };
    calls.push(call);
    const route = Object.entries(routes).find(([suffix]) => args[0].endsWith(suffix));
    if (!route) throw new Error(`no fake route for ${args[0]}`);
    const spec = typeof route[1] === "function" ? route[1](args, opts) : route[1];
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { write(chunk) { call.stdin += String(chunk); return true; }, end() {} };
    queueMicrotask(() => {
      let { stdout = "", stderr = "", exitCode = 0 } = spec;
      if (spec.onStdin) ({ stdout = "", stderr = "", exitCode = 0 } = spec.onStdin(call.stdin));
      if (stdout) child.stdout.emit("data", Buffer.from(stdout));
      if (stderr) child.stderr.emit("data", Buffer.from(stderr));
      child.emit("close", exitCode);
    });
    return child;
  };
  return { spawnFn, calls };
}

const writer = (_args, opts) => ({
  onStdin(raw) {
    const result = writeEvaluationArtifacts(opts.cwd, JSON.parse(raw));
    return result.ok ? { exitCode: 0, stdout: "{\"ok\":true}\n" } : { exitCode: 1, stderr: result.error };
  },
});

// The checkout is the code root, so the real pipeline lock guards the check-off.
// Scripts are still routed to the fakes above by their file name.
const coreRoot = fileURLToPath(new URL("../../../", import.meta.url));

const TEXT = "Fixture Labs seeks a platform engineer to build and maintain developer tooling. The role designs reliable shared services, leads incident reviews, documents operational procedures, and partners with product teams on safe delivery.";
const CAPTURE = { text: TEXT, company: "Fixture Labs", role: "Platform Engineer", date: "2026-11-20", pipeline: false, source: "pasted" };
const REF = `local:jds/${pastedCaptureName(CAPTURE)}`;
const REPORT = `# Evaluation: Fixture Labs — Platform Engineer

**URL:** (pasted)
**Verification:** not applicable (job description pasted by the user, no live posting)

## Machine Summary
\`\`\`yaml
company: "Fixture Labs"
role: "Platform Engineer"
score: 3.9
via: null
\`\`\`

## A) Role Summary
A role.`;

async function scratchRoot(pipelineText) {
  const root = mkdtempSync(join(tmpdir(), "co-persist-local-"));
  mkdirSync(join(root, "data"));
  if (pipelineText !== undefined) writeFileSync(join(root, "data", "pipeline.md"), pipelineText);
  const saved = await captureJd({ ...CAPTURE, dataRoot: root });
  assert.equal(saved.ok, true, saved.error);
  return root;
}

const routes = () => ({
  "reserve-report-num.mjs": (args) => (args.includes("--release") ? { exitCode: 0 } : { exitCode: 0, stdout: "041\n" }),
  "persist-evaluation-report.mjs": writer,
  "merge-tracker.mjs": { exitCode: 0 },
});

function addition(root) {
  const [header, row] = readFileSync(join(root, "batch", "tracker-additions", "041-fixture-labs.tsv"), "utf8").trimEnd().split("\n").map((l) => l.split("\t"));
  const { map } = resolveTsvColumns(header);
  return { header, fields: row, map };
}

test("a pasted JD's evaluation is saved with an empty url and the reference in the notes", async () => {
  const root = await scratchRoot("## Pending\n\n## Processed\n");
  const { spawnFn, calls } = routerSpawn(routes());
  try {
    const result = await persistEvaluation({ spawnFn, execPath: "node", root, coreRoot, markdown: REPORT, url: REF, today: "2026-11-20" });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.reportFile, "041-fixture-labs-2026-11-20.md");
    assert.equal(readFileSync(join(root, "reports", result.reportFile), "utf8"), REPORT);

    const { header, fields, map } = addition(root);
    assert.equal(header.includes("url"), false, "no url column: a file path is not a posting URL");
    assert.equal(fields[map.notes], `; JD: ${REF}`);
    // outcome.mjs finds the archived JD through exactly this pattern.
    assert.equal(fields[map.notes].match(/local:(jds\/[^\s|)]+)/)?.[1], REF.slice("local:".length));

    const payload = JSON.parse(calls.find((c) => basename(c.args[0]) === "persist-evaluation-report.mjs").stdin);
    assert.equal(payload.url, "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the Inbox row for the reference is checked off, and only that row", async () => {
  const pipeline = `## Pending\n- [ ] ${REF} | Fixture Labs | Platform Engineer\n- [ ] https://example.com/jobs/1 | Other | Role\n\n## Processed\n`;
  const root = await scratchRoot(pipeline);
  const { spawnFn } = routerSpawn(routes());
  try {
    const result = await persistEvaluation({ spawnFn, execPath: "node", root, coreRoot, markdown: REPORT, url: REF, today: "2026-11-20" });
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(result.warnings, []);
    assert.equal(readFileSync(join(root, "data", "pipeline.md"), "utf8"), pipeline.replace(`- [ ] ${REF}`, `- [x] ${REF}`));
    assert.equal(existsSync(join(root, "data", "pipeline.md.lock")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Evaluate with no Inbox row (pipeline: false) saves without a warning", async () => {
  const pipeline = "## Pending\n- [ ] https://example.com/jobs/1 | Other | Role\n\n## Processed\n";
  const root = await scratchRoot(pipeline);
  const { spawnFn } = routerSpawn(routes());
  try {
    const result = await persistEvaluation({ spawnFn, execPath: "node", root, coreRoot, markdown: REPORT, url: REF, today: "2026-11-20" });
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(result.warnings, []);
    assert.equal(readFileSync(join(root, "data", "pipeline.md"), "utf8"), pipeline);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a malformed local: input is never written into the notes", async () => {
  const root = await scratchRoot("## Pending\n\n## Processed\n");
  const { spawnFn } = routerSpawn(routes());
  try {
    const result = await persistEvaluation({ spawnFn, execPath: "node", root, coreRoot, markdown: REPORT + "\n\n## Job Description (archived verbatim)\n\n" + TEXT, url: "local:jds/../cv.md", today: "2026-11-20" });
    assert.equal(result.ok, true, result.error);
    const { fields, map } = addition(root);
    assert.doesNotMatch(fields[map.notes] ?? "", /local:/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
