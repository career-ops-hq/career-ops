import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  acquireScanLock,
  cleanPipeline,
  pipelineMessage,
  postScanSteps,
  releaseScanLock,
} from "../../src/lib/scheduled-pipeline.mjs";
import { buildScanCommand, executeJob } from "../../scripts/scheduled-jobs-runner.mjs";

const JOB_ID = "3f2b8c1e-7d4a-4e9b-a6c5-0d1e2f3a4b5c";

function tempRoot(prefix) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n", "utf8");
  return temp;
}

test("pipeline input keeps the stored steps when omitted and clears them on null", () => {
  const base = { verify: true, detectReposts: false, liveness: false, archivePostings: false, refresh: false, commute: false };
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
    commute: false,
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
    assert.deepEqual(steps.map((step) => step.name), ["reposts", "liveness", "batch input", "scoring", "paused rows", "archive"]);
    assert.deepEqual(steps[3].args, ["batch/batch-runner.sh", "--model", "claude-haiku-5-5", "--limit", "40", "--fail-on-error", "--liveness-gate"]);
    assert.equal(steps[4].args.at(-1), "--resume-paused");
    assert.deepEqual(steps.filter((step) => step.scanLock).map((step) => step.name), ["liveness"]);
    assert.deepEqual(steps[1].args.slice(-2), ["--uncertain-ok", "--expired-ok"]);
    assert.deepEqual(steps.find((step) => step.name === "archive").args, ["archive-posting.mjs", "--pipeline", "--failures-ok"]);
    assert.deepEqual(steps.filter((step) => !step.optional).map((step) => step.name), ["batch input", "scoring", "paused rows"]);
    assert.equal(steps[4].continueOnExit, steps[3].continueOnExit);

    fs.mkdirSync(path.join(codeRoot, "batch"));
    fs.writeFileSync(path.join(codeRoot, "batch", "pipeline-to-batch-input.mjs"), "", "utf8");
    assert.deepEqual(steps[2].args, ["sync-batch-input.mjs"]);
    assert.deepEqual(postScanSteps({ pipeline }, codeRoot)[2].args, ["batch/pipeline-to-batch-input.mjs"]);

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
  assert.deepEqual([...new Set(steps.map((step) => step.name))], ["reposts", "liveness", "batch input", "scoring", "paused rows", "archive", "refresh"]);
  assert.deepEqual(steps.map((step) => step.args[0]).filter((script) => !fs.existsSync(path.join(repoRoot, script))), []);
  const scanSource = fs.readFileSync(path.join(repoRoot, "scan.mjs"), "utf8");
  const scanFlags = buildScanCommand({ engine: "portals", filters: {}, pipeline }).args.filter((arg) => arg.startsWith("--"));
  assert.deepEqual(scanFlags.filter((flag) => !scanSource.includes(`'${flag}'`)), []);
});

test("a job runs its steps after a good scan, skips past optional failures and stops at a required one", () => {
  const temp = tempRoot("career-ops-pipeline-run-");
  const pipeline = cleanPipeline({ detectReposts: true, archivePostings: true, score: { limit: 5 } });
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
    assert.equal(calls.at(-1), "archive-posting.mjs");
    assert.ok(calls.includes("batch/batch-runner.sh"));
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
    assert.equal(calls.includes("archive-posting.mjs"), false);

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
    assert.match(someOffersFailed.message, /Follow-up step failed: scoring\./);
    assert.equal(calls.at(-1), "archive-posting.mjs", "the offers that did score still get the later steps");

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

test("a saved-company scan also reads the Dayforce boards portals.yml lists", () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-dayforce-code-"));
  const withBoards = tempRoot("career-ops-dayforce-boards-");
  const withoutBoards = tempRoot("career-ops-dayforce-none-");
  try {
    fs.appendFileSync(path.join(withBoards, "portals.yml"), "dayforce_boards:\n  - name: Example Health\n    tenant: examplehealth\n", "utf8");
    fs.appendFileSync(path.join(withoutBoards, "portals.yml"), "dayforce_boards: []\n", "utf8");
    const pipeline = cleanPipeline({ detectReposts: true });
    const names = (job, root) => postScanSteps(job, codeRoot, root).map((step) => step.name);

    assert.deepEqual(names({ engine: "portals" }, withBoards), ["dayforce"]);
    assert.deepEqual(names({ engine: "portals", pipeline }, withBoards), ["dayforce", "reposts"]);
    const [step] = postScanSteps({ engine: "portals" }, codeRoot, withBoards);
    assert.deepEqual(step.args, ["scan-dayforce.mjs"]);
    assert.equal(step.optional, true);
    assert.equal(step.scanLock, true);

    assert.deepEqual(names({ engine: "portals", pipeline }, withoutBoards), ["reposts"]);
    assert.deepEqual(names({ engine: "full", pipeline }, withBoards), ["reposts"]);
    assert.deepEqual(names({ engine: "portals" }), []);
    assert.deepEqual(names({ engine: "portals" }, path.join(withBoards, "missing")), []);
  } finally {
    for (const dir of [codeRoot, withBoards, withoutBoards]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed Dayforce read does not fail the scheduled run", () => {
  const temp = tempRoot("career-ops-dayforce-run-");
  try {
    fs.appendFileSync(path.join(temp, "portals.yml"), "dayforce_boards:\n  - name: Example Health\n    tenant: examplehealth\n", "utf8");
    const job = { id: JOB_ID, engine: "portals", scope: "company-only", filters: {}, timezone: "UTC" };
    const calls = [];
    const result = executeJob(temp, job, {
      env: {},
      spawnFn: (command, args) => {
        calls.push(args[0]);
        if (args[0] === "scan.mjs") return { status: 0, stdout: "New offers added: 1\n", stderr: "" };
        return { status: args[0] === "scan-dayforce.mjs" ? 2 : 0 };
      },
    });
    assert.deepEqual(calls, ["scan.mjs", "scan-dayforce.mjs"]);
    assert.equal(result.state, "success");
    assert.match(result.message, /Follow-up step failed: dayforce\./);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

function commuteRoot(enabled) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-pipeline-commute-"));
  fs.mkdirSync(path.join(dataRoot, "config"));
  fs.writeFileSync(path.join(dataRoot, "config", "plugins.yml"), `plugins:\n  commute:\n    enabled: ${enabled}\n`, "utf8");
  return dataRoot;
}

test("the commute step runs only when the job asks for it and the commute plugin is enabled", () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-pipeline-code-"));
  const on = commuteRoot(true);
  const off = commuteRoot(false);
  try {
    assert.equal(cleanPipeline({}).commute, false);
    assert.equal(cleanPipeline({ commute: true }).commute, true);
    const pipeline = cleanPipeline({ commute: true, liveness: true, score: { limit: 5 } });
    const steps = postScanSteps({ pipeline }, codeRoot, on);
    assert.deepEqual(steps.map((step) => step.name), ["reposts", "liveness", "commute", "batch input", "scoring"]);
    const commute = steps.find((step) => step.name === "commute");
    assert.deepEqual(commute.args, ["plugins.mjs", "run", "commute", "ingest"]);
    assert.equal(commute.optional, true);
    assert.equal(commute.scanLock, false);
    assert.ok(commute.repeat.maxPasses > 1);
    assert.equal(postScanSteps({ pipeline }, codeRoot, off).some((step) => step.name === "commute"), false);
    assert.equal(postScanSteps({ pipeline }, codeRoot, path.join(on, "missing")).some((step) => step.name === "commute"), false);
    assert.equal(postScanSteps({ pipeline }, codeRoot).some((step) => step.name === "commute"), false);
    assert.equal(postScanSteps({ pipeline: cleanPipeline({}) }, codeRoot, on).some((step) => step.name === "commute"), false);
  } finally {
    for (const dir of [codeRoot, on, off]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the commute step runs again while the plugin reports rows left, up to its pass cap", () => {
  const temp = commuteRoot(true);
  fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n", "utf8");
  const job = { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline: cleanPipeline({ detectReposts: false, commute: true }) };
  const run = (commuteReply) => {
    let passes = 0;
    const result = executeJob(temp, job, {
      env: {},
      spawnFn: (command, args) => {
        if (args[0] === "scan.mjs") return { status: 0, stdout: "New offers added: 1\n", stderr: "" };
        passes += 1;
        return commuteReply(passes);
      },
    });
    return { passes, result };
  };
  try {
    const drained = run((pass) => ({ status: 0, stdout: pass < 3 ? "commute: 10 rows, left: run again\n" : "commute: 4 rows\n" }));
    assert.equal(drained.passes, 3);
    assert.equal(drained.result.state, "success");

    const endless = run(() => ({ status: 0, stdout: "left: run again\n" }));
    assert.equal(endless.passes, postScanSteps({ pipeline: job.pipeline }, ".", temp)[0].repeat.maxPasses);
    assert.equal(endless.result.state, "success");

    const broken = run((pass) => ({ status: pass === 2 ? 1 : 0, stdout: "left: run again\n" }));
    assert.equal(broken.passes, 2);
    assert.equal(broken.result.state, "success");
    assert.match(broken.result.message, /Follow-up step failed: commute\./);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a commute job whose plugin is not enabled still scans and never runs the commute step", () => {
  const temp = commuteRoot(false);
  try {
    fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n", "utf8");
    // searchQueries is a switch this repository no longer has: a job that still sends it must not keep it.
    const pipeline = cleanPipeline({ detectReposts: false, commute: true, searchQueries: true });
    assert.equal(Object.hasOwn(pipeline, "searchQueries"), false);
    const calls = [];
    const result = executeJob(temp, { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline }, {
      env: {},
      spawnFn: (_command, args) => {
        calls.push(args);
        return { status: 0, stdout: "New offers added: 0\n", stderr: "" };
      },
    });
    assert.equal(result.state, "success");
    assert.deepEqual(calls.map((args) => args[0]), ["scan.mjs"]);
    assert.equal(calls.flat().includes("--search-queries"), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
