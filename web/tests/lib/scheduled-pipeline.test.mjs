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
  cleanScope,
  scanScope,
  pipelineMessage,
  postScanSteps,
  releaseScanLock,
} from "../../src/lib/scheduled-pipeline.mjs";
import * as yaml from "js-yaml";
import { buildScanCommand, executeJob, migrateScanScope } from "../../scripts/scheduled-jobs-runner.mjs";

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

const BROAD_PORTALS = [
  "title_filter:",
  "  positive: [engineer]",
  "location_filter: {}",
  "tracked_companies:",
  "  - name: Acme",
  "    careers_url: https://jobs.example.test/acme",
  "search_queries:",
  "  - name: Remote platform roles",
  "    query: platform engineer remote",
  "    enabled: true",
  "",
].join("\n");

function broadRoot(prefix, portals = BROAD_PORTALS) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.writeFileSync(path.join(temp, "portals.yml"), portals, "utf8");
  return temp;
}

const CLAUDE_ENV = { CAREER_OPS_CLI: "claude" };

test("scan flags reach scan.mjs and leave the full-board scan alone", () => {
  const root = broadRoot("career-ops-scope-flags-");
  try {
    const pipeline = cleanPipeline({ verify: true });
    assert.deepEqual(buildScanCommand({ engine: "portals", scope: "broad", filters: { sinceDays: 3 }, pipeline }, root, CLAUDE_ENV).args,
      ["--since", "3", "--quiet", "--verify", "--search-queries"]);
    assert.equal(buildScanCommand({ engine: "full", filters: {}, pipeline }, root, CLAUDE_ENV).args.includes("--verify"), false);
    assert.equal(buildScanCommand({ engine: "full", filters: {}, pipeline }, root, CLAUDE_ENV).args.includes("--search-queries"), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("search scope: a portals job is broad unless it says company-only, and bad values are refused", () => {
  assert.equal(scanScope({ engine: "portals" }), "broad");
  assert.equal(scanScope({ engine: "portals", scope: "broad" }), "broad");
  assert.equal(scanScope({ engine: "portals", scope: "company-only" }), "company-only");
  assert.equal(scanScope({ engine: "portals", pipeline: { searchQueries: false } }), "broad");
  assert.equal(scanScope({ engine: "full" }), "broad");
  assert.equal(cleanScope(undefined, "company-only"), "company-only");
  assert.equal(cleanScope("broad", "company-only"), "broad");
  assert.equal(cleanScope("company-only"), "company-only");
  assert.throws(() => cleanScope("everything"), /Invalid search scope/);
  assert.throws(() => cleanScope(true), /Invalid search scope/);
});

test("a scheduler-triggered broad scan runs the portals.yml search queries beyond the tracked list", () => {
  const root = broadRoot("career-ops-scope-broad-");
  try {
    let args = [];
    let overlay = null;
    const result = executeJob(root, { id: JOB_ID, engine: "portals", scope: "broad", filters: {}, timezone: "UTC" }, {
      env: CLAUDE_ENV,
      spawnFn: (_node, command, options) => {
        args = command;
        overlay = yaml.load(fs.readFileSync(options.env.CAREER_OPS_PORTALS, "utf8"));
        return { status: 0, stdout: "New offers added: 4", stderr: "" };
      },
    });
    assert.equal(result.state, "success");
    assert.equal(args[0], "scan.mjs");
    assert.equal(args.includes("--search-queries"), true);
    assert.deepEqual(overlay.search_queries.map((entry) => entry.query), ["platform engineer remote"]);
    assert.deepEqual(overlay.tracked_companies.map((entry) => entry.name), ["Acme"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a saved job with no scope and searchQueries off is broad and runs the search queries", () => {
  const root = broadRoot("career-ops-scope-legacy-");
  try {
    let args = [];
    executeJob(root, { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline: { verify: true, searchQueries: false } }, {
      env: CLAUDE_ENV,
      spawnFn: (_node, command) => {
        if (command[0] === "scan.mjs") args = command;
        return { status: 0, stdout: "New offers added: 0", stderr: "" };
      },
    });
    assert.equal(args.includes("--search-queries"), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a company-only scan stays on the tracked list and never runs search queries", () => {
  const root = broadRoot("career-ops-scope-company-");
  try {
    for (const pipeline of [undefined, { verify: true, searchQueries: true }]) {
      let args = [];
      const result = executeJob(root, { id: JOB_ID, engine: "portals", scope: "company-only", filters: {}, timezone: "UTC", pipeline }, {
        env: CLAUDE_ENV,
        spawnFn: (_node, command) => {
          if (command[0] === "scan.mjs") args = command;
          return { status: 0, stdout: "New offers added: 1", stderr: "" };
        },
      });
      assert.equal(result.state, "success");
      assert.equal(args[0], "scan.mjs");
      assert.equal(args.includes("--search-queries"), false);
      assert.doesNotMatch(result.message, /search quer/i);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a broad scan with no search queries or no claude CLI checks saved companies and says so", () => {
  const empty = broadRoot("career-ops-scope-empty-", "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n");
  const withQueries = broadRoot("career-ops-scope-cli-");
  try {
    const job = { id: JOB_ID, engine: "portals", scope: "broad", filters: {}, timezone: "UTC" };
    const none = buildScanCommand(job, empty, CLAUDE_ENV);
    assert.equal(none.args.includes("--search-queries"), false);
    assert.match(none.note, /no search_queries/);
    const codex = buildScanCommand(job, withQueries, { CAREER_OPS_CLI: "codex" });
    assert.equal(codex.args.includes("--search-queries"), false);
    assert.match(codex.note, /claude CLI/);
    const result = executeJob(empty, job, {
      env: CLAUDE_ENV,
      spawnFn: () => ({ status: 0, stdout: "New offers added: 2", stderr: "" }),
    });
    assert.equal(result.state, "success");
    assert.match(result.message, /no search_queries/);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
    fs.rmSync(withQueries, { recursive: true, force: true });
  }
});

test("the store migration marks unscoped saved-company jobs broad and drops the old search flag", () => {
  const store = {
    jobs: [
      { id: "a", engine: "portals", pipeline: { verify: true, searchQueries: false, refresh: true } },
      { id: "b", engine: "portals", scope: "company-only", pipeline: { searchQueries: false } },
      { id: "c", engine: "full" },
      { id: "d", engine: "portals", scope: "broad" },
    ],
    runs: [],
    queue: [],
  };
  assert.equal(migrateScanScope(store), 1);
  assert.equal(store.jobs[0].scope, "broad");
  assert.deepEqual(store.jobs[0].pipeline, { verify: true, refresh: true });
  assert.equal(store.jobs[1].scope, "company-only");
  assert.equal(store.jobs[2].scope, undefined);
  assert.equal(store.jobs[3].scope, "broad");
  assert.equal(migrateScanScope(store), 0);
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
  const job = { id: JOB_ID, engine: "portals", scope: "company-only", filters: {}, timezone: "UTC", pipeline };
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

test("a retired searchQueries switch is not stored and cannot widen a company-only job", () => {
  const root = broadRoot("career-ops-scope-retired-");
  try {
    const pipeline = cleanPipeline({ verify: true, searchQueries: true });
    assert.equal(Object.hasOwn(pipeline, "searchQueries"), false);
    const { args } = buildScanCommand({ engine: "portals", scope: "company-only", filters: {}, pipeline }, root, CLAUDE_ENV);
    assert.doesNotMatch(args.join(" "), /--search-queries/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
