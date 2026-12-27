import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  acquireScanLock,
  cleanPipeline,
  pipelineMessage,
  postScanSteps,
  releaseScanLock,
  runNowTimeoutMs,
  STEP_TIMEOUT_MS,
} from "../../src/lib/scheduled-pipeline.mjs";
import { buildScanCommand, executeJob } from "../../scripts/scheduled-jobs-runner.mjs";

// A lane exported by the developer's shell must not change what a test expects.
delete process.env.CAREER_OPS_PIPELINE;

const JOB_ID = "3f2b8c1e-7d4a-4e9b-a6c5-0d1e2f3a4b5c";

function tempRoot(prefix) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n", "utf8");
  return temp;
}

test("pipeline input keeps the stored steps when omitted and clears them on null", () => {
  const base = { verify: true, detectReposts: false, liveness: false, archivePostings: false, refresh: false };
  assert.equal(cleanPipeline(undefined, base), base);
  assert.equal(cleanPipeline(null, base), undefined);
  assert.throws(() => cleanPipeline([], base), /Invalid pipeline steps/);
  assert.throws(() => cleanPipeline({ score: { model: "a b" } }), /Invalid scoring model/);
  assert.deepEqual(cleanPipeline({ verify: true, verifyx: true, score: { model: "claude-haiku-5-5", limit: 9999, livenessGate: true } }), {
    verify: true,
    detectReposts: true,
    liveness: false,
    archivePostings: false,
    refresh: false,
    score: { model: "claude-haiku-5-5", limit: 500, livenessGate: true, resumePaused: false },
  });
  assert.equal(cleanPipeline({ score: {} }).score.limit, 20);
});

test("scan flags reach scan.mjs and leave the full-board scan alone", () => {
  const pipeline = cleanPipeline({ verify: true });
  assert.deepEqual(buildScanCommand({ engine: "portals", filters: { sinceDays: 3 }, pipeline }).args,
    ["--since", "3", "--quiet", "--verify"]);
  assert.equal(buildScanCommand({ engine: "full", filters: {}, pipeline }).args.includes("--verify"), false);
});

test("follow-up steps run in pipeline order with their flags", () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-pipeline-code-"));
  try {
    const pipeline = cleanPipeline({
      detectReposts: true,
      liveness: true,
      archivePostings: true,
      refresh: true,
      score: { model: "claude-haiku-5-5", limit: 40, livenessGate: true, resumePaused: true },
    });
    const steps = postScanSteps({ pipeline }, codeRoot);
    assert.deepEqual(steps.map((step) => step.name), ["reposts", "liveness", "archive", "batch input", "scoring", "paused rows"]);
    assert.deepEqual(steps[4].args, ["batch/batch-runner.sh", "--model", "claude-haiku-5-5", "--limit", "40", "--fail-on-error", "--liveness-gate"]);
    assert.equal(steps[5].args.at(-1), "--resume-paused");
    assert.deepEqual(steps.filter((step) => step.scanLock).map((step) => step.name), ["liveness"]);
    assert.deepEqual(steps[1].args.slice(-2), ["--uncertain-ok", "--expired-ok"]);
    assert.deepEqual(steps.find((step) => step.name === "archive").args, ["archive-posting.mjs", "--pipeline", "--failures-ok"]);
    assert.deepEqual(steps.filter((step) => !step.optional).map((step) => step.name), ["batch input", "scoring", "paused rows"]);
    assert.equal(steps[5].continueOnExit, steps[4].continueOnExit);

    fs.mkdirSync(path.join(codeRoot, "batch"));
    fs.writeFileSync(path.join(codeRoot, "batch", "pipeline-to-batch-input.mjs"), "", "utf8");
    assert.deepEqual(steps[3].args, ["sync-batch-input.mjs"]);
    assert.deepEqual(postScanSteps({ pipeline }, codeRoot)[3].args, ["batch/pipeline-to-batch-input.mjs"]);

    const refreshScripts = ["reconcile-pipeline.mjs", "build-features.mjs", "rescore.mjs", "shortlist.mjs"];
    for (const script of refreshScripts) fs.writeFileSync(path.join(codeRoot, script), "", "utf8");
    const refresh = postScanSteps({ pipeline }, codeRoot).filter((step) => step.name === "refresh");
    assert.deepEqual(refresh.map((step) => step.args[0]), refreshScripts);
    assert.equal(refresh.every((step) => !step.optional), true);
    assert.deepEqual(postScanSteps({}, codeRoot), []);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
  }
});

test("with every option on, the scan flags and step scripts exist in this repository", () => {
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const pipeline = cleanPipeline({
    verify: true,
    searchQueries: true,
    detectReposts: true,
    liveness: true,
    archivePostings: true,
    refresh: true,
    score: { livenessGate: true, resumePaused: true },
  });
  const steps = postScanSteps({ pipeline }, repoRoot);
  assert.deepEqual([...new Set(steps.map((step) => step.name))], ["reposts", "liveness", "archive", "batch input", "scoring", "paused rows", "refresh"]);
  assert.deepEqual(steps.map((step) => step.args[0]).filter((script) => !fs.existsSync(path.join(repoRoot, script))), []);
  const scanSource = fs.readFileSync(path.join(repoRoot, "scan.mjs"), "utf8");
  const scanFlags = buildScanCommand({ engine: "portals", filters: {}, pipeline }).args.filter((arg) => arg.startsWith("--"));
  assert.deepEqual(scanFlags.filter((flag) => !scanSource.includes(`'${flag}'`)), []);
});

test("a job runs its steps after a good scan, skips past optional failures and stops at a required one", () => {
  const temp = tempRoot("career-ops-pipeline-run-");
  const pipeline = cleanPipeline({ detectReposts: true, archivePostings: true, score: { limit: 5, resumePaused: true } });
  const job = { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline };
  try {
    const calls = [];
    const ok = executeJob(temp, job, {
      env: {},
      spawnFn: (command, args) => {
        calls.push(args[0]);
        if (args[0] === "scan.mjs") return { status: 0, stdout: "New offers added: 2\n", stderr: "" };
        return { status: args[0] === "detect-reposts.mjs" ? 1 : 0 };
      },
    });
    assert.equal(ok.state, "success");
    assert.equal(ok.rolesFound, 2);
    assert.equal(ok.message, "Scan finished with 2 matching roles. Follow-up step failed: reposts.");
    assert.equal(calls[0], "scan.mjs");
    assert.ok(calls.includes("batch/batch-runner.sh"));
    assert.ok(calls.indexOf("archive-posting.mjs") < calls.indexOf("batch/batch-runner.sh"), "archived while the rows are still pending");
    assert.equal(postScanSteps(job, temp).filter((step) => step.args[0] === "batch/batch-runner.sh").every((step) => step.args.includes("--fail-on-error")), true);

    calls.length = 0;
    const scoringFailed = executeJob(temp, job, {
      env: {},
      spawnFn: (command, args) => {
        calls.push(args[0]);
        if (args[0] === "scan.mjs") return { status: 0, stdout: "New offers added: 0\n", stderr: "" };
        return { status: args[0] === "batch/batch-runner.sh" ? 1 : 0 };
      },
    });
    assert.equal(scoringFailed.state, "failed");
    assert.match(scoringFailed.message, /Follow-up step failed: scoring\./);
    assert.equal(calls.filter((script) => script === "batch/batch-runner.sh").length, 1, "a failed batch stops the run");

    calls.length = 0;
    const someOffersFailed = executeJob(temp, job, {
      env: {},
      spawnFn: (command, args) => {
        calls.push(args[0]);
        if (args[0] === "scan.mjs") return { status: 0, stdout: "New offers added: 2\n", stderr: "" };
        return { status: args[0] === "batch/batch-runner.sh" ? 65 : 0 };
      },
    });
    assert.equal(someOffersFailed.state, "failed", "a failed offer is never reported as a good run");
    assert.match(someOffersFailed.message, /Follow-up step failed: scoring, paused rows\./);
    assert.equal(calls.filter((script) => script === "batch/batch-runner.sh").length, 2, "the offers that did score still get the later steps");

    calls.length = 0;
    const scanFailed = executeJob(temp, job, {
      env: {},
      spawnFn: (command, args) => {
        calls.push(args[0]);
        return { status: 1, stdout: "", stderr: "boom" };
      },
    });
    assert.equal(scanFailed.state, "failed");
    assert.equal(calls.every((script) => script === "scan.mjs"), true);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("the run message counts passed steps", () => {
  assert.equal(pipelineMessage("Scan finished.", []), "Scan finished.");
  assert.equal(pipelineMessage("Scan finished.", [{ name: "a", ok: true }]), "Scan finished. Ran 1 follow-up step.");
});

const hasFlock = spawnSync("flock", ["--version"], { encoding: "utf8" }).status === 0;

test("the shared scan lock admits one holder at a time and frees on release", { skip: !hasFlock && "flock(1) is not installed" }, () => {
  const temp = tempRoot("career-ops-scan-lock-");
  const lockFile = path.join(temp, "scan.lock");
  const env = { CAREER_OPS_SCAN_LOCK_FILE: lockFile, CAREER_OPS_SCAN_LOCK_WAIT_MINUTES: "0" };
  // A second process stands in for another user's container.
  const otherCanLock = () => spawnSync("flock", ["-n", lockFile, "true"]).status === 0;
  try {
    assert.equal(acquireScanLock({}, spawnSync), null);
    const held = acquireScanLock(env, spawnSync);
    assert.equal(typeof held, "number");
    assert.equal(otherCanLock(), false);
    assert.throws(() => acquireScanLock(env, spawnSync), /held the shared scan lock/);
    releaseScanLock(held);
    assert.equal(otherCanLock(), true);

    let lockedDuringScan = null;
    executeJob(temp, { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC" }, {
      env,
      spawnFn: (command, args, options) => {
        if (command === "flock") return spawnSync(command, args, options);
        lockedDuringScan = !otherCanLock();
        return { status: 0, stdout: "New offers added: 0\n", stderr: "" };
      },
    });
    assert.equal(lockedDuringScan, true);
    assert.equal(otherCanLock(), true);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("repost detection is on unless a job turns it off", () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-repost-default-"));
  try {
    assert.equal(cleanPipeline({}).detectReposts, true);
    assert.equal(cleanPipeline({ verify: true }).detectReposts, true);
    assert.equal(cleanPipeline({ detectReposts: false }).detectReposts, false);
    assert.equal(cleanPipeline({ detectReposts: true }).detectReposts, true);
    const names = (pipeline) => postScanSteps({ pipeline }, codeRoot).map((step) => step.name);
    assert.deepEqual(names({ verify: true }), ["reposts"]);
    assert.deepEqual(names({ detectReposts: false }), []);
    assert.deepEqual(postScanSteps({}, codeRoot), []);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
  }
});

test("a new job with no pipeline gets repost detection and an explicit false stays off", () => {
  assert.equal(cleanPipeline(undefined, undefined, { create: true }).detectReposts, true);
  assert.equal(cleanPipeline(undefined, undefined, { create: true }).liveness, false);
  assert.equal(cleanPipeline({ detectReposts: false }, undefined, { create: true }).detectReposts, false);
  assert.equal(cleanPipeline(null, undefined, { create: true }), undefined);
  assert.equal(cleanPipeline(undefined, undefined), undefined);
});

test("batch input, refresh and archive follow the lane inbox", () => {
  const before = process.env.CAREER_OPS_PIPELINE;
  process.env.CAREER_OPS_PIPELINE = "data/lane.md";
  try {
    const pipeline = cleanPipeline({ score: {}, refresh: true });
    const steps = postScanSteps({ engine: "portals", pipeline }, fileURLToPath(new URL("../../..", import.meta.url)));
    const args = (script) => steps.find((candidate) => candidate.args[0] === script).args.slice(1);
    assert.deepEqual(args("sync-batch-input.mjs"), ["--pipeline", "data/lane.md"]);
    // It reads CAREER_OPS_PIPELINE itself; as a flag, a lane in the checkout would be rejected.
    assert.deepEqual(args("reconcile-pipeline.mjs"), []);
  } finally {
    if (before === undefined) delete process.env.CAREER_OPS_PIPELINE;
    else process.env.CAREER_OPS_PIPELINE = before;
  }
});

test("a lane set only in the data root's .env reaches the follow-up steps", () => {
  const temp = tempRoot("career-ops-lane-dotenv-");
  try {
    fs.writeFileSync(path.join(temp, ".env"), 'CAREER_OPS_PIPELINE="data/lane.md" # own inbox\n', "utf8");
    const job = { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline: cleanPipeline({ detectReposts: false, archivePostings: true }) };
    const run = (env) => {
      const seen = [];
      executeJob(temp, job, {
        env,
        spawnFn: (_command, args, options) => {
          if (args[0] !== "scan.mjs") seen.push([args[0], options.env.CAREER_OPS_PIPELINE]);
          return { status: 0, stdout: args[0] === "scan.mjs" ? "New offers added: 1\n" : "", stderr: "" };
        },
      });
      return seen;
    };
    assert.deepEqual(run({}), [["archive-posting.mjs", "data/lane.md"]]);
    // Every form dotenv reads for scan.mjs: a colon assignment, and not a line inside a quoted value.
    for (const text of ["CAREER_OPS_PIPELINE: data/lane.md\n", 'CAREER_OPS_PIPELINE=data/lane.md\nNOTES="example:\nCAREER_OPS_PIPELINE=data/other.md\n"\n']) {
      fs.writeFileSync(path.join(temp, ".env"), text, "utf8");
      assert.deepEqual(run({}), [["archive-posting.mjs", "data/lane.md"]], text);
    }
    // As dotenv does: a variable that is set wins over the file, even when empty.
    assert.deepEqual(run({ CAREER_OPS_PIPELINE: "" }), [["archive-posting.mjs", ""]]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("Run now waits for the follow-up steps and the scan lock, not only the scan", () => {
  const codeRoot = fileURLToPath(new URL("../../..", import.meta.url));
  const base = 76 * 60_000;
  assert.equal(runNowTimeoutMs(base, { engine: "portals" }, codeRoot, undefined, {}), base);
  const job = { engine: "portals", pipeline: cleanPipeline({ score: {} }) };
  const steps = postScanSteps(job, codeRoot).length;
  assert.equal(runNowTimeoutMs(base, job, codeRoot, undefined, {}), base + steps * STEP_TIMEOUT_MS);
  assert.equal(
    runNowTimeoutMs(base, job, codeRoot, undefined, { CAREER_OPS_SCAN_LOCK_FILE: "scan.lock", CAREER_OPS_SCAN_LOCK_WAIT_MINUTES: "10" }),
    base + 10 * 60_000 + steps * STEP_TIMEOUT_MS,
  );
});

test("the archive step takes the scan lock again, and scoring stays outside it", () => {
  const codeRoot = fileURLToPath(new URL("../../..", import.meta.url));
  const steps = postScanSteps({ engine: "portals", pipeline: cleanPipeline({ score: {}, archivePostings: true }) }, codeRoot);
  assert.deepEqual(steps.filter((step) => step.relock).map((step) => step.name), ["archive"]);
  assert.equal(steps.some((step) => step.name === "scoring" && (step.relock || step.scanLock)), false);
  const env = { CAREER_OPS_SCAN_LOCK_FILE: "l", CAREER_OPS_SCAN_LOCK_WAIT_MINUTES: "10" };
  const base = 76 * 60_000;
  const job = { engine: "portals", pipeline: cleanPipeline({ detectReposts: false, archivePostings: true }) };
  assert.equal(runNowTimeoutMs(base, job, codeRoot, undefined, env), base + 20 * 60_000 + STEP_TIMEOUT_MS);
});

test("Run now covers three attempts of the job's scan limit and never overflows the timer", () => {
  const codeRoot = fileURLToPath(new URL("../../..", import.meta.url));
  const base = 76 * 60_000;
  assert.equal(runNowTimeoutMs(base, { engine: "portals", scanTimeoutMinutes: 120 }, codeRoot, undefined, {}), 361 * 60_000);
  assert.equal(runNowTimeoutMs(base, { engine: "portals", scanTimeoutMinutes: 10 }, codeRoot, undefined, {}), base);
  const env = { CAREER_OPS_SCAN_LOCK_FILE: "l", CAREER_OPS_SCAN_LOCK_WAIT_MINUTES: "36000" };
  assert.equal(runNowTimeoutMs(base, { engine: "portals" }, codeRoot, undefined, env), 2_147_483_647);
});
