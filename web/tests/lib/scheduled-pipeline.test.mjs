import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  acquireScanLock,
  cleanFullScan,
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
  const base = { verify: true, searchQueries: false, detectReposts: false, liveness: false, archivePostings: false, refresh: false };
  assert.equal(cleanPipeline(undefined, base), base);
  assert.equal(cleanPipeline(null, base), undefined);
  assert.throws(() => cleanPipeline([], base), /Invalid pipeline steps/);
  assert.throws(() => cleanPipeline({ score: { model: "a b" } }), /Invalid scoring model/);
  assert.deepEqual(cleanPipeline({ verify: true, verifyx: true, score: { model: "claude-haiku-5-5", limit: 9999, livenessGate: true } }), {
    verify: true,
    searchQueries: false,
    detectReposts: true,
    liveness: false,
    archivePostings: false,
    refresh: false,
    score: { model: "claude-haiku-5-5", limit: 500, livenessGate: true, resumePaused: false },
  });
  assert.equal(cleanPipeline({ score: {} }).score.limit, 20);
});

test("scan flags reach scan.mjs and leave the full-board scan alone", () => {
  const pipeline = cleanPipeline({ verify: true, searchQueries: true });
  assert.deepEqual(buildScanCommand({ engine: "portals", filters: { sinceDays: 3 }, pipeline }).args,
    ["--since", "3", "--quiet", "--verify", "--search-queries"]);
  assert.equal(buildScanCommand({ engine: "full", filters: {}, pipeline }).args.includes("--verify"), false);
});

test("full scan options keep the stored value when omitted, clear on null, and reject bad vendors", () => {
  const base = { skipVendors: ["paylocity"], liveness: true, report: true };
  assert.equal(cleanFullScan(undefined, base), base);
  assert.equal(cleanFullScan(null, base), undefined);
  assert.deepEqual(cleanFullScan({ skipVendors: [" Paylocity ", "paylocity"], liveness: true, junk: 1 }), {
    skipVendors: ["paylocity"],
    liveness: true,
    report: false,
  });
  assert.throws(() => cleanFullScan([]), /Invalid full scan options/);
  assert.throws(() => cleanFullScan({ vendors: "workday" }), /Invalid vendor list/);
  assert.throws(() => cleanFullScan({ skipVendors: ["a b"] }), /Invalid skipped vendor list/);
  assert.throws(() => cleanFullScan({ vendors: ["--json"] }), /Invalid vendor list/);
});

test("a job with full scan options runs the reverse-ATS sweep command", () => {
  const root = path.join(os.tmpdir(), "career-ops-fullscan-root");
  const fullScan = { skipVendors: ["paylocity"], liveness: true, report: true };
  assert.deepEqual(buildScanCommand({ engine: "full", filters: { sinceDays: 30 }, fullScan }, root), {
    script: "scan-ats-full.mjs",
    args: ["--since", "30", "--skip-vendors", "paylocity", "--liveness", "--md-out", path.join(root, "reverse-ats-digests"), "--json"],
  });
  assert.deepEqual(buildScanCommand({ engine: "full", filters: { sinceDays: 7 }, fullScan: { vendors: ["paylocity"], liveness: false, report: false } }, root).args, [
    "--since", "7", "--vendors", "paylocity", "--json",
  ]);
  assert.deepEqual(buildScanCommand({ engine: "portals", filters: { sinceDays: 7 }, fullScan }, root).script, "scan.mjs");
  assert.deepEqual(buildScanCommand({ engine: "full", filters: { sinceDays: 5, ats: ["lever"] } }, root).args, [
    "--since", "5", "--ats", "lever", "--limit", "150", "--json",
  ]);
});

test("executeJob hands the engine the sweep flags with the digest under the data root", () => {
  const temp = tempRoot("career-ops-fullscan-");
  try {
    let args = [];
    const result = executeJob(temp, {
      id: JOB_ID,
      engine: "full",
      filters: { sinceDays: 30 },
      timezone: "UTC",
      fullScan: { skipVendors: ["paylocity"], liveness: true, report: true },
    }, {
      spawnFn: (_node, command) => {
        args = command;
        return { status: 0, stdout: JSON.stringify({ postingsKept: 2 }), stderr: "" };
      },
    });
    assert.equal(result.state, "success");
    assert.equal(result.rolesFound, 2);
    assert.equal(args[0], "scan-ats-full.mjs");
    assert.equal(args[args.indexOf("--md-out") + 1], path.join(temp, "reverse-ats-digests"));
    assert.equal(args.includes("--ats"), false);
    assert.equal(args.includes("--limit"), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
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
    assert.deepEqual(steps.map((step) => step.name), ["reposts", "liveness", "scoring", "paused rows", "archive", "refresh", "refresh", "refresh", "refresh"]);
    assert.deepEqual(steps[2].args, ["batch/batch-runner.sh", "--model", "claude-haiku-5-5", "--limit", "40", "--liveness-gate"]);
    assert.equal(steps[3].args.at(-1), "--resume-paused");
    assert.deepEqual(steps.filter((step) => step.scanLock).map((step) => step.name), ["liveness"]);
    assert.deepEqual(steps[1].args.slice(-2), ["--uncertain-ok", "--expired-ok"]);
    assert.deepEqual(steps.find((step) => step.name === "archive").args, ["archive-posting.mjs", "--pipeline", "--failures-ok"]);
    assert.deepEqual(steps.filter((step) => !step.optional).map((step) => step.name), ["scoring", "refresh", "refresh", "refresh", "refresh"]);

    fs.mkdirSync(path.join(codeRoot, "batch"));
    fs.writeFileSync(path.join(codeRoot, "batch", "pipeline-to-batch-input.mjs"), "", "utf8");
    assert.deepEqual(postScanSteps({ pipeline }, codeRoot).slice(2, 4).map((step) => step.name), ["batch input", "scoring"]);
    assert.deepEqual(postScanSteps({}, codeRoot), []);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
  }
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
