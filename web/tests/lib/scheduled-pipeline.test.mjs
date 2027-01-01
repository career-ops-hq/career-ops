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
  cleanScope,
  scanScope,
  resolveScope,
  pipelineMessage,
  postScanSteps,
  releaseScanLock,
  runNowTimeoutMs,
  laneInbox,
  runNowPlan,
  STEP_TIMEOUT_MS,
} from "../../src/lib/scheduled-pipeline.mjs";
import * as yaml from "js-yaml";
import { buildScanCommand, executeJob, migrateScanScope, removeOverlay, requestedSteps } from "../../scripts/scheduled-jobs-runner.mjs";

// A lane exported by the developer's shell must not change what a test expects.
delete process.env.CAREER_OPS_PIPELINE;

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
  // Scheduled scoring waits for #2876: a timer cannot watch a batch run.
  assert.deepEqual(cleanPipeline({ verify: true, verifyx: true, score: { limit: 9999 } }), {
    verify: true,
    detectReposts: true,
    liveness: false,
    archivePostings: false,
    refresh: false,
    commute: false,
  });
});

test("a job stored with a score step runs no batch", () => {
  const codeRoot = fileURLToPath(new URL("../../..", import.meta.url));
  const pipeline = { detectReposts: true, score: { limit: 5, resumePaused: true } };
  assert.deepEqual(postScanSteps({ pipeline }, codeRoot).map((step) => step.name), ["reposts"]);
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

test("search scope: a portals job is broad unless it names a narrower scope, and bad values are refused", () => {
  assert.equal(scanScope({ engine: "portals" }), "broad");
  assert.equal(scanScope({ engine: "portals", scope: "broad" }), "broad");
  assert.equal(scanScope({ engine: "portals", scope: "company-only" }), "company-only");
  assert.equal(scanScope({ engine: "portals", scope: "no-web-search" }), "no-web-search");
  assert.equal(scanScope({ engine: "portals", pipeline: { searchQueries: false } }), "broad");
  assert.equal(scanScope({ engine: "full" }), "broad");
  assert.equal(cleanScope(undefined, "company-only"), "company-only");
  assert.equal(cleanScope("broad", "company-only"), "broad");
  assert.equal(cleanScope("company-only"), "company-only");
  assert.equal(cleanScope("no-web-search"), "no-web-search");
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

test("a broad scan with no search queries or no claude CLI says that no web searches ran", () => {
  const empty = broadRoot("career-ops-scope-empty-", "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n");
  const withQueries = broadRoot("career-ops-scope-cli-");
  try {
    const job = { id: JOB_ID, engine: "portals", scope: "broad", filters: {}, timezone: "UTC" };
    const none = buildScanCommand(job, empty, CLAUDE_ENV);
    assert.equal(none.args.includes("--search-queries"), false);
    assert.match(none.note, /no search_queries, so no web searches ran/);
    // Job boards and the career-ops index stay in a broad scan, so the note must not say otherwise.
    assert.doesNotMatch(none.note, /saved companies/);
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

test("the store migration turns off only the web searches of unscoped saved-company jobs and drops the old search flag", () => {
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
  assert.equal(store.jobs[0].scope, "no-web-search");
  assert.deepEqual(store.jobs[0].pipeline, { verify: true, refresh: true });
  assert.equal(store.jobs[1].scope, "company-only");
  assert.equal(store.jobs[2].scope, undefined);
  assert.equal(store.jobs[3].scope, "broad");
  assert.equal(migrateScanScope(store), 0);
});

test("only a new saved-company job defaults to broad", () => {
  assert.equal(resolveScope(undefined, undefined), "broad");
  assert.equal(resolveScope(undefined, { engine: "full" }), "broad");
  assert.equal(resolveScope(undefined, { engine: "portals" }), "no-web-search");
  assert.equal(resolveScope(undefined, { engine: "portals", scope: "broad" }), "broad");
  assert.equal(resolveScope(undefined, { engine: "portals", scope: "no-web-search" }), "no-web-search");
  assert.equal(resolveScope("broad", { engine: "portals" }), "broad");
});

test("follow-up steps run in pipeline order with their flags", () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-pipeline-code-"));
  try {
    const pipeline = cleanPipeline({
      detectReposts: true,
      liveness: true,
      archivePostings: true,
      refresh: true,
    });
    const steps = postScanSteps({ pipeline }, codeRoot, undefined, "");
    assert.deepEqual(steps.map((step) => step.name), ["reposts", "liveness", "archive"]);
    assert.deepEqual(steps.filter((step) => step.scanLock).map((step) => step.name), ["liveness"]);
    assert.deepEqual(steps[1].args.slice(-2), ["--uncertain-ok", "--expired-ok"]);
    assert.deepEqual(steps.find((step) => step.name === "archive").args, ["archive-posting.mjs", "--pipeline", "--failures-ok"]);
    assert.deepEqual(steps.filter((step) => !step.optional), []);


    const refreshScripts = ["reconcile-pipeline.mjs", "build-features.mjs", "rescore.mjs", "shortlist.mjs"];
    for (const script of refreshScripts) fs.writeFileSync(path.join(codeRoot, script), "", "utf8");
    const refresh = postScanSteps({ pipeline }, codeRoot).filter((step) => step.name.startsWith("refresh:"));
    assert.deepEqual(refresh.map((step) => step.name), refreshScripts.map((script) => `refresh:${script}`));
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
  });
  const steps = postScanSteps({ pipeline }, repoRoot);
  assert.deepEqual([...new Set(steps.map((step) => step.name.split(":")[0]))], ["reposts", "liveness", "archive", "refresh"]);
  assert.deepEqual(steps.map((step) => step.args[0]).filter((script) => !fs.existsSync(path.join(repoRoot, script))), []);
  const scanSource = fs.readFileSync(path.join(repoRoot, "scan.mjs"), "utf8");
  const scanFlags = buildScanCommand({ engine: "portals", filters: {}, pipeline }).args.filter((arg) => arg.startsWith("--"));
  assert.deepEqual(scanFlags.filter((flag) => !scanSource.includes(`'${flag}'`)), []);
});

test("a job runs its steps after a good scan, skips past optional failures and stops at a required one", () => {
  const temp = tempRoot("career-ops-pipeline-run-");
  const pipeline = cleanPipeline({ detectReposts: true, archivePostings: true, refresh: true });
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
    assert.ok(calls.includes("reconcile-pipeline.mjs"));
    calls.length = 0;
    const refreshFailed = executeJob(temp, job, {
      env: {},
      spawnFn: (command, args) => {
        calls.push(args[0]);
        if (args[0] === "scan.mjs") return { status: 0, stdout: "New offers added: 0\n", stderr: "" };
        return { status: args[0] === "reconcile-pipeline.mjs" ? 1 : 0 };
      },
    });
    assert.equal(refreshFailed.state, "failed");
    assert.match(refreshFailed.message, /Follow-up step failed: refresh\./);
    assert.equal(calls.at(-1), "reconcile-pipeline.mjs", "a failed required step stops the run");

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
    const pipeline = cleanPipeline({ commute: true, liveness: true });
    const steps = postScanSteps({ pipeline }, codeRoot, on);
    assert.deepEqual(steps.map((step) => step.name), ["reposts", "liveness", "commute"]);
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

test("an unreadable plugins.yml keeps the commute step, so the run names it", () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-pipeline-code-"));
  const dataRoot = commuteRoot(true);
  fs.writeFileSync(path.join(dataRoot, "config", "plugins.yml"), "plugins: [unclosed\n", "utf8");
  try {
    const pipeline = cleanPipeline({ commute: true });
    assert.equal(postScanSteps({ pipeline }, codeRoot, dataRoot).some((step) => step.name === "commute"), true);
  } finally {
    for (const dir of [codeRoot, dataRoot]) fs.rmSync(dir, { recursive: true, force: true });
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

test("a board added while the scan runs waits for the next run, so the request budget covers every step", () => {
  const temp = tempRoot("career-ops-dayforce-midrun-");
  try {
    const job = { id: JOB_ID, engine: "portals", scope: "company-only", filters: {}, timezone: "UTC" };
    const calls = [];
    const result = executeJob(temp, job, {
      env: {},
      spawnFn: (command, args) => {
        calls.push(args[0]);
        fs.appendFileSync(path.join(temp, "portals.yml"), "dayforce_boards:\n  - name: Example Health\n    tenant: examplehealth\n", "utf8");
        return { status: 0, stdout: "New offers added: 0\n", stderr: "" };
      },
    });
    assert.equal(result.state, "success");
    assert.deepEqual(calls, ["scan.mjs"]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a board added while the run waits for the scan lock also waits for the next run", () => {
  const temp = tempRoot("career-ops-dayforce-lockwait-");
  try {
    const job = { id: JOB_ID, engine: "portals", scope: "company-only", filters: {}, timezone: "UTC" };
    const calls = [];
    const result = executeJob(temp, job, {
      env: { CAREER_OPS_SCAN_LOCK_FILE: path.join(temp, "scan.lock") },
      spawnFn: (command, args) => {
        if (command === "flock") {
          fs.appendFileSync(path.join(temp, "portals.yml"), "dayforce_boards:\n  - name: Example Health\n    tenant: examplehealth\n", "utf8");
        } else {
          calls.push(args[0]);
        }
        return { status: 0, stdout: "New offers added: 0\n", stderr: "" };
      },
    });
    assert.equal(result.state, "success");
    assert.deepEqual(calls, ["scan.mjs"]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("batch input, refresh and archive follow the lane inbox", () => {
  const before = process.env.CAREER_OPS_PIPELINE;
  process.env.CAREER_OPS_PIPELINE = "data/lane.md";
  try {
    const pipeline = cleanPipeline({ refresh: true });
    const steps = postScanSteps({ engine: "portals", pipeline }, fileURLToPath(new URL("../../..", import.meta.url)));
    const args = (script) => steps.find((candidate) => candidate.args[0] === script).args.slice(1);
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

test("the scan writes the lane the follow-up steps were planned with", () => {
  const temp = tempRoot("career-ops-lane-planned-");
  try {
    const dotenv = path.join(temp, ".env");
    fs.writeFileSync(dotenv, "CAREER_OPS_PIPELINE=data/lane.md\n", "utf8");
    const job = { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline: cleanPipeline({ detectReposts: false, archivePostings: true }) };
    const seen = [];
    executeJob(temp, job, {
      env: { CAREER_OPS_SCAN_LOCK_FILE: path.join(temp, "scan.lock") },
      spawnFn: (command, args, options) => {
        // The .env is edited while the runner waits for the lock.
        if (command === "flock") fs.writeFileSync(dotenv, "CAREER_OPS_PIPELINE=data/other.md\n", "utf8");
        else seen.push([args[0], options.env.CAREER_OPS_PIPELINE]);
        return { status: 0, stdout: args[0] === "scan.mjs" ? "New offers added: 1\n" : "", stderr: "" };
      },
    });
    assert.deepEqual(seen, [["scan.mjs", "data/lane.md"], ["archive-posting.mjs", "data/lane.md"]]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("Run now passes the steps it budgeted, so a board added before the runner plans waits", () => {
  const temp = tempRoot("career-ops-run-now-plan-");
  const codeRoot = fileURLToPath(new URL("../../..", import.meta.url));
  try {
    const job = { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline: cleanPipeline({ detectReposts: false, archivePostings: true }) };
    const plan = runNowPlan(1_000, job, codeRoot, temp, {});
    assert.equal(plan.timeoutMs, 1_000 + STEP_TIMEOUT_MS);
    fs.appendFileSync(path.join(temp, "portals.yml"), "dayforce_boards:\n  - name: Example Health\n    tenant: examplehealth\n", "utf8");
    const run = (runnerArgs) => {
      const scripts = [];
      executeJob(temp, job, {
        env: {},
        plannedSteps: requestedSteps(["--job", JOB_ID, ...runnerArgs]),
        spawnFn: (_command, args) => {
          scripts.push(args[0]);
          return { status: 0, stdout: args[0] === "scan.mjs" ? "New offers added: 1\n" : "", stderr: "" };
        },
      });
      return scripts;
    };
    assert.deepEqual(run(plan.runnerArgs), ["scan.mjs", "archive-posting.mjs"]);
    // A runner started by hand plans for itself; an empty plan runs no step.
    assert.deepEqual(run([]), ["scan.mjs", "scan-dayforce.mjs", "archive-posting.mjs"]);
    assert.deepEqual(run(["--steps", ""]), ["scan.mjs"]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("Run now waits for the follow-up steps and the scan lock, not only the scan", () => {
  const codeRoot = fileURLToPath(new URL("../../..", import.meta.url));
  const base = 76 * 60_000;
  assert.equal(runNowTimeoutMs(base, { engine: "portals" }, codeRoot, undefined, {}), base);
  const job = { engine: "portals", pipeline: cleanPipeline({ liveness: true }) };
  const steps = postScanSteps(job, codeRoot).length;
  assert.equal(runNowTimeoutMs(base, job, codeRoot, undefined, {}), base + steps * STEP_TIMEOUT_MS);
  assert.equal(
    runNowTimeoutMs(base, job, codeRoot, undefined, { CAREER_OPS_SCAN_LOCK_FILE: "scan.lock", CAREER_OPS_SCAN_LOCK_WAIT_MINUTES: "10" }),
    base + 10 * 60_000 + steps * STEP_TIMEOUT_MS,
  );
});

test("a Dayforce board that could not be read is named in the run message", () => {
  const temp = tempRoot("career-ops-dayforce-partial-");
  try {
    fs.appendFileSync(path.join(temp, "portals.yml"), "dayforce_boards:\n  - name: Example Health\n    tenant: examplehealth\n", "utf8");
    const job = { id: JOB_ID, engine: "portals", scope: "company-only", filters: {}, timezone: "UTC" };
    const run = (dayforce) => executeJob(temp, job, {
      env: {},
      spawnFn: (_command, args) => ({ status: 0, stdout: args[0] === "scan.mjs" ? "New offers added: 1\n" : dayforce, stderr: "" }),
    });
    const partial = run("New offers:         0\n\nErrors (2):\n");
    assert.equal(partial.state, "success");
    assert.match(partial.message, /Dayforce could not read 2 boards\./);
    assert.doesNotMatch(run("New offers:         0\n").message, /could not read/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("the Dayforce step reads the job's filters and its additions count as roles", () => {
  const temp = tempRoot("career-ops-dayforce-overlay-");
  try {
    fs.appendFileSync(path.join(temp, "portals.yml"), "dayforce_boards:\n  - name: Example Health\n    tenant: examplehealth\n", "utf8");
    const job = { id: JOB_ID, engine: "portals", scope: "company-only", filters: { positive: ["designer"] }, timezone: "UTC" };
    let overlay;
    let seen;
    const result = executeJob(temp, job, {
      env: {},
      spawnFn: (command, args, options) => {
        if (args[0] === "scan.mjs") return { status: 0, stdout: "New offers added: 1\n", stderr: "" };
        overlay = options.env.CAREER_OPS_PORTALS;
        seen = fs.readFileSync(overlay, "utf8");
        return { status: 0, stdout: "New offers:         3\n" };
      },
    });
    assert.match(seen, /designer/);
    assert.equal(fs.existsSync(overlay), false);
    assert.equal(result.rolesFound, 4);
    assert.match(result.message, /Dayforce added 3 roles\./);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a portals.yml that cannot be parsed keeps the Dayforce step, so the run names it", () => {
  const temp = tempRoot("career-ops-dayforce-broken-");
  try {
    fs.writeFileSync(path.join(temp, "portals.yml"), "dayforce_boards: [\n", "utf8");
    assert.deepEqual(postScanSteps({ engine: "portals" }, temp, temp).map((step) => step.name), ["dayforce"]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("Run now waits for a scan limit longer than the route budget, within the timer range", () => {
  const codeRoot = fileURLToPath(new URL('../../..', import.meta.url));
  const base = 76 * 60_000;
  assert.equal(runNowTimeoutMs(base, { engine: 'portals', scanTimeoutMinutes: 90 }, codeRoot, undefined, {}), 271 * 60_000);
  assert.equal(runNowTimeoutMs(base, { engine: 'portals', scanTimeoutMinutes: 30 }, codeRoot, undefined, {}), 91 * 60_000);
  // Each of the three scan attempts gets the limit, wherever it is set.
  assert.equal(runNowTimeoutMs(base, { engine: 'portals' }, codeRoot, undefined, { CAREER_OPS_SCHEDULED_SCAN_TIMEOUT_MINUTES: '90' }), 271 * 60_000);
  assert.equal(runNowTimeoutMs(base, { engine: 'portals' }, codeRoot, undefined, { CAREER_OPS_SCAN_LOCK_FILE: 'l', CAREER_OPS_SCAN_LOCK_WAIT_MINUTES: '40000' }), 2147483647);
});

test('the lane set in the data-root .env reaches the follow-up steps', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-env-'));
  try {
    fs.writeFileSync(path.join(dir, '.env'), '# lane\nCAREER_OPS_PIPELINE="data/lane.md"\n');
    assert.equal(laneInbox(dir, fileURLToPath(new URL("../../..", import.meta.url)), {}), 'data/lane.md');
    assert.equal(laneInbox(dir, fileURLToPath(new URL("../../..", import.meta.url)), { CAREER_OPS_PIPELINE: 'data/mine.md' }), 'data/mine.md');
    assert.equal(laneInbox(path.join(dir, 'none'), fileURLToPath(new URL("../../..", import.meta.url)), {}), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed overlay removal is logged, not thrown", () => {
  const rm = () => { throw Object.assign(new Error("EACCES: denied"), { code: "EACCES" }); };
  const logged = [];
  assert.doesNotThrow(() => removeOverlay("data/tmp/x.yml", rm, (line) => logged.push(line)));
  assert.match(logged.join(""), /data\/tmp\/x\.yml.*EACCES/);
});

test('follow-up steps use the lane set only in the data-root .env', () => {
  const temp = tempRoot('career-ops-lane-steps-');
  const saved = process.env.CAREER_OPS_PIPELINE;
  delete process.env.CAREER_OPS_PIPELINE;
  try {
    fs.writeFileSync(path.join(temp, '.env'), 'CAREER_OPS_PIPELINE=data/lane.md\n');
    const job = { id: JOB_ID, engine: 'portals', filters: {}, timezone: 'UTC', pipeline: cleanPipeline({ detectReposts: false, refresh: true }) };
    const seen = [];
    executeJob(temp, job, {
      env: {},
      spawnFn: (_command, args, options) => {
        seen.push([args[0], options.env.CAREER_OPS_PIPELINE]);
        return { status: 0, stdout: args[0] === 'scan.mjs' ? 'New offers added: 1\n' : '', stderr: '' };
      },
    });
    // reconcile-pipeline.mjs takes the lane from this variable.
    assert.deepEqual(seen.find(([script]) => script === 'reconcile-pipeline.mjs'), ['reconcile-pipeline.mjs', 'data/lane.md']);
  } finally {
    if (saved !== undefined) process.env.CAREER_OPS_PIPELINE = saved;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("the lane is read once, before the scan, and reaches the scanner and the archive step", () => {
  const temp = tempRoot("career-ops-lane-run-");
  try {
    fs.writeFileSync(path.join(temp, ".env"), "CAREER_OPS_PIPELINE=data/old.md\nCAREER_OPS_PIPELINE=data/lane.md#mine\n");
    const job = { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline: cleanPipeline({ detectReposts: false, archivePostings: true }) };
    const seen = [];
    executeJob(temp, job, {
      env: {},
      spawnFn: (_command, args, options) => {
        seen.push([args[0], options.env.CAREER_OPS_PIPELINE]);
        if (args[0] !== "scan.mjs") return { status: 0, stdout: "", stderr: "" };
        fs.writeFileSync(path.join(temp, ".env"), "CAREER_OPS_PIPELINE=data/changed.md\n");
        return { status: 0, stdout: "New offers added: 1\n", stderr: "" };
      },
    });
    assert.deepEqual(seen, [["scan.mjs", "data/lane.md"], ["archive-posting.mjs", "data/lane.md"]]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("an exported empty CAREER_OPS_PIPELINE keeps the default inbox", () => {
  const temp = tempRoot("career-ops-lane-empty-");
  try {
    fs.writeFileSync(path.join(temp, ".env"), "CAREER_OPS_PIPELINE=data/lane.md\n");
    assert.equal(laneInbox(temp, fileURLToPath(new URL("../../..", import.meta.url)), { CAREER_OPS_PIPELINE: "" }), "");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("inverse: with no lane or scan limit set, an empty lane is passed down and the budget stays", () => {
  const temp = tempRoot("career-ops-lane-none-");
  try {
    const job = { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline: cleanPipeline({ detectReposts: false, archivePostings: true }) };
    const seen = [];
    executeJob(temp, job, {
      env: {},
      spawnFn: (_command, args, options) => {
        seen.push(options.env.CAREER_OPS_PIPELINE);
        return { status: 0, stdout: args[0] === "scan.mjs" ? "New offers added: 1\n" : "", stderr: "" };
      },
    });
    assert.deepEqual(seen, ["", ""]);
    assert.equal(runNowTimeoutMs(76 * 60_000, { engine: "portals" }, temp, undefined, {}), 76 * 60_000);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("the archive step takes the scan lock again", () => {
  const codeRoot = fileURLToPath(new URL("../../..", import.meta.url));
  const steps = postScanSteps({ engine: "portals", pipeline: cleanPipeline({ archivePostings: true }) }, codeRoot);
  assert.deepEqual(steps.filter((step) => step.relock).map((step) => step.name), ["archive"]);
  const env = { CAREER_OPS_SCAN_LOCK_FILE: "l", CAREER_OPS_SCAN_LOCK_WAIT_MINUTES: "10" };
  const base = 76 * 60_000;
  const job = { engine: "portals", pipeline: cleanPipeline({ detectReposts: false, archivePostings: true }) };
  assert.equal(runNowTimeoutMs(base, job, codeRoot, undefined, env), base + 20 * 60_000 + STEP_TIMEOUT_MS);
});

test("a lane added to .env during the scan does not move the later steps", () => {
  const temp = tempRoot("career-ops-lane-late-");
  try {
    const job = { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline: cleanPipeline({ detectReposts: false, archivePostings: true }) };
    const seen = [];
    executeJob(temp, job, {
      env: {},
      spawnFn: (_command, args, options) => {
        seen.push(options.env.CAREER_OPS_PIPELINE);
        if (args[0] === "scan.mjs") fs.writeFileSync(path.join(temp, ".env"), "CAREER_OPS_PIPELINE=data/late.md\n");
        return { status: 0, stdout: args[0] === "scan.mjs" ? "New offers added: 1\n" : "", stderr: "" };
      },
    });
    assert.deepEqual(seen, ["", ""]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("Run now covers three attempts of the job's scan limit and never overflows the timer", () => {
  const codeRoot = fileURLToPath(new URL("../../..", import.meta.url));
  const base = 76 * 60_000;
  assert.equal(runNowTimeoutMs(base, { engine: "portals", scanTimeoutMinutes: 120 }, codeRoot, undefined, {}), 361 * 60_000);
  assert.equal(runNowTimeoutMs(base, { engine: "portals", scanTimeoutMinutes: 10 }, codeRoot, undefined, {}), base);
  const env = { CAREER_OPS_SCAN_LOCK_FILE: "l", CAREER_OPS_SCAN_LOCK_WAIT_MINUTES: "36000" };
  assert.equal(runNowTimeoutMs(base, { engine: "portals" }, codeRoot, undefined, env), 2_147_483_647);
});

test("an archive step that cannot take the lock again keeps the scan's role count", () => {
  const temp = tempRoot("career-ops-relock-busy-");
  try {
    const job = { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline: cleanPipeline({ detectReposts: false, archivePostings: true }) };
    let locks = 0;
    const result = executeJob(temp, job, {
      env: { CAREER_OPS_SCAN_LOCK_FILE: path.join(temp, "scan.lock") },
      spawnFn: (command, args) => {
        if (command === "flock") return { status: locks++ === 0 ? 0 : 75 };
        return { status: 0, stdout: args[0] === "scan.mjs" ? "New offers added: 3\n" : "", stderr: "" };
      },
    });
    assert.equal(locks, 2);
    assert.equal(result.rolesFound, 3);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a backtick-quoted lane in .env reads as dotenv reads it", () => {
  const temp = tempRoot("career-ops-lane-backtick-");
  try {
    fs.writeFileSync(path.join(temp, ".env"), "CAREER_OPS_PIPELINE=`data/lane.md`\n");
    assert.equal(laneInbox(temp, fileURLToPath(new URL("../../..", import.meta.url)), {}), "data/lane.md");
    fs.writeFileSync(path.join(temp, ".env"), "CAREER_OPS_PIPELINE=data/`lane`.md\n");
    assert.equal(laneInbox(temp, fileURLToPath(new URL("../../..", import.meta.url)), {}), "data/`lane`.md");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("the scanner inherits the shared lock, so it stays held if the runner is killed", () => {
  const temp = tempRoot("career-ops-pipeline-lockfd-");
  const lockFile = path.join(temp, "scan.lock");
  try {
    let lockFd;
    let scanStdio;
    executeJob(temp, { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC" }, {
      env: { CAREER_OPS_SCAN_LOCK_FILE: lockFile },
      spawnFn: (command, args, options) => {
        if (command === "flock") lockFd = options.stdio[3];
        if (args[0] === "scan.mjs") scanStdio = options.stdio;
        return { status: 0, stdout: "New offers added: 0\n", stderr: "" };
      },
    });
    assert.equal(typeof lockFd, "number");
    assert.equal(scanStdio?.[3], lockFd);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("job-board follow-ups inherit the shared lock, so it stays held if the runner is killed", () => {
  const temp = tempRoot("career-ops-pipeline-steplockfd-");
  const lockFile = path.join(temp, "scan.lock");
  try {
    let lockFd;
    const inherited = {};
    executeJob(temp, { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline: cleanPipeline({ liveness: true, archivePostings: true }) }, {
      env: { CAREER_OPS_SCAN_LOCK_FILE: lockFile },
      spawnFn: (command, args, options) => {
        if (command === "flock") lockFd = options.stdio[3];
        else inherited[args[0]] = options.stdio[3] !== undefined && options.stdio[3] === lockFd;
        return { status: 0, stdout: "New offers added: 0\n", stderr: "" };
      },
    });
    assert.equal(inherited["check-liveness.mjs"], true);
    assert.equal(inherited["archive-posting.mjs"], true);
    // A step that reaches no job board must not keep the lock.
    assert.equal(inherited["detect-reposts.mjs"], false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a .env edit during the scan does not move the later steps to another inbox", () => {
  const temp = tempRoot("career-ops-pipeline-lane-");
  const before = process.env.CAREER_OPS_PIPELINE;
  delete process.env.CAREER_OPS_PIPELINE;
  const envFile = path.join(temp, ".env");
  fs.writeFileSync(envFile, "CAREER_OPS_PIPELINE=data/a.md\n", "utf8");
  try {
    const lanes = [];
    const job = { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline: cleanPipeline({ archivePostings: true }) };
    executeJob(temp, job, {
      env: {},
      spawnFn: (command, args, options) => {
        lanes.push(options.env.CAREER_OPS_PIPELINE);
        if (args[0] === "scan.mjs") fs.writeFileSync(envFile, "CAREER_OPS_PIPELINE=data/b.md\n", "utf8");
        return { status: 0, stdout: "New offers added: 0\n", stderr: "" };
      },
    });
    assert.ok(lanes.length > 1);
    assert.deepEqual([...new Set(lanes)], ["data/a.md"]);
  } finally {
    if (before !== undefined) process.env.CAREER_OPS_PIPELINE = before;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a scan history set only in the data root's .env reaches the scan and repost detection", () => {
  const temp = tempRoot("career-ops-history-dotenv-");
  const before = process.env.CAREER_OPS_SCAN_HISTORY;
  delete process.env.CAREER_OPS_SCAN_HISTORY;
  const envFile = path.join(temp, ".env");
  try {
    const job = { id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC", pipeline: cleanPipeline({}) };
    const run = (env, dotenv = "CAREER_OPS_SCAN_HISTORY=data/lane-history.tsv\n") => {
      fs.writeFileSync(envFile, dotenv, "utf8");
      const seen = [];
      executeJob(temp, job, {
        env,
        spawnFn: (_command, args, options) => {
          seen.push([args[0], options.env.CAREER_OPS_SCAN_HISTORY]);
          // A later edit must not split the run across two histories.
          if (args[0] === "scan.mjs") fs.writeFileSync(envFile, "CAREER_OPS_SCAN_HISTORY=data/other.tsv\n", "utf8");
          return { status: 0, stdout: "New offers added: 1\n", stderr: "" };
        },
      });
      return seen;
    };
    assert.deepEqual(run({}), [["scan.mjs", "data/lane-history.tsv"], ["detect-reposts.mjs", "data/lane-history.tsv"]]);
    // A variable that is set wins over the file, even when empty.
    assert.deepEqual(run({ CAREER_OPS_SCAN_HISTORY: "" }), [["scan.mjs", ""], ["detect-reposts.mjs", ""]]);
    // With no override at the start, the empty value keeps a child that loads
    // .env itself (scan-dayforce.mjs) on the default history the scan used.
    assert.deepEqual(run({}, ""), [["scan.mjs", ""], ["detect-reposts.mjs", ""]]);
  } finally {
    if (before !== undefined) process.env.CAREER_OPS_SCAN_HISTORY = before;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
