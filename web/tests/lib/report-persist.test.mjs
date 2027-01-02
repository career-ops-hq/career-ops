// Tests for report-persist.mjs. spawnFn is a fake EventEmitter-based child
// process — no real reserve-report-num.mjs / merge-tracker.mjs is spawned.
//
// Run:  node --test tests/lib/report-persist.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync, mkdirSync, writeFileSync, unlinkSync, openSync, closeSync, fstatSync, lstatSync, linkSync, readdirSync, renameSync, chmodSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  evaluateRunOutcome,
  formatScore,
  parseReportMeta,
  reportSlug,
  trackerTsvLine,
  persistEvaluation,
} from "../../src/lib/report-persist.mjs";
import { writeEvaluationArtifacts } from "../../../persist-evaluation-report.mjs";
import { resolveTsvColumns, TSV_ADDITION_HEADER } from "../../../tracker-parse.mjs";
import { applyLineLabel } from "../../src/lib/report-sections.mjs";

// persistEvaluation reads the tracker itself, so a setting in the shell that
// runs these tests must not send it to another one.
for (const key of Object.keys(process.env)) if (key.startsWith("CAREER_OPS_")) delete process.env[key];

function fakeChild({ stdout = "", stderr = "", exitCode = 0, spawnError = null, onStdin = null } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  let stdinBuf = "";
  child.stdin = {
    write(chunk) {
      stdinBuf += typeof chunk === "string" ? chunk : chunk.toString();
      return true;
    },
    end() {},
  };
  queueMicrotask(() => {
    if (spawnError) {
      child.emit("error", spawnError);
      return;
    }
    let out = stdout;
    let err = stderr;
    let code = exitCode;
    if (onStdin) {
      try {
        const produced = onStdin(stdinBuf) || {};
        if (produced.stdout != null) out = produced.stdout;
        if (produced.stderr != null) err = produced.stderr;
        if (produced.exitCode != null) code = produced.exitCode;
      } catch (e) {
        out = "";
        err = e instanceof Error ? e.message : String(e);
        code = 1;
      }
    }
    if (out) child.stdout.emit("data", Buffer.from(out));
    if (err) child.stderr.emit("data", Buffer.from(err));
    child.emit("close", code);
  });
  return child;
}

function makeRouterSpawn(routes) {
  const calls = [];
  const spawnFn = (execPath, args, opts) => {
    const call = { execPath, args, opts, stdin: "" };
    calls.push(call);
    const scriptPath = args[0];
    const route = Object.entries(routes).find(([suffix]) => scriptPath.endsWith(suffix));
    if (!route) throw new Error(`no fake route for ${scriptPath}`);
    const spec = typeof route[1] === "function" ? route[1](args, opts) : route[1];
    const child = fakeChild(spec);
    const write = child.stdin.write.bind(child.stdin);
    child.stdin.write = (chunk) => {
      call.stdin += typeof chunk === "string" ? chunk : chunk.toString();
      return write(chunk);
    };
    return child;
  };
  return { spawnFn, calls };
}

// A fake merge that took every pending addition. merge-tracker.mjs moves each
// addition it merged to merged/ and leaves one it skipped where it was, and
// persistEvaluation reads that to decide whether the inbox item is done.
function mergedAll(_args, opts) {
  const dir = join(opts.cwd, "batch", "tracker-additions");
  if (existsSync(dir)) {
    mkdirSync(join(dir, "merged"), { recursive: true });
    for (const f of readdirSync(dir)) {
      if (f.endsWith(".tsv")) renameSync(join(dir, f), join(dir, "merged", f));
    }
  }
  return { exitCode: 0 };
}

function writerSpec(fsImpl) {
  return (_args, opts) => ({
    onStdin(raw) {
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        return { exitCode: 1, stderr: "stdin is not JSON" };
      }
      const result = writeEvaluationArtifacts(opts.cwd, payload, fsImpl);
      if (!result.ok) return { exitCode: 1, stderr: result.error };
      return { exitCode: 0, stdout: "{\"ok\":true}\n" };
    },
  });
}

const REPORT = `# Evaluation: Acme AI — Senior Engineer

## Machine Summary
\`\`\`yaml
company: "Acme AI"
role: "Senior Engineer"
score: 4.2
via: null
\`\`\`

## A) Role Summary
A role.`;

test("evaluateRunOutcome: missing envelope fails closed", () => {
  const outcome = evaluateRunOutcome({
    envelope: { ok: false, error: "The agent emitted no <<report-md>> envelope, so there is no report to save." },
    noOutputMessage: null,
    sawError: false,
    cleanExit: true,
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /didn't produce a report, so it isn't in your tracker/);
  assert.doesNotMatch(outcome.message, /re-run it to verify/);
  // Point at what the person can see on the job page, not at a "run log" that has no control there.
  assert.match(outcome.message, /steps listed above and the Output section below/);
  // A cause the person can act on, and no claim that a re-run cannot help once the text is supplied.
  assert.match(outcome.message, /paste the job text or give the employer's link/);
  assert.doesNotMatch(outcome.message, /Re-running won't help/);
  // Internal envelope wording stays out of the screen text.
  assert.doesNotMatch(outcome.message, /<<report-md>>|envelope/);
});

test("evaluateRunOutcome: a malformed envelope on a clean exit still asks for a re-run", () => {
  for (const error of [
    "The <<report-md>> envelope was never closed — the report output is incomplete.",
    "Found 2 <<report-md>> envelopes; refusing to guess which is the real report.",
    "The report has no Machine Summary — the tracker row cannot be built from it.",
  ]) {
    const outcome = evaluateRunOutcome({ envelope: { ok: false, error }, noOutputMessage: null, sawError: false, cleanExit: true });
    assert.equal(outcome.ok, false);
    assert.match(outcome.message, /re-run it to verify/);
    assert.doesNotMatch(outcome.message, /agent's reason/);
  }
});

test("evaluateRunOutcome: a crashed run still asks for a re-run", () => {
  const outcome = evaluateRunOutcome({
    envelope: { ok: false, error: "The <<report-md>> envelope was never closed." },
    noOutputMessage: null,
    sawError: false,
    cleanExit: false,
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /re-run it to verify/);
});

test("evaluateRunOutcome: clean envelope is ok", () => {
  const outcome = evaluateRunOutcome({
    envelope: { ok: true, markdown: REPORT },
    noOutputMessage: null,
    sawError: false,
    cleanExit: true,
  });
  assert.equal(outcome.ok, true);
});

test("formatScore: normalizes to X.X/5", () => {
  assert.equal(formatScore("4.2"), "4.2/5");
  assert.equal(formatScore("4.2/5"), "4.2/5");
  assert.equal(formatScore("4"), "4.0/5");
  assert.equal(formatScore("4/5"), "4.0/5");
  assert.equal(formatScore("nope"), null);
  assert.equal(formatScore("9"), null);
  assert.equal(formatScore("9/5"), null);
  assert.equal(formatScore("4/10"), null);
  assert.equal(formatScore(""), null);
  assert.equal(formatScore(null), null);
});

test("formatScore: 3.95 is not stored as 4.0/5 or called Recommended", () => {
  assert.equal(formatScore("3.95"), "3.9/5");
  assert.equal(formatScore("3.95/5"), "3.9/5");
  assert.equal(applyLineLabel(formatScore("3.95")), "Below the apply line");
  assert.equal(applyLineLabel(3.95), "Below the apply line");
  assert.equal(formatScore("4"), "4.0/5");
  assert.equal(applyLineLabel(formatScore("4")), "Recommended");
  const meta = parseReportMeta(`# Evaluation: Fixture Co -- Analyst

## Machine Summary
\`\`\`yaml
company: Fixture Co
role: Analyst
score: 3.95
\`\`\`
`);
  assert.equal(meta.ok, true);
  assert.equal(meta.score, "3.9/5");
  assert.equal(applyLineLabel(meta.score), "Below the apply line");
});

test("parseReportMeta: Machine Summary wins; title is fallback", () => {
  const meta = parseReportMeta(REPORT);
  assert.equal(meta.ok, true);
  assert.equal(meta.company, "Acme AI");
  assert.equal(meta.role, "Senior Engineer");
  assert.equal(meta.score, "4.2/5");
  assert.equal(meta.via, null);
});

test("parseReportMeta: title fallback when YAML omits company/role", () => {
  const md = `# Evaluation: Globex -- Analyst

## Machine Summary
\`\`\`yaml
score: 3.5
\`\`\`
`;
  const meta = parseReportMeta(md);
  assert.equal(meta.ok, true);
  assert.equal(meta.company, "Globex");
  assert.equal(meta.role, "Analyst");
  assert.equal(meta.score, "3.5/5");
});

test("parseReportMeta: missing score fails", () => {
  const md = `# Evaluation: Acme — Role

## Machine Summary
\`\`\`yaml
company: Acme
role: Role
\`\`\`
`;
  const meta = parseReportMeta(md);
  assert.equal(meta.ok, false);
  assert.match(meta.error, /score/i);
});

test("parseReportMeta: tab in company fails closed", () => {
  const md = REPORT.replace('company: "Acme AI"', 'company: "Acme\tInjected"');
  const meta = parseReportMeta(md);
  assert.equal(meta.ok, false);
  assert.match(meta.error, /tab or newline in company/i);
});

test("parseReportMeta: tab in via fails closed", () => {
  const md = REPORT.replace("via: null", 'via: "Hays\tExtra"');
  const meta = parseReportMeta(md);
  assert.equal(meta.ok, false);
  assert.match(meta.error, /tab or newline in via/i);
});

test("reportSlug: confidential marker for unknown employer", () => {
  assert.equal(reportSlug("Acme AI", null), "acme-ai");
  assert.equal(reportSlug("?", null), "confidential");
  assert.equal(reportSlug("?", "Hays"), "confidential-hays");
  assert.equal(reportSlug("???", null), "company");
});

function headedRows(text) {
  const lines = text.replace(/\n$/, "").split("\n");
  assert.equal(lines.length, 2, "a tracker addition is a header row and one data row");
  return { header: lines[0].split("\t"), fields: lines[1].split("\t") };
}

test("trackerTsvLine: header names sit on the same cells merge-tracker reads", () => {
  const row = {
    num: "035", today: "2026-08-04", company: "Acme", role: "Eng",
    score: "4.2/5", reportFile: "035-acme-2026-08-04.md", notes: "; posted: 2026-08-01",
    via: "Hays", url: "https://acme.com/jobs/7",
  };
  const { header, fields } = headedRows(trackerTsvLine(row));
  assert.equal(header.slice(0, 9).join("\t"), TSV_ADDITION_HEADER);
  assert.deepEqual(header.slice(9), ["via", "url"]);
  assert.equal(header.length, fields.length);
  const { map, missing, unknown } = resolveTsvColumns(header);
  assert.deepEqual(missing, []);
  assert.deepEqual(unknown, []);
  assert.equal(fields[map.num], "035");
  assert.equal(fields[map.status], "Evaluated");
  assert.equal(fields[map.score], "4.2/5");
  assert.equal(fields[map.report], "[035](reports/035-acme-2026-08-04.md)");
  assert.equal(fields[map.notes], "; posted: 2026-08-01");
  assert.equal(fields[map.via], "Hays");
  assert.equal(fields[map.url], "https://acme.com/jobs/7");

  const noVia = headedRows(trackerTsvLine({ ...row, via: null }));
  assert.equal(noVia.header.join("\t"), `${TSV_ADDITION_HEADER}\turl`);
  assert.equal(noVia.fields[noVia.header.indexOf("url")], "https://acme.com/jobs/7");
  assert.equal(noVia.header.includes("via"), false);
});

test("persistEvaluation: writes report + TSV, reserves, merges, releases", async () => {
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-"));
  mkdirSync(join(root, "data"));
  const pipeline = `## Pending
- [ ] https://acme.com/jobs/7 | Acme | Engineer
- [ ] https://acme.com/jobs/8 | Acme | Engineer
`;
  writeFileSync(join(root, "data", "pipeline.md"), pipeline);
  writeFileSync(join(root, "pipeline-lock.mjs"), `export { withPipelineLock } from ${JSON.stringify(new URL("../../../pipeline-lock.mjs", import.meta.url).href)};\n`);
  const { spawnFn, calls } = makeRouterSpawn({
    "reserve-report-num.mjs": (args) => args.includes("--release")
      ? { exitCode: 0 }
      : { exitCode: 0, stdout: "035\n" },
    "persist-evaluation-report.mjs": writerSpec(),
    "merge-tracker.mjs": mergedAll,
  });

  try {
    const result = await persistEvaluation({
      spawnFn, execPath: "node", root, markdown: REPORT,
      url: "https://acme.com/jobs/7", today: "2026-08-04", postedAt: "2026-08-01",
    });
    assert.equal(result.ok, true);
    assert.equal(result.num, "035");
    assert.equal(result.reportFile, "035-acme-ai-2026-08-04.md");
    assert.deepEqual(result.warnings, []);
    assert.equal(readFileSync(join(root, "data", "pipeline.md"), "utf8"), pipeline.replace("- [ ] https://acme.com/jobs/7", "- [x] https://acme.com/jobs/7"));
    assert.equal(existsSync(join(root, "data", "pipeline.md.lock")), false);

    const reportPath = join(root, "reports", "035-acme-ai-2026-08-04.md");
    const tsvPath = join(root, "batch", "tracker-additions", "merged", "035-acme-ai.tsv");
    assert.equal(readFileSync(reportPath, "utf8"), REPORT);
    const { header, fields } = headedRows(readFileSync(tsvPath, "utf8"));
    const { map, missing } = resolveTsvColumns(header);
    assert.deepEqual(missing, []);
    assert.equal(fields[map.company], "Acme AI");
    assert.equal(fields[map.status], "Evaluated");
    assert.equal(fields[map.notes], "; posted: 2026-08-01");
    assert.equal(fields[map.url], "https://acme.com/jobs/7");

    const scripts = calls.map((c) => basename(c.args[0]) + (c.args.includes("--release") ? " --release" : ""));
    assert.deepEqual(scripts, [
      "reserve-report-num.mjs",
      "persist-evaluation-report.mjs",
      "merge-tracker.mjs",
      "reserve-report-num.mjs --release",
    ]);
    const writer = calls.find((c) => basename(c.args[0]) === "persist-evaluation-report.mjs");
    const payload = JSON.parse(writer.stdin);
    assert.equal(payload.company, "Acme AI");
    assert.equal(payload.reportFile, "035-acme-ai-2026-08-04.md");
    assert.equal(payload.url, "https://acme.com/jobs/7");
    assert.ok(calls.every((c) => c.opts.cwd === root));
    // No core script inherits the server's console: a stale one kills the
    // child at DLL init on Windows with no output at all (#3809).
    assert.ok(calls.every((c) => c.opts.windowsHide === true), "every persist step launches with windowsHide");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("persistEvaluation: an addition merge-tracker skipped leaves the inbox item open", async () => {
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-skipped-"));
  mkdirSync(join(root, "data"));
  const pipeline = "## Pending\n- [ ] https://acme.com/jobs/7 | Acme | Engineer\n";
  writeFileSync(join(root, "data", "pipeline.md"), pipeline);
  writeFileSync(join(root, "pipeline-lock.mjs"), `export { withPipelineLock } from ${JSON.stringify(new URL("../../../pipeline-lock.mjs", import.meta.url).href)};\n`);
  const skipWarning = "⚠️  1 skipped addition(s) left in batch/tracker-additions for a re-run: 035-acme-ai.tsv";
  const { spawnFn, calls } = makeRouterSpawn({
    "reserve-report-num.mjs": (args) => args.includes("--release")
      ? { exitCode: 0 }
      : { exitCode: 0, stdout: "035\n" },
    "persist-evaluation-report.mjs": writerSpec(),
    // Exit 0, file left in place: what merge-tracker.mjs does with an
    // addition it will not merge.
    "merge-tracker.mjs": { exitCode: 0, stderr: skipWarning },
  });

  try {
    const result = await persistEvaluation({
      spawnFn, execPath: "node", root, markdown: REPORT,
      url: "https://acme.com/jobs/7", today: "2026-08-04",
    });
    assert.equal(result.ok, true, "the report was saved, so the save is not a failure");
    assert.equal(result.num, "035");
    assert.equal(result.warnings[0], skipWarning);
    assert.match(result.warnings[1], /Report 035 was saved, but merge-tracker\.mjs did not add it to the tracker/);
    assert.match(result.warnings[1], /035-acme-ai\.tsv is still waiting/);
    assert.match(result.warnings[1], /inbox item was left open/);
    assert.equal(result.warnings.length, 2);
    assert.equal(readFileSync(join(root, "data", "pipeline.md"), "utf8"), pipeline, "the discovery stays pending");
    assert.ok(existsSync(join(root, "batch", "tracker-additions", "035-acme-ai.tsv")));
    assert.ok(calls.some((c) => c.args.includes("--release")), "the number is still released");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("persistEvaluation: with the real merge-tracker, a refused addition leaves the inbox item open", { timeout: 30_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-refused-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const coreRoot = fileURLToPath(new URL("../../../", import.meta.url));
  mkdirSync(join(root, "data"));
  mkdirSync(join(root, "batch"));
  const pipeline = "## Pending\n- [ ] https://acme.com/jobs/7 | Acme | Engineer\n";
  writeFileSync(join(root, "data", "pipeline.md"), pipeline);
  // batch-state.tsv records report 035 as failed, so merge-tracker.mjs refuses
  // the addition that carries it, keeps the file, and exits 0. The real
  // allocator never hands out such a number; the fake one below does, because
  // this is the one refusal that a well-formed web addition can reach. It
  // stands in for any addition merge-tracker keeps.
  const batchState = join(root, "batch", "batch-state.tsv");
  writeFileSync(batchState, "id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n"
    + "1\thttps://acme.com/jobs/7\tfailed\t2026-08-04T00:00:00Z\t2026-08-04T00:01:00Z\t035\t-\tno JD\t0\n");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CAREER_OPS_")));
  env.CAREER_OPS_ROOT = root;
  env.CAREER_OPS_BATCH_STATE = batchState;
  const fakes = makeRouterSpawn({
    "reserve-report-num.mjs": (args) => args.includes("--release")
      ? { exitCode: 0 }
      : { exitCode: 0, stdout: "035\n" },
    "persist-evaluation-report.mjs": writerSpec(),
  });
  const spawnFn = (command, args, opts) => basename(args[0]) === "merge-tracker.mjs"
    ? spawn(process.execPath, args, { ...opts, env })
    : fakes.spawnFn(command, args, opts);

  const result = await persistEvaluation({
    spawnFn, execPath: "node", root, coreRoot, markdown: REPORT,
    url: "https://acme.com/jobs/7", today: "2026-08-04",
  });
  assert.equal(result.ok, true, result.error);
  assert.ok(result.warnings.some((w) => /marked "failed" in batch-state\.tsv/.test(w)), result.warnings.join("\n"));
  assert.ok(result.warnings.some((w) => /inbox item was left open/.test(w)), result.warnings.join("\n"));
  assert.equal(readFileSync(join(root, "data", "pipeline.md"), "utf8"), pipeline);
  assert.ok(existsSync(join(root, "batch", "tracker-additions", "035-acme-ai.tsv")));
});

for (const secondRole of ["Staff Analyst", "Senior Engineer"]) {
  test("overlapping evaluations retain their own report when the second role is " + secondRole, { timeout: 30_000 }, async (t) => {
    const root = mkdtempSync(join(tmpdir(), "co-evalpersist-overlap-"));
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    const coreRoot = fileURLToPath(new URL("../../../", import.meta.url));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CAREER_OPS_")));
    env.CAREER_OPS_ROOT = root;
    const rows = [
      { role: "Senior Engineer", url: "https://acme.example/jobs/7" },
      { role: secondRole, url: "https://acme.example/jobs/8" },
    ];
    const reports = await Promise.all(rows.map(({ role, url }) => {
      const markdown = REPORT.replaceAll("Senior Engineer", role).replace(
        /^(# Evaluation: .+)$/m, `$1\n\n**URL:** ${url}`,
      );
      return persistEvaluation({
        spawnFn: (command, args, opts) => spawn(command, args, { ...opts, env }),
        execPath: process.execPath, root, coreRoot, markdown, url, today: "2026-08-04",
      });
    }));
    for (const [index, result] of reports.entries()) {
      assert.equal(result.ok, true, result.error);
      assert.ok(result.reportFile.startsWith(`${result.num}-`));
      const saved = readFileSync(join(root, "reports", result.reportFile), "utf8");
      assert.ok(saved.includes(rows[index].role));
      assert.ok(saved.includes(`**URL:** ${rows[index].url}`));
      assert.ok(!saved.includes(rows[1 - index].url));
    }
    assert.notEqual(reports[0].num, reports[1].num);
  });
}

test("persistEvaluation: with a separate checkout, every step runs from it with the data root as cwd", async () => {
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-data-"));
  const coreRoot = mkdtempSync(join(tmpdir(), "co-evalpersist-code-"));
  writeFileSync(join(coreRoot, "pipeline-lock.mjs"), `export { withPipelineLock } from ${JSON.stringify(new URL("../../../pipeline-lock.mjs", import.meta.url).href)};\n`);
  const { spawnFn, calls } = makeRouterSpawn({
    "reserve-report-num.mjs": (args) => args.includes("--release")
      ? { exitCode: 0 }
      : { exitCode: 0, stdout: "035\n" },
    "persist-evaluation-report.mjs": writerSpec(),
    "merge-tracker.mjs": { exitCode: 0 },
  });

  try {
    const result = await persistEvaluation({
      spawnFn, execPath: "node", root, coreRoot, markdown: REPORT,
      url: "https://acme.com/jobs/7", today: "2026-08-04",
    });
    assert.equal(result.ok, true);
    const writer = calls.find((c) => basename(c.args[0]) === "persist-evaluation-report.mjs");
    assert.equal(writer.args[0], join(coreRoot, "persist-evaluation-report.mjs"));
    // Every step runs from the data root, so the writer and merge-tracker.mjs
    // resolve the additions folder (and any relative override of it) alike.
    assert.ok(calls.every((c) => c.opts.cwd === root), "every persist step runs with the data root as cwd");
    assert.ok(calls.every((c) => c.args[0].startsWith(coreRoot)), "every persist script comes from the checkout");
    assert.ok(existsSync(join(root, "reports", "035-acme-ai-2026-08-04.md")));
    assert.ok(existsSync(join(root, "batch", "tracker-additions", "035-acme-ai.tsv")));
    assert.equal(existsSync(join(coreRoot, "reports")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(coreRoot, { recursive: true, force: true });
  }
});

test("persistEvaluation: a focused selection is recorded in the report and tracker notes", async () => {
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-focused-"));
  const { spawnFn } = makeRouterSpawn({
    "reserve-report-num.mjs": (args) => args.includes("--release") ? { exitCode: 0 } : { exitCode: 0, stdout: "035\n" },
    "persist-evaluation-report.mjs": writerSpec(),
    "merge-tracker.mjs": { exitCode: 0 },
  });
  try {
    const archive = "\n## Job Description (archived verbatim)\n**Evaluation scope:** This is literal posting text.\n";
    const markdown = REPORT.replace("\n\n", "\n\n**Evaluation scope:** Focused — interview.\n\n") + archive;
    const result = await persistEvaluation({ spawnFn, execPath: "node", root, markdown, url: "https://jobs.example.test/7", today: "2026-10-25", evaluationSections: ["summary"] });
    assert.equal(result.ok, true);
    const saved = readFileSync(join(root, "reports", result.reportFile), "utf8");
    assert.match(saved, /\*\*Evaluation scope:\*\* Focused — summary\./);
    assert.equal((saved.match(/\*\*Evaluation scope:/g) || []).length, 2);
    assert.ok(!saved.includes("Focused — interview"));
    assert.ok(saved.includes(archive));
    assert.match(readFileSync(join(root, "batch", "tracker-additions", "035-acme-ai.tsv"), "utf8"), /Focused evaluation: summary/);
    const refused = await persistEvaluation({ spawnFn: () => assert.fail("invalid selections must not reserve a report"), execPath: "node", root, markdown: REPORT, url: "https://jobs.example.test/7", today: "2026-10-25", evaluationSections: ["unknown"] });
    assert.equal(refused.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("persistEvaluation: tab in company does not reserve or write a TSV", async () => {
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-"));
  const { spawnFn, calls } = makeRouterSpawn({
    "reserve-report-num.mjs": { exitCode: 0, stdout: "035\n" },
    "merge-tracker.mjs": { exitCode: 0 },
  });
  const hostile = REPORT.replace('company: "Acme AI"', 'company: "Acme\tInjected"');
  try {
    const result = await persistEvaluation({
      spawnFn, execPath: "node", root, markdown: hostile,
      url: "https://acme.com/jobs/7", today: "2026-08-04",
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /tab or newline/i);
    assert.equal(calls.length, 0);
    assert.equal(existsSync(join(root, "reports")), false);
    assert.equal(existsSync(join(root, "batch", "tracker-additions")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("persistEvaluation: reserve failure does not write files", async () => {
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-"));
  const { spawnFn } = makeRouterSpawn({
    "reserve-report-num.mjs": { exitCode: 1, stderr: "lock timeout" },
  });
  try {
    const result = await persistEvaluation({
      spawnFn, execPath: "node", root, markdown: REPORT,
      url: "https://acme.com/jobs/7", today: "2026-08-04",
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /lock timeout/);
    assert.equal(existsSync(join(root, "reports")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("persistEvaluation: merge failure still releases the sentinel", async () => {
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-"));
  mkdirSync(join(root, "data"));
  const pipeline = "## Pending\n- [ ] https://acme.com/jobs/7 | Acme | Engineer\n";
  writeFileSync(join(root, "data", "pipeline.md"), pipeline);
  const { spawnFn, calls } = makeRouterSpawn({
    "reserve-report-num.mjs": (args) => args.includes("--release")
      ? { exitCode: 0 }
      : { exitCode: 0, stdout: "036\n" },
    "persist-evaluation-report.mjs": writerSpec(),
    "merge-tracker.mjs": { exitCode: 1, stderr: "status not canonical" },
  });
  try {
    const result = await persistEvaluation({
      spawnFn, execPath: "node", root, markdown: REPORT,
      url: "https://acme.com/jobs/7", today: "2026-08-04",
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /merge-tracker/);
    assert.equal(readFileSync(join(root, "data", "pipeline.md"), "utf8"), pipeline, "an unsuccessful save must leave the discovery pending");
    assert.ok(calls.some((c) => c.args.includes("--release")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("persistEvaluation: a failed release after a saved report is not success", async () => {
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-"));
  const { spawnFn } = makeRouterSpawn({
    "reserve-report-num.mjs": (args) => args.includes("--release")
      ? { exitCode: 1, stderr: "sentinel stuck" }
      : { exitCode: 0, stdout: "035\n" },
    "persist-evaluation-report.mjs": writerSpec(),
    "merge-tracker.mjs": { exitCode: 0 },
  });
  try {
    const result = await persistEvaluation({
      spawnFn, execPath: "node", root, markdown: REPORT,
      url: "https://acme.com/jobs/7", today: "2026-08-04",
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /saved but the sentinel was not released/i);
    assert.match(result.error, /sentinel stuck/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("persistEvaluation: merge failure and release failure are both reported", async () => {
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-"));
  const { spawnFn } = makeRouterSpawn({
    "reserve-report-num.mjs": (args) => args.includes("--release")
      ? { exitCode: 1, stderr: "sentinel stuck" }
      : { exitCode: 0, stdout: "036\n" },
    "persist-evaluation-report.mjs": writerSpec(),
    "merge-tracker.mjs": { exitCode: 1, stderr: "status not canonical" },
  });
  try {
    const result = await persistEvaluation({
      spawnFn, execPath: "node", root, markdown: REPORT,
      url: "https://acme.com/jobs/7", today: "2026-08-04",
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /merge-tracker/);
    assert.match(result.error, /sentinel stuck/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("persistEvaluation: a tab in the posting URL releases the number and writes nothing", async () => {
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-"));
  const { spawnFn, calls } = makeRouterSpawn({
    "reserve-report-num.mjs": (args) => args.includes("--release")
      ? { exitCode: 0 }
      : { exitCode: 0, stdout: "037\n" },
    "merge-tracker.mjs": { exitCode: 0 },
  });
  try {
    const result = await persistEvaluation({
      spawnFn, execPath: "node", root, markdown: REPORT,
      url: "https://evil.com/\tmore", today: "2026-08-04",
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /tab or newline/i);
    assert.equal(existsSync(join(root, "reports")), false);
    assert.equal(existsSync(join(root, "batch", "tracker-additions")), false);
    assert.ok(calls.some((c) => c.args.includes("--release")));
    assert.equal(calls.some((c) => basename(c.args[0]) === "merge-tracker.mjs"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("persistEvaluation: a failed addition write removes the new report and releases", async () => {
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-"));
  const reportPath = join(root, "reports", "035-acme-ai-2026-08-04.md");
  const fsImpl = {
    mkdirSync,
    mkdtempSync,
    linkSync,
    rmSync,
    closeSync,
    fstatSync,
    lstatSync,
    unlinkSync,
    writeFileSync,
    openSync(file, flags) {
      if (String(file).endsWith(".tsv")) {
        const err = new Error("tracker additions dir is not writable");
        err.code = "EACCES";
        throw err;
      }
      return openSync(file, flags);
    },
  };
  const { spawnFn, calls } = makeRouterSpawn({
    "reserve-report-num.mjs": (args) => args.includes("--release")
      ? { exitCode: 0 }
      : { exitCode: 0, stdout: "035\n" },
    "persist-evaluation-report.mjs": writerSpec(fsImpl),
    "merge-tracker.mjs": { exitCode: 0 },
  });
  try {
    const result = await persistEvaluation({
      spawnFn, execPath: "node", root, markdown: REPORT,
      url: "https://acme.com/jobs/7", today: "2026-08-04",
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /not writable/);
    assert.equal(existsSync(reportPath), false);
    assert.ok(calls.some((c) => c.args.includes("--release")));
    assert.equal(calls.some((c) => basename(c.args[0]) === "merge-tracker.mjs"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("persistEvaluation: refuses a non-ISO today rather than joining it into a path", async () => {
  const { spawnFn } = makeRouterSpawn({});
  const result = await persistEvaluation({
    spawnFn, execPath: "node", root: "/tmp", markdown: REPORT,
    url: "https://acme.com/jobs/7", today: "../etc",
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /Invalid evaluation date/);
});

// A save stopped between writing its report and the merge: the app was closed,
// or the merge failed. The report and its addition are on disk, with no row.
function interruptedSave(t, { url = "https://acme.com/jobs/7", pipeline = "", ...first } = {}) {
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-interrupted-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const coreRoot = fileURLToPath(new URL("../../../", import.meta.url));
  mkdirSync(join(root, "data"));
  if (pipeline) writeFileSync(join(root, "data", "pipeline.md"), pipeline);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CAREER_OPS_")));
  env.CAREER_OPS_ROOT = root;
  env.CAREER_OPS_BATCH_STATE = join(root, "batch", "batch-state.tsv");
  // Every script is the real one, except the ones a test names.
  const save = ({ merge = null, reserve = null, ...args } = {}) => {
    const fakeFor = (argv) => ({
      "merge-tracker.mjs": merge,
      "reserve-report-num.mjs": argv.length === 1 && reserve,
    })[basename(argv[0])];
    return persistEvaluation({
      spawnFn: (command, argv, opts) => fakeFor(argv)
        ? makeRouterSpawn({ [basename(argv[0])]: fakeFor(argv) }).spawnFn(command, argv, opts)
        : spawn(command, argv, { ...opts, env: { ...process.env, ...env } }),
      execPath: process.execPath, root, coreRoot, markdown: REPORT, url, today: "2026-08-04", ...args,
    });
  };
  const list = (dir, ext) => existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((f) => f.endsWith(ext)).sort() : [];
  return {
    root,
    save,
    mergeForReal: () => {
      const { status, stdout, stderr } = spawnSync(process.execPath, [join(coreRoot, "merge-tracker.mjs")], { cwd: root, env: { ...process.env, ...env }, encoding: "utf8" });
      return { exitCode: status, stdout, stderr };
    },
    stop: (args = {}) => save({ ...first, ...args, merge: () => ({ exitCode: 1, stderr: "stopped" }) }),
    reports: () => list("reports", ".md"),
    waiting: () => list(join("batch", "tracker-additions"), ".tsv"),
    rows: () => existsSync(join(root, "data", "applications.md"))
      ? readFileSync(join(root, "data", "applications.md"), "utf8").split("\n").filter((line) => /^\| \d/.test(line))
      : [],
  };
}

const AGAIN = REPORT.replace("score: 4.2", "score: 3.1").replace("A role.", "The second text.");

test("persistEvaluation: evaluating again finishes an interrupted save", { timeout: 60_000 }, async (t) => {
  const pipeline = "## Pending\n- [ ] https://acme.com/jobs/7 | Acme | Engineer\n";
  const run = interruptedSave(t, { pipeline });
  const first = await run.stop({ postedAt: "2026-08-01" });
  assert.equal(first.ok, false);
  assert.deepEqual(run.reports(), ["001-acme-ai-2026-08-04.md"]);
  assert.deepEqual(run.waiting(), ["001-acme-ai.tsv"]);
  assert.deepEqual(run.rows(), []);

  // A day later, with another score and without the posting date.
  const again = await run.save({ markdown: AGAIN, today: "2026-08-05" });
  assert.equal(again.ok, true, again.error);
  assert.equal(again.num, "001");
  assert.equal(again.reportFile, "001-acme-ai-2026-08-04.md");
  assert.match(again.warnings.join("\n"), /report 001 \(2026-08-04, 4\.2\/5\).*this run's report was not saved/is);
  assert.equal(again.verdict, "VERDICT: 4.2/5 — Earlier evaluation kept, report 001");
  assert.deepEqual(run.reports(), ["001-acme-ai-2026-08-04.md"]);
  assert.equal(readFileSync(join(run.root, "reports", again.reportFile), "utf8"), REPORT, "the first text is kept");
  assert.deepEqual(run.waiting(), []);
  const [row, ...others] = run.rows();
  assert.deepEqual(others, []);
  assert.match(row, /\| 4\.2\/5 \|/);
  assert.match(row, /001-acme-ai-2026-08-04\.md/);
  assert.doesNotMatch(row, /Re-eval/);
  assert.equal(readFileSync(join(run.root, "data", "pipeline.md"), "utf8"), pipeline.replace("[ ]", "[x]"));

  // The save is finished, so the next evaluation is a re-evaluation as before.
  const third = await run.save({ markdown: AGAIN, today: "2026-08-05" });
  assert.equal(third.verdict, undefined);
  assert.equal(third.num, "002");
  assert.match(run.rows()[0], /\| 3\.1\/5 \|.*Re-eval/);
});

test("persistEvaluation: an interrupted save is finished in the tracker CAREER_OPS_TRACKER names", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  const tracker = join(run.root, "elsewhere.md");
  process.env.CAREER_OPS_TRACKER = tracker;
  t.after(() => { delete process.env.CAREER_OPS_TRACKER; });
  await run.stop();
  const again = await run.save({ markdown: AGAIN });
  assert.equal(again.num, "001", again.error);
  assert.match(readFileSync(tracker, "utf8"), /001-acme-ai-2026-08-04\.md/);
  assert.deepEqual(run.rows(), []);
});

test("persistEvaluation: an interrupted save of a pasted job description is finished too", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t, { url: "local:jds/2026-08-04_acme-ai_engineer_0123456789abcdef.md" });
  await run.stop();
  const again = await run.save({ markdown: AGAIN });
  assert.equal(again.num, "001", again.error);
  assert.deepEqual(run.reports(), ["001-acme-ai-2026-08-04.md"]);
  assert.equal(run.rows().length, 1);

  // Another pasted job at the same company is its own evaluation.
  await run.stop();
  const other = await run.save({ url: "local:jds/2026-08-04_acme-ai_analyst_fedcba9876543210.md", markdown: REPORT.replaceAll("Senior Engineer", "Analyst") });
  assert.equal(other.num, "003", other.error);
});

test("persistEvaluation: when the merge fails again, no second report is written", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  await run.stop();
  const again = await run.stop({ markdown: AGAIN });
  assert.equal(again.ok, false);
  // The route cuts a long error short, so what happened to the report comes first.
  assert.match(again.error, /^This run's report was not saved: .*report 001.*stopped/);
  assert.deepEqual(run.reports(), ["001-acme-ai-2026-08-04.md"], "no report, and no number left reserved");
  assert.deepEqual(run.waiting(), ["001-acme-ai.tsv"]);

  const third = await run.save({ markdown: AGAIN });
  assert.equal(third.num, "001", third.error);
  assert.equal(run.rows().length, 1);
});

test("persistEvaluation: a waiting addition the merge refuses does not stop a new save", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  await run.stop();
  writeFileSync(join(run.root, "batch", "batch-state.tsv"), "id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\n1\t-\tfailed\t-\t-\t001\n");
  const again = await run.save({ markdown: AGAIN });
  assert.equal(again.ok, true, again.error);
  assert.equal(again.num, "002");
  assert.deepEqual(run.waiting(), ["001-acme-ai.tsv"]);
  assert.equal(readFileSync(join(run.root, "reports", again.reportFile), "utf8"), AGAIN);
  assert.equal(run.rows().length, 1);
});

test("persistEvaluation: a refused addition is not finished by another job's row with its number", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  await run.stop();
  writeFileSync(join(run.root, "data", "applications.md"), "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|---|---|---|---|---|---|---|---|---|\n| 1 | 2026-08-01 | Other Co | Designer | 2.5/5 | Evaluated | ❌ | [001](../reports/001-other-co-2026-08-01.md) |  | https://other.example/jobs/1 |\n");
  writeFileSync(join(run.root, "batch", "batch-state.tsv"), "id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\n1\t-\tfailed\t-\t-\t001\n");
  const again = await run.save({ markdown: AGAIN });
  assert.equal(again.num, "002", again.error);
  assert.equal(again.verdict, undefined);
  assert.equal(run.rows().length, 2);
});

test("persistEvaluation: an addition the merge took counts as finished when another one failed it", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  await run.stop();
  const again = await run.save({
    markdown: AGAIN,
    merge: (argv, opts) => {
      writeFileSync(join(run.root, "data", "applications.md"), "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|---|---|---|---|---|---|---|---|---|\n| 1 | 2026-08-04 | Acme AI | Senior Engineer | 4.2/5 | Evaluated | ❌ | [001](../reports/001-acme-ai-2026-08-04.md) |  | https://acme.com/jobs/7 |\n");
      return { ...mergedAll(argv, opts), exitCode: 1, stderr: "another addition could not be merged" };
    },
  });
  assert.equal(again.num, "001", again.error);
  assert.match(again.warnings.join("\n"), /another addition could not be merged/);
  assert.deepEqual(run.reports(), ["001-acme-ai-2026-08-04.md"]);
});

for (const [name, first, second] of [
  ["another posting", { url: "https://acme.com/jobs/70" }, {}],
  ["another posting on a board that names it after the #", { url: "https://acme.com/careers#/position?id=1" }, { url: "https://acme.com/careers#/position?id=2" }],
  ["a focused evaluation, after a full one", {}, { evaluationSections: ["research"] }],
  ["a full evaluation, after a focused one", { evaluationSections: ["research"] }, {}],
]) {
  test(`persistEvaluation: ${name} is saved on its own`, { timeout: 60_000 }, async (t) => {
    const run = interruptedSave(t);
    await run.stop(first);
    const again = await run.save({ markdown: AGAIN, ...second });
    assert.equal(again.ok, true, again.error);
    assert.equal(again.num, "002");
    assert.match(readFileSync(join(run.root, "reports", again.reportFile), "utf8"), /The second text/);
  });
}

for (const [name, edit] of [
  ["notes", (tsv) => tsv.replace(".md)\t", ".md)\tStrong fit on platform work")],
  ["its own number format", (tsv) => tsv.replace("\n001\t", "\n1\t")],
  ["another score", (tsv) => tsv.replace("4.2/5", "2.0/5")],
  ["no notes column", (tsv) => tsv.replace("\tnotes\t", "\t").replace(".md)\t\t", ".md)\t")],
]) {
  test(`persistEvaluation: an addition another tool left for the posting, with ${name}, is not taken over`, { timeout: 60_000 }, async (t) => {
    const run = interruptedSave(t);
    await run.stop();
    const tsv = join(run.root, "batch", "tracker-additions", "001-acme-ai.tsv");
    const before = readFileSync(tsv, "utf8");
    writeFileSync(tsv, edit(before));
    assert.notEqual(readFileSync(tsv, "utf8"), before);
    const again = await run.save({ markdown: AGAIN });
    assert.equal(again.num, "002", again.error);
    assert.equal(readFileSync(join(run.root, "reports", again.reportFile), "utf8"), AGAIN);
  });
}

test("persistEvaluation: the same posting with a tracking parameter finishes the save", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  await run.stop();
  const again = await run.save({ markdown: AGAIN, url: "https://acme.com/jobs/7?utm_source=mail" });
  assert.equal(again.num, "001", again.error);
  assert.equal(run.rows().length, 1);
});

test("persistEvaluation: the number a closed app still held is released", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  await run.stop();
  writeFileSync(join(run.root, "reports", "001-RESERVED.md"), "");
  const again = await run.save({ markdown: AGAIN });
  assert.equal(again.num, "001", again.error);
  assert.deepEqual(run.reports(), ["001-acme-ai-2026-08-04.md"]);
});

test("persistEvaluation: a number is released also when another addition takes the row", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  await run.stop();
  await run.stop({ markdown: AGAIN, evaluationSections: ["research"] });
  writeFileSync(join(run.root, "reports", "001-RESERVED.md"), "");
  const again = await run.save({ markdown: AGAIN });
  assert.equal(again.num, "003", again.error);
  assert.deepEqual(run.reports().filter((file) => file.includes("RESERVED")), []);
});

test("persistEvaluation: a save stopped after its row was written is not called interrupted", { timeout: 60_000 }, async (t) => {
  // merge-tracker.mjs writes "|" as "/", so only the report link says whose row it is.
  const markdown = REPORT.replaceAll("Senior Engineer", "Engineer | Platform");
  const run = interruptedSave(t, { url: "local:jds/2026-08-04_acme-ai_engineer_0123456789abcdef.md", markdown });
  await run.stop();
  const dir = join(run.root, "batch", "tracker-additions");
  const addition = readFileSync(join(dir, "001-acme-ai.tsv"), "utf8");
  await run.save({ markdown });
  writeFileSync(join(dir, "001-acme-ai.tsv"), addition); // stopped before it was archived
  const again = await run.save({ markdown });
  assert.equal(again.num, "002", again.error);
  assert.equal(again.verdict, undefined);
});

for (const header of ["", "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n"]) {
  test(`persistEvaluation: an addition refused earlier does not replace a newer report${header && ", without a URL column"}`, { timeout: 60_000 }, async (t) => {
    const run = interruptedSave(t);
    if (header) writeFileSync(join(run.root, "data", "applications.md"), `# Applications Tracker\n\n${header}`);
    await run.stop();
    const batchState = join(run.root, "batch", "batch-state.tsv");
    writeFileSync(batchState, "id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\n1\t-\tfailed\t-\t-\t001\n");
    assert.equal((await run.save({ markdown: AGAIN })).num, "002");
    unlinkSync(batchState);
    const third = await run.save({ markdown: AGAIN });
    assert.equal(third.num, "003", third.error);
    assert.ok(run.rows()[0].includes(third.reportFile));
  });
}

// An older addition that turns up beside a newer report. Only merge-tracker.mjs
// knows whether both belong to one row.
const JD = "local:jds/2026-08-04_acme-ai_engineer_0123456789abcdef.md";
const OTHER_JD = "local:jds/2026-08-04_acme-ai_engineer_fedcba9876543210.md";
const PIPE = "Engineer | Platform";
const pipeRole = [{ markdown: REPORT.replaceAll("Senior Engineer", PIPE) }, { markdown: AGAIN.replaceAll("Senior Engineer", PIPE) }];
const otherSpelling = [{}, { markdown: AGAIN.replaceAll("Acme AI", "Acme AI, Inc.") }];
for (const [name, first, newer, noUrlColumn = false] of [
  ["with a | in the role", ...pipeRole],
  ["with a | in the role, in a tracker without a URL column", ...pipeRole, true],
  ["with the company spelled differently", ...otherSpelling],
  ["with the company spelled differently, in a tracker without a URL column", ...otherSpelling, true],
  ["of another pasted job with the same title", {}, { markdown: AGAIN, url: OTHER_JD }],
]) {
  test(`persistEvaluation: an older addition beside a newer report ${name}`, { timeout: 60_000 }, async (t) => {
    const run = interruptedSave(t, noUrlColumn ? {} : { url: JD });
    if (noUrlColumn) writeFileSync(join(run.root, "data", "applications.md"), "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n");
    await run.stop(first);
    const waiting = join(run.root, "batch", "tracker-additions", "001-acme-ai.tsv");
    const addition = readFileSync(waiting, "utf8");
    unlinkSync(waiting);
    const second = await run.save(newer);
    assert.equal(second.num, "002", second.error);
    writeFileSync(waiting, addition);

    const markdown = (first.markdown ?? REPORT).replace("score: 4.2", "score: 2.5");
    // The older addition is not merged before this run's report has a number.
    const before = run.rows();
    const failed = await run.save({ ...first, markdown, reserve: () => ({ exitCode: 1, stderr: "disk full" }) });
    assert.match(failed.error, /Could not reserve a report number: disk full/);
    assert.deepEqual(run.rows(), before);
    const third = await run.save({ ...first, markdown });
    assert.equal(third.num, "003");
    assert.equal(third.verdict, undefined);
    assert.ok(run.rows().some((row) => row.includes(third.reportFile)));
    // The newer report of another job keeps its own row.
    assert.equal(run.rows().some((row) => row.includes(second.reportFile)), newer.url === OTHER_JD);
  });
}

// Rows a person typed: the merge matches them, whatever their number or link looks like.
for (const [name, n, report, notes] of [
  ["a number with leading zeros", "001", "[002](../reports/002-acme-ai-2026-08-04.md)", ""],
  ["a worded link", "1", "[Report 002](../reports/002-acme-ai-2026-08-04.md)", ""],
  ["a link without the folder", "1", "[002](002-acme-ai-2026-08-04.md)", ""],
  ["a file name with spaces", "1", "[002](<../reports/002-Acme AI.md>)", ""],
  ["a file name with brackets", "1", "[2](../reports/002-acme-(ai).md)", ""],
  ["a doubled slash", "1", "[Report](../reports//002-acme-ai-2026-08-04.md)", ""],
  ["a file name that is only the number", "1", "[Report](../reports/002.md)", ""],
  ["a full file address", "1", "[002](file:///data/reports/002-acme-ai-2026-08-04.md)", ""],
  ["only the number", "1", "[002]", ""],
  ["a link to the report on the web", "1", "[002](https://example.com/me/reports/002-acme-ai-2026-08-04.md)", ""],
  ["a plain path", "1", "reports/002-acme-ai-2026-08-04.md", ""],
  ["the link in Notes", "1", "—", "Report: [002](../reports/002-acme-ai-2026-08-04.md)"],
]) {
  test(`persistEvaluation: an older addition does not take a newer report's row with ${name}`, { timeout: 60_000 }, async (t) => {
    for (const url of [JD, "https://acme.com/jobs/7"]) {
      const run = interruptedSave(t, { url });
      await run.stop();
      writeFileSync(join(run.root, "reports", "002-acme-ai-2026-08-04.md"), AGAIN);
      writeFileSync(join(run.root, "data", "applications.md"), "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|---|---|---|---|---|---|---|---|---|\n"
        + `| ${n} | 2026-08-04 | Acme AI | Senior Engineer | 3.1/5 | Applied | ❌ | ${report} | ${notes} | ${url === JD ? "" : url} |\n`);
      const again = await run.save({ markdown: AGAIN });
      assert.equal(again.num, "003", url);
      assert.equal(again.verdict, undefined, url);
      assert.equal(run.rows().length, 1, url);
      assert.ok(run.rows()[0].includes(again.reportFile), url);
    }
  });
}

test("persistEvaluation: when another report has the first one's number, this run's report is saved", { timeout: 60_000 }, async (t) => {
  const job = (id) => `https://boards.greenhouse.io/acme/jobs/${id}`;
  const report = (markdown, id) => markdown.replace("\n\n", `\n\n**Official employer posting:** ${job(id)}\n\n`);
  const run = interruptedSave(t, { url: job(7000001) });
  await run.stop({ markdown: report(REPORT, 7000001) });
  writeFileSync(join(run.root, "reports", "001-acme-ai-2026-08-01.md"), report(REPORT, 7000009));
  writeFileSync(join(run.root, "data", "applications.md"), "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|---|---|---|---|---|---|---|---|---|\n"
    + `| 1 | 2026-08-01 | Acme AI | Designer | 2.5/5 | Evaluated | ❌ | [001](../reports/001-acme-ai-2026-08-01.md) |  | ${job(7000009)} |\n`);
  // merge-tracker.mjs rejects the first addition every time, so waiting for it would block the job for good.
  for (const num of ["002", "003"]) {
    const again = await run.save({ markdown: report(AGAIN, 7000001) });
    assert.match(again.error, /^The report was saved but merge-tracker\.mjs failed: .*report #1 names conflicting employer postings/);
    assert.equal(run.rows().length, 2);
    assert.ok(run.rows()[1].includes(`${num}-acme-ai-2026-08-04.md`));
  }
  assert.deepEqual(run.waiting(), ["001-acme-ai.tsv"]);
});

test("persistEvaluation: a tracker row with fewer cells than the header still counts", { timeout: 60_000 }, async (t) => {
  // merge-tracker.mjs advises adding a URL column. Rows written before that stay shorter, and it still reads them.
  const run = interruptedSave(t);
  await run.stop();
  writeFileSync(join(run.root, "reports", "002-acme-ai-2026-08-04.md"), AGAIN);
  writeFileSync(join(run.root, "data", "applications.md"), "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|---|---|---|---|---|---|---|---|---|\n"
    + "| 1 | 2026-08-04 | Acme AI | Senior Engineer | 3.1/5 | Applied | ❌ | [002](../reports/002-acme-ai-2026-08-04.md) |  |\n");
  const before = run.rows();
  const failed = await run.save({ markdown: AGAIN, reserve: () => ({ exitCode: 1, stderr: "disk full" }) });
  assert.match(failed.error, /disk full/);
  assert.deepEqual(run.rows(), before);
  const again = await run.save({ markdown: AGAIN });
  assert.equal(again.num, "003");
  assert.equal(run.rows().length, 1);
  assert.ok(run.rows()[0].includes(again.reportFile));
});

test("persistEvaluation: a batch run's newer addition, merged first, does not lose its row to an older save", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  mkdirSync(join(run.root, "reports"));
  writeFileSync(join(run.root, "reports", "004-other-co-2026-08-01.md"), REPORT);
  await run.stop();
  assert.deepEqual(run.waiting(), ["005-acme-ai.tsv"]);
  // A batch run names its additions by job, so this one is merged before 005.
  const dir = join(run.root, "batch", "tracker-additions");
  writeFileSync(join(run.root, "reports", "006-acme-ai-2026-08-04.md"), AGAIN);
  writeFileSync(join(dir, "1.tsv"), readFileSync(join(dir, "005-acme-ai.tsv"), "utf8").replaceAll("005", "006").replace("4.2/5", "2.0/5").replace(".md)\t", ".md)\tFrom a batch run"));
  const again = await run.save({ markdown: AGAIN });
  assert.equal(again.num, "007");
  assert.equal(again.verdict, undefined);
  assert.equal(run.rows().length, 1);
  assert.ok(run.rows()[0].includes(again.reportFile));
});

test("persistEvaluation: a report another run adds in the meantime keeps its row", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  await run.stop();
  const dir = join(run.root, "batch", "tracker-additions");
  let others = 0;
  const again = await run.save({
    markdown: AGAIN,
    merge: () => {
      if (!others++) {
        writeFileSync(join(run.root, "reports", "002-acme-ai-2026-08-04.md"), AGAIN);
        writeFileSync(join(dir, "002-acme-ai.tsv"), readFileSync(join(dir, "001-acme-ai.tsv"), "utf8").replaceAll("001", "002").replace("4.2/5", "2.0/5"));
        assert.equal(run.mergeForReal().exitCode, 0);
        assert.ok(run.rows()[0].includes("002-acme-ai-2026-08-04.md"));
      }
      return run.mergeForReal();
    },
  });
  assert.equal(again.num, "003");
  assert.equal(again.verdict, undefined);
  assert.equal(run.rows().length, 1);
  assert.ok(run.rows()[0].includes(again.reportFile));
});

test("persistEvaluation: a posting URL the save refuses finishes nothing", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  await run.stop();
  const again = await run.save({ markdown: AGAIN, url: "https://acme.com/jobs/7\n" });
  assert.match(again.error, /tab or newline/);
  assert.deepEqual(run.rows(), []);
  assert.deepEqual(run.waiting(), ["001-acme-ai.tsv"]);
  assert.deepEqual(run.reports(), ["001-acme-ai-2026-08-04.md"]);
});

test("persistEvaluation: a web address in Notes is not a newer report", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  assert.equal((await run.save()).num, "001");
  const tracker = join(run.root, "data", "applications.md");
  writeFileSync(tracker, readFileSync(tracker, "utf8").replace("001-acme-ai-2026-08-04.md) |", "$& See https://acme.com/reports/2026-annual.md"));
  assert.match(run.rows()[0], /2026-annual/);
  await run.stop({ markdown: AGAIN });
  const again = await run.save({ markdown: AGAIN });
  assert.equal(again.num, "002");
  assert.match(again.verdict, /report 002/);
});

test("persistEvaluation: other numbers in a tracker row are not a newer report", { timeout: 60_000 }, async (t) => {
  const link = "[001](../reports/001-acme-ai-2026-08-04.md)";
  for (const [report, notes] of [
    [`${link} (2026-08-04)`, ""],
    [`2026-08-04 ${link}`, ""],
    [`${link} / [PDF](../output/2026-cv.pdf)`, ""],
    ["[PDF](../output/2026-cv.pdf)", link],
    ["[2026](https://acme.com/annual)", link],
    ["8/4/2026", link],
    ["—", `${link} from the scan in ../reports/2026-08-01.md`],
  ]) {
    const run = interruptedSave(t);
    assert.equal((await run.save()).num, "001");
    const tracker = join(run.root, "data", "applications.md");
    const saved = readFileSync(tracker, "utf8");
    writeFileSync(tracker, saved.replace(/\[001\]\([^)]*\) \|\s*\|/, `${report} | ${notes} |`));
    assert.ok(run.rows()[0].includes(`${report} | ${notes} |`));
    await run.stop({ markdown: AGAIN });
    const again = await run.save({ markdown: AGAIN });
    assert.equal(again.num, "002", report);
    assert.match(again.verdict ?? "", /report 002/, `${report} ${notes}`);
  }
});

test("persistEvaluation: an interrupted save is finished in a tracker without a Report column", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  writeFileSync(join(run.root, "data", "applications.md"), "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | Notes | URL |\n|---|---|---|---|---|---|---|---|\n");
  await run.stop();
  const again = await run.save({ markdown: AGAIN });
  assert.equal(again.num, "001");
  assert.deepEqual(run.reports(), ["001-acme-ai-2026-08-04.md"]);
  // The next evaluation is a new one, and Notes then links both reports.
  assert.equal((await run.save({ markdown: AGAIN })).num, "002");
  await run.stop();
  assert.equal((await run.save({ markdown: AGAIN })).num, "003");
  assert.equal(run.rows().length, 1);
});

test("persistEvaluation: a finished save leaves the inbox item open while its addition is still waiting", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t, { pipeline: "## Pending\n- [ ] https://acme.com/jobs/7 | Acme | Engineer\n" });
  await run.stop();
  // merge-tracker.mjs wrote the row, then could not archive the addition.
  const again = await run.save({
    markdown: AGAIN,
    merge: () => {
      writeFileSync(join(run.root, "data", "applications.md"), "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|---|---|---|---|---|---|---|---|---|\n| 1 | 2026-08-04 | Acme AI | Senior Engineer | 4.2/5 | Evaluated | ❌ | [001](../reports/001-acme-ai-2026-08-04.md) |  | https://acme.com/jobs/7 |\n");
      return { exitCode: 1, stderr: "EPERM: could not move 001-acme-ai.tsv" };
    },
  });
  assert.equal(again.num, "001", again.error);
  assert.match(again.warnings.join("\n"), /could not move 001-acme-ai\.tsv/);
  assert.match(readFileSync(join(run.root, "data", "pipeline.md"), "utf8"), /- \[ \] https:\/\/acme\.com\/jobs\/7/);
});

test("persistEvaluation: when another waiting addition takes the row, this run's report is saved", { timeout: 60_000 }, async (t) => {
  for (const other of ["another scope", "a batch run"]) {
    const run = interruptedSave(t);
    await run.stop();
    if (other === "another scope") {
      const stopped = await run.stop({ markdown: AGAIN, evaluationSections: ["research"] });
      assert.equal(stopped.ok, false);
    } else {
      const dir = join(run.root, "batch", "tracker-additions");
      writeFileSync(join(run.root, "reports", "002-acme-ai-2026-08-04.md"), AGAIN);
      writeFileSync(join(dir, "002-acme-ai.tsv"), readFileSync(join(dir, "001-acme-ai.tsv"), "utf8")
        .replaceAll("001", "002").replace("4.2/5", "2.0/5").replace(".md)\t", ".md)\tFrom a batch run"));
    }
    assert.equal(run.waiting().length, 2, other);
    const again = await run.save({ markdown: AGAIN });
    assert.equal(again.num, "003", `${other}: ${again.error}`);
    assert.equal(again.verdict, undefined, other);
    assert.equal(run.rows().length, 1, other);
    assert.ok(run.rows()[0].includes(again.reportFile), other);
  }
});

test("persistEvaluation: a waiting addition whose report is gone does not replace this run's report", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  await run.stop();
  unlinkSync(join(run.root, "reports", "001-acme-ai-2026-08-04.md"));
  const again = await run.save({ markdown: AGAIN });
  assert.equal(again.ok, true, again.error);
  assert.deepEqual(run.reports(), [again.reportFile]);
  assert.equal(readFileSync(join(run.root, "reports", again.reportFile), "utf8"), AGAIN);
  assert.equal(run.rows().length, 1);
  assert.ok(run.rows()[0].includes(again.reportFile));
});

test("persistEvaluation: with two additions waiting, the result is the report the row links to", { timeout: 60_000 }, async (t) => {
  // The pair an earlier version left behind.
  const run = interruptedSave(t);
  await run.stop();
  const dir = join(run.root, "batch", "tracker-additions");
  writeFileSync(join(dir, "002-acme-ai.tsv"), readFileSync(join(dir, "001-acme-ai.tsv"), "utf8").replaceAll("001", "002"));
  writeFileSync(join(run.root, "reports", "002-acme-ai-2026-08-04.md"), REPORT);
  const again = await run.save({ markdown: AGAIN });
  assert.equal(again.num, "002", again.error);
  assert.equal(run.rows().length, 1);
  assert.ok(run.rows()[0].includes(again.reportFile));
});

test("persistEvaluation: with two additions waiting and the newer report gone, this run's report is saved", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  await run.stop();
  const dir = join(run.root, "batch", "tracker-additions");
  writeFileSync(join(dir, "002-acme-ai.tsv"), readFileSync(join(dir, "001-acme-ai.tsv"), "utf8").replaceAll("001", "002"));
  const again = await run.save({ markdown: AGAIN });
  assert.equal(again.ok, true, again.error);
  assert.equal(readFileSync(join(run.root, "reports", again.reportFile), "utf8"), AGAIN);
  assert.ok(run.rows()[0].includes(again.reportFile));
});

test("persistEvaluation: an interrupted save of a company with an accent in its name is finished, also under its old file name", { timeout: 60_000 }, async (t) => {
  const accented = (markdown) => markdown.replaceAll("Acme AI", "Škoda Auto");
  for (const slug of ["skoda-auto", "koda-auto"]) {
    const run = interruptedSave(t);
    await run.stop({ markdown: accented(REPORT) });
    assert.deepEqual(run.reports(), ["001-skoda-auto-2026-08-04.md"]);
    // Until accents were folded, the file name lost the letter.
    const additions = join(run.root, "batch", "tracker-additions");
    const addition = readFileSync(join(additions, "001-skoda-auto.tsv"), "utf8").replace("001-skoda-auto", `001-${slug}`);
    renameSync(join(run.root, "reports", "001-skoda-auto-2026-08-04.md"), join(run.root, "reports", `001-${slug}-2026-08-04.md`));
    rmSync(join(additions, "001-skoda-auto.tsv"));
    writeFileSync(join(additions, `001-${slug}.tsv`), addition);

    const again = await run.save({ markdown: accented(AGAIN) });
    assert.equal(again.reportFile, `001-${slug}-2026-08-04.md`, again.error);
    assert.deepEqual(run.reports(), [`001-${slug}-2026-08-04.md`]);
    assert.deepEqual(run.waiting(), []);
    assert.equal(run.rows().length, 1);
    assert.match(run.rows()[0], new RegExp(`Škoda Auto .*4\\.2/5.*001-${slug}-2026-08-04\\.md`));
  }
});

test("persistEvaluation: an addition that cannot be read does not lose this run's report", { timeout: 60_000 }, async (t) => {
  const run = interruptedSave(t);
  mkdirSync(join(run.root, "batch", "tracker-additions", "001-unreadable.tsv"), { recursive: true });
  const result = await run.save();
  assert.equal(result.ok, false, "merge-tracker.mjs cannot read it either");
  assert.match(result.error, /The report was saved but merge-tracker\.mjs failed/);
  assert.equal(run.reports().length, 1);
});

test("reportSlug: folds accents instead of dropping the letters", async () => {
  const { reportSlug } = await import("../../src/lib/report-persist.mjs");
  assert.equal(reportSlug("Škoda Auto", null), "skoda-auto");
  assert.equal(reportSlug("Nestlé", null), "nestle");
  assert.equal(reportSlug("?", "Müller Personal"), "confidential-muller-personal");
});

test("persistEvaluation: an inbox toggle that cannot be synced to disk warns and stays a success", async (t) => {
  if (process.platform === "win32" || (typeof process.getuid === "function" && process.getuid() === 0)) {
    t.skip("needs a directory that refuses to be opened for reading");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "co-evalpersist-unsynced-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, "pipeline.md"), "## Pending\n- [ ] https://acme.com/jobs/7 | Acme | Engineer\n");
  writeFileSync(join(root, "pipeline-lock.mjs"), `export { withPipelineLock } from ${JSON.stringify(new URL("../../../pipeline-lock.mjs", import.meta.url).href)};\n`);
  const { spawnFn } = makeRouterSpawn({
    "reserve-report-num.mjs": (args) => args.includes("--release")
      ? { exitCode: 0 }
      : { exitCode: 0, stdout: "035\n" },
    "persist-evaluation-report.mjs": writerSpec(),
    // A merged addition moves to merged/: the inbox toggle is only reached
    // when merge-tracker.mjs took the addition.
    "merge-tracker.mjs": mergedAll,
  });
  // The rename lands, but the directory cannot be opened for its fsync (0o300
  // has no read bit): the checkbox IS flipped in the file, and setInboxSkip
  // answers ok with durabilityError. The evaluation stays a success and the
  // warning says the inbox change may not be durable.
  chmodSync(dataDir, 0o300);
  try {
    const result = await persistEvaluation({
      spawnFn, execPath: "node", root, markdown: REPORT,
      url: "https://acme.com/jobs/7", today: "2026-08-04",
    });
    assert.equal(result.ok, true, "the report was saved: the evaluation is still a success");
    assert.equal(result.num, "035");
    assert.ok(
      result.warnings.some((w) => /inbox checkbox change could not be synced to disk/.test(w)),
      result.warnings.join("\n"),
    );
    assert.match(
      readFileSync(join(dataDir, "pipeline.md"), "utf8"),
      /^- \[x\] https:\/\/acme\.com\/jobs\/7 \| Acme \| Engineer$/m,
    );
  } finally {
    chmodSync(dataDir, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});
