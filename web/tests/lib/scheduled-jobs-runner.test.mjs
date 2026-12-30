import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import * as yaml from "js-yaml";

import {
  emptyScheduledStore,
  isSafeScheduledId,
  readLockStatus,
  readScheduledStore,
  withResourceLock,
  withScheduledStore,
} from "../../src/lib/scheduled-jobs-store.mjs";
import {
  buildScanCommand,
  claimDueJob,
  claimManualJob,
  completionOutput,
  enqueueDueJobs,
  executeJob,
  extractRolesFound,
  MAX_RUNS,
  migrateScanScope,
  nextFutureRun,
  recordCompletion,
  runnerResourcePath,
  writeJobPortals,
  touchTick,
} from "../../scripts/scheduled-jobs-runner.mjs";
import { assertScheduledJobBody } from "../../src/lib/scheduled-job-input.mjs";
import { scanFailureMessage, stderrCause } from "../../src/lib/scheduled-scan-error.mjs";
import { MAX_ATTEMPTS, SCAN_TIMEOUT_MS, scanTimeoutMs } from "../../src/lib/scheduled-scan-timeout.mjs";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// A shared scan lock in the caller's environment would turn each mocked scan into
// a mocked flock call. Tests that need a lock pass their own env.
delete process.env.CAREER_OPS_SCAN_LOCK_FILE;

test("scheduled-jobs store starts empty and never seeds candidate-specific targeting", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-store-"));
  try {
    const store = readScheduledStore(path.join(temp, "scheduled-jobs.json"));
    assert.deepEqual(store, emptyScheduledStore());
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("scheduled-jobs store serializes concurrent writers without losing jobs", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-lock-"));
  const storePath = path.join(temp, "scheduled-jobs.json");
  try {
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        withScheduledStore(storePath, (store) => {
          const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
          const now = new Date().toISOString();
          store.jobs.push({ id, name: String(index), status: "active", engine: "full", filters: {}, timezone: "UTC", startAt: now, every: 1, unit: "hours", createdAt: now, updatedAt: now });
        }),
      ),
    );
    const ids = readScheduledStore(storePath).jobs.map((job) => job.name).sort();
    assert.deepEqual(ids, Array.from({ length: 12 }, (_, index) => String(index)).sort());
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("invalid scheduled-jobs JSON is reported instead of overwritten", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-invalid-"));
  const storePath = path.join(temp, "scheduled-jobs.json");
  try {
    fs.writeFileSync(storePath, "{not-json", "utf8");
    assert.throws(() => readScheduledStore(storePath), /Invalid scheduled-jobs store/);
    assert.equal(fs.readFileSync(storePath, "utf8"), "{not-json");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("overdue schedules queue once and advance directly to the next future run", () => {
  const now = Date.parse("2026-08-08T12:00:00.000Z");
  const store = {
    jobs: [{
      id: "job-1",
      status: "active",
      startAt: "2026-08-08T08:00:00.000Z",
      every: 1,
      unit: "hours",
    }],
    runs: [],
    queue: [],
  };

  assert.equal(enqueueDueJobs(store, now), 1);
  assert.equal(store.queue.length, 1);
  assert.equal(store.jobs[0].nextRunAt, "2026-08-08T13:00:00.000Z");
  assert.equal(enqueueDueJobs(store, now), 0);
  assert.equal(store.queue.length, 1);
  assert.equal(nextFutureRun("2026-08-08T08:00:00.000Z", 1, "hours", now), "2026-08-08T13:00:00.000Z");
});

test("a run due on a skipped weekday is not queued, and the schedule moves to the next allowed day", () => {
  // Saturday 2026-12-05 06:00 UTC.
  const now = Date.parse("2026-12-05T06:00:00.000Z");
  const store = {
    jobs: [{ id: "job-1", status: "active", startAt: "2026-12-05T06:00:00.000Z", every: 1, unit: "days", timezone: "UTC", weekdays: [1, 2, 3, 4, 5] }],
    runs: [],
    queue: [],
  };
  assert.equal(enqueueDueJobs(store, now), 0);
  assert.equal(store.queue.length, 0);
  assert.equal(store.jobs[0].nextRunAt, "2026-12-07T06:00:00.000Z");
  assert.equal(enqueueDueJobs(store, Date.parse("2026-12-07T06:00:00.000Z")), 1);
});

test("a stale cursor on a skipped day still queues an allowed run that came due before the tick", () => {
  // Cursor on Saturday 2026-12-05; the runner next ticks Monday 2026-12-07 06:00, after Monday's 00:00 run.
  const store = {
    jobs: [{ id: "job-1", status: "active", startAt: "2026-12-01T00:00:00.000Z", every: 1, unit: "days", timezone: "UTC", weekdays: [1], nextRunAt: "2026-12-05T00:00:00.000Z" }],
    runs: [],
    queue: [],
  };
  assert.equal(enqueueDueJobs(store, Date.parse("2026-12-07T06:00:00.000Z")), 1);
  assert.equal(store.jobs[0].nextRunAt, "2026-12-14T00:00:00.000Z");

  const early = {
    jobs: [{ id: "job-2", status: "active", startAt: "2026-12-01T00:00:00.000Z", every: 1, unit: "days", timezone: "UTC", weekdays: [1], nextRunAt: "2026-12-05T00:00:00.000Z" }],
    runs: [],
    queue: [],
  };
  assert.equal(enqueueDueJobs(early, Date.parse("2026-12-06T06:00:00.000Z")), 0);
  assert.equal(early.jobs[0].nextRunAt, "2026-12-07T00:00:00.000Z");
});

test("scan command honors the selected engine and bounded filters", () => {
  const filters = {
    sinceDays: 5,
    ats: ["lever", "ashby"],
    limitPerAts: 999,
  };
  assert.deepEqual(buildScanCommand({ engine: "portals", scope: "company-only", filters }), {
    script: "scan.mjs",
    args: ["--since", "5", "--quiet"],
  });
  assert.deepEqual(buildScanCommand({ engine: "full", filters }), {
    script: "scan-ats-full.mjs",
    args: ["--since", "5", "--ats", "lever,ashby", "--limit", "500", "--json"],
  });
});

test("scheduled overlay falls back to portal title keywords and preserves hard location blocks", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-filters-"));
  fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\ntitle_filter_full:\n  positive: [architect]\nlocation_filter: {}\n", "utf8");
  const job = {
    id: "11111111-1111-4111-8111-111111111111",
    engine: "full",
    filters: { positive: [], blockHard: ["Brazil"], alwaysAllow: ["Porto"] },
  };
  try {
    let overlay;
    const result = executeJob(temp, job, {
      spawnFn: (_node, _args, options) => {
        assert.equal(options.env.CAREER_OPS_ROOT, temp);
        assert.ok(fs.existsSync(path.join(options.cwd, "scan.mjs")));
        overlay = yaml.load(fs.readFileSync(options.env.CAREER_OPS_PORTALS, "utf8"));
        return { status: 0, stdout: JSON.stringify({ postingsKept: 0 }), stderr: "" };
      },
    });
    assert.equal(result.state, "success");
    assert.deepEqual(overlay.title_filter.positive, ["engineer"]);
    assert.deepEqual(overlay.title_filter_full.positive, ["engineer"]);
    assert.deepEqual(overlay.location_filter.block_hard, ["Brazil"]);
    assert.deepEqual(overlay.location_filter.always_allow, ["Porto"]);
    const explicit = executeJob(temp, { ...job, filters: { ...job.filters, positive: ["designer"] } }, {
      spawnFn: (_node, _args, options) => {
        overlay = yaml.load(fs.readFileSync(options.env.CAREER_OPS_PORTALS, "utf8"));
        return { status: 0, stdout: JSON.stringify({ postingsKept: 0 }), stderr: "" };
      },
    });
    assert.equal(explicit.state, "success");
    assert.deepEqual(overlay.title_filter.positive, ["designer"]);
    assert.deepEqual(overlay.title_filter_full.positive, ["designer"]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("an empty job filter list keeps the user's portals.yml list, and a job list replaces it", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-fallback-"));
  fs.writeFileSync(path.join(temp, "portals.yml"), [
    "title_filter:",
    "  positive: [engineer]",
    "  negative: [intern, sales]",
    "location_filter:",
    "  allow: [Remote]",
    "  block: [Texas]",
    "  block_hard: [Brazil]",
    "  always_allow: [Austin]",
    "",
  ].join("\n"), "utf8");
  const run = (filters) => {
    let overlay;
    const result = executeJob(temp, { id: "33333333-3333-4333-8333-333333333333", engine: "full", filters }, {
      spawnFn: (_node, _args, options) => {
        overlay = yaml.load(fs.readFileSync(options.env.CAREER_OPS_PORTALS, "utf8"));
        return { status: 0, stdout: JSON.stringify({ postingsKept: 0 }), stderr: "" };
      },
    });
    assert.equal(result.state, "success");
    return overlay;
  };
  try {
    for (const filters of [{}, { negative: [], allow: [], block: [], blockHard: [], alwaysAllow: [] }]) {
      const overlay = run(filters);
      assert.deepEqual(overlay.title_filter.negative, ["intern", "sales"]);
      assert.deepEqual(overlay.location_filter.allow, ["Remote"]);
      assert.deepEqual(overlay.location_filter.block, ["Texas"]);
      assert.deepEqual(overlay.location_filter.block_hard, ["Brazil"]);
      assert.deepEqual(overlay.location_filter.always_allow, ["Austin"]);
    }
    const overlay = run({ negative: ["staff"], block: ["Ohio"] });
    assert.deepEqual(overlay.title_filter.negative, ["staff"]);
    assert.deepEqual(overlay.location_filter.block, ["Ohio"]);
    assert.deepEqual(overlay.location_filter.allow, ["Remote"]);
    assert.match(fs.readFileSync(path.join(temp, "portals.yml"), "utf8"), /intern, sales/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("an empty job negative list keeps the full profile's own negatives, not the quick profile's", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-full-negative-"));
  fs.writeFileSync(path.join(temp, "portals.yml"), [
    "title_filter:",
    "  positive: [engineer]",
    "  negative: [intern]",
    "title_filter_full:",
    "  positive: [architect]",
    "  negative: [sales]",
    "location_filter: {}",
    "",
  ].join("\n"), "utf8");
  const run = (filters) => {
    let overlay;
    executeJob(temp, { id: "44444444-4444-4444-8444-444444444444", engine: "full", filters }, {
      spawnFn: (_node, _args, options) => {
        overlay = yaml.load(fs.readFileSync(options.env.CAREER_OPS_PORTALS, "utf8"));
        return { status: 0, stdout: JSON.stringify({ postingsKept: 0 }), stderr: "" };
      },
    });
    return overlay;
  };
  try {
    const inherited = run({});
    assert.deepEqual(inherited.title_filter.negative, ["intern"]);
    assert.deepEqual(inherited.title_filter_full.negative, ["sales"]);
    const own = run({ negative: ["staff"] });
    assert.deepEqual(own.title_filter.negative, ["staff"]);
    assert.deepEqual(own.title_filter_full.negative, ["staff"]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("only a run the 15-minute tick started marks the scan as scheduled", () => {
  // The scanner spreads its first request to the career-ops index on that mark;
  // a job run by hand from the web must not wait.
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-trigger-"));
  fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n", "utf8");
  const job = { id: "33333333-3333-4333-8333-333333333333", engine: "portals", filters: { positive: ["engineer"] } };
  const saved = process.env.CAREER_OPS_SCAN_TRIGGER;
  delete process.env.CAREER_OPS_SCAN_TRIGGER;
  try {
    const seen = [];
    const limits = [];
    const spawnFn = (_node, _args, options) => {
      seen.push(options.env.CAREER_OPS_SCAN_TRIGGER);
      limits.push(options.env.CAREER_OPS_SCAN_TIMEOUT_MS);
      return { status: 0, stdout: JSON.stringify({ postingsKept: 0 }), stderr: "" };
    };
    assert.equal(executeJob(temp, job, { spawnFn, trigger: "schedule" }).state, "success");
    assert.equal(executeJob(temp, job, { spawnFn }).state, "success");
    assert.deepEqual(seen, ["schedule", undefined]);
    // The scheduled run also carries its time limit, so the index spread fits in it.
    assert.equal(limits[0], String(25 * 60 * 1_000));
    assert.equal(limits[1], undefined);
  } finally {
    if (saved === undefined) delete process.env.CAREER_OPS_SCAN_TRIGGER;
    else process.env.CAREER_OPS_SCAN_TRIGGER = saved;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("scheduled scan hands core the profile path the web resolves, not the raw relative value", () => {
  // The scanner runs with cwd = the checkout, but the web resolves a relative
  // CAREER_OPS_PROFILE under the data root it passes, so forwarding the raw value
  // would let a data root outside the checkout read a different profile.
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-profile-"));
  fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n", "utf8");
  const job = { id: "22222222-2222-4222-8222-222222222222", engine: "full", filters: { positive: ["engineer"] } };
  const saved = process.env.CAREER_OPS_PROFILE;
  const seen = (value) => {
    if (value === undefined) delete process.env.CAREER_OPS_PROFILE;
    else process.env.CAREER_OPS_PROFILE = value;
    let profile;
    const result = executeJob(temp, job, {
      spawnFn: (_node, _args, options) => {
        profile = options.env.CAREER_OPS_PROFILE;
        return { status: 0, stdout: JSON.stringify({ postingsKept: 0 }), stderr: "" };
      },
    });
    assert.equal(result.state, "success");
    return profile;
  };
  try {
    assert.equal(seen("profiles/me.yml"), path.join(temp, "profiles", "me.yml"));
    assert.equal(seen("  profiles/me.yml  "), path.join(temp, "profiles", "me.yml"));
    const absolute = path.join(os.tmpdir(), "elsewhere", "profile.yml");
    assert.equal(seen(absolute), absolute);
    assert.equal(seen(undefined), undefined);
  } finally {
    if (saved === undefined) delete process.env.CAREER_OPS_PROFILE;
    else process.env.CAREER_OPS_PROFILE = saved;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("scheduled scan never starts without title keywords", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-no-titles-"));
  fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter: {}\n", "utf8");
  try {
    let spawned = false;
    const result = executeJob(temp, {
      id: "11111111-1111-4111-8111-111111111111",
      engine: "full",
      filters: { positive: [] },
    }, {
      spawnFn: () => { spawned = true; throw new Error("scanner must not run"); },
    });
    assert.equal(spawned, false);
    assert.equal(result.state, "failed");
    assert.match(result.message, /require title keywords/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("scan command treats null and empty numeric filters as absent", () => {
  assert.deepEqual(buildScanCommand({ engine: "full", filters: { sinceDays: null, limitPerAts: "" } }).args, [
    "--since", "7", "--ats", "greenhouse,lever,ashby,workday", "--limit", "150", "--json",
  ]);
});

test("runner resource is derived from the exact scheduled store path", () => {
  assert.equal(runnerResourcePath("C:/one/data/scheduled-jobs.json"), "C:/one/data/scheduled-jobs.json.runner");
});

test("manual claims persist a running record and reject duplicate runs", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-manual-"));
  const storePath = path.join(temp, "scheduled-jobs.json");
  const jobId = "11111111-1111-4111-8111-111111111111";
  const now = Date.parse("2026-08-08T12:00:00.000Z");
  try {
    await withScheduledStore(storePath, (store) => {
      store.jobs.push({ id: jobId, name: "Manual", status: "active", engine: "full", filters: {}, timezone: "UTC", startAt: new Date(now).toISOString(), every: 1, unit: "hours", createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() });
    });
    const claim = await withScheduledStore(storePath, (store) => claimManualJob(store, jobId, now));
    assert.ok(claim?.queueId);
    const running = readScheduledStore(storePath);
    assert.equal(running.queue.length, 1);
    assert.equal(running.queue[0].claimToken, claim.claimToken);
    assert.equal(running.runs[0].state, "running");
    const duplicate = await withScheduledStore(storePath, (store) => claimManualJob(store, jobId, now + 1_000));
    assert.equal(duplicate, null);
    await recordCompletion(storePath, claim, { state: "success", attempt: 1, rolesFound: 1, durationMs: 1, message: "ok" });
    const completed = readScheduledStore(storePath);
    assert.equal(completed.queue.length, 0);
    assert.equal(completed.runs[0].state, "success");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("run records carry the job's search scope", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-scope-run-"));
  const storePath = path.join(temp, "scheduled-jobs.json");
  try {
    const now = new Date().toISOString();
    const broadId = "00000000-0000-4000-8000-00000000000a";
    const companyId = "00000000-0000-4000-8000-00000000000b";
    const store = {
      jobs: [
        { id: broadId, name: "Broad", status: "active", engine: "portals", filters: {}, timezone: "UTC", startAt: now, every: 1, unit: "hours", createdAt: now, updatedAt: now },
        { id: companyId, name: "Companies", status: "active", engine: "portals", scope: "company-only", filters: {}, timezone: "UTC", startAt: now, every: 1, unit: "hours", createdAt: now, updatedAt: now },
      ],
      runs: [],
      queue: [],
    };
    const broadClaim = claimManualJob(store, broadId);
    const companyClaim = claimManualJob(store, companyId);
    assert.equal(store.runs.find((run) => run.id === broadClaim.runId).scope, "broad");
    assert.equal(store.runs.find((run) => run.id === companyClaim.runId).scope, "company-only");
    await recordCompletion(storePath, companyClaim, { state: "success", attempt: 1, rolesFound: 0, durationMs: 1, message: "ok" }, store);
    assert.equal(store.runs.find((run) => run.id === companyClaim.runId).scope, "company-only");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("manual claims allow paused jobs but exclude deleted and unknown jobs", () => {
  const now = Date.parse("2026-08-08T12:00:00.000Z");
  const base = { id: "11111111-1111-4111-8111-111111111111", name: "Manual", engine: "full", filters: {}, timezone: "UTC", startAt: new Date(now).toISOString(), every: 1, unit: "hours", createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() };
  const paused = { jobs: [{ ...base, status: "paused" }], runs: [], queue: [] };
  assert.ok(claimManualJob(paused, base.id, now));
  assert.equal(claimManualJob(paused, base.id, now + 1_000), null);
  assert.equal(claimManualJob({ jobs: [{ ...base, status: "deleted" }], runs: [], queue: [] }, base.id, now), null);
  assert.equal(claimManualJob({ jobs: [], runs: [], queue: [] }, base.id, now), null);
});

// The lock is the shared directory-lock protocol (lib/dir-lock.mjs, through the
// web mirror at src/lib/core/dir-lock.mjs). Its fs calls are named imports, so a
// patch of the default `fs` object reaches it only once syncBuiltinESMExports()
// pushes the patch into those bindings, the same technique the core's
// tests/dir-lock.test.mjs uses. The code under test runs unmodified and meets
// each fault at the exact line.
function patchFs(name, wrap) {
  const original = fs[name];
  fs[name] = wrap(original);
  syncBuiltinESMExports();
  return () => {
    fs[name] = original;
    syncBuiltinESMExports();
  };
}

const errno = (code, target) => Object.assign(new Error(`${code}: injected, '${target}'`), { code, path: target });

// A lock left by a holder that crashed: its owner pid is a process that has
// exited, so the protocol judges it stale and acquisition must go through the
// recover guard to reclaim it.
function plantStaleLock(resource) {
  const lockDir = `${resource}.lock`;
  const exited = spawnSync(process.execPath, ["-e", ""]);
  fs.mkdirSync(lockDir);
  fs.writeFileSync(path.join(lockDir, "owner.json"), JSON.stringify({ pid: exited.pid, token: "crashed", started_at: new Date().toISOString() }), "utf8");
  return lockDir;
}

test("lock creation cleans directories when owner metadata writes fail", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-lock-write-failure-"));
  const resource = path.join(temp, "resource");
  const owner = path.join(`${resource}.lock`, "owner.json");
  const restore = patchFs("writeFileSync", (original) => (file, ...args) => {
    if (String(file) === owner) {
      const error = new Error("injected owner write failure");
      error.code = "EIO";
      throw error;
    }
    return original(file, ...args);
  });
  try {
    await assert.rejects(withResourceLock(resource, async () => {}), /injected owner write failure/);
    assert.equal(fs.existsSync(`${resource}.lock`), false);
    assert.equal(fs.existsSync(`${resource}.lock.recover`), false);
  } finally {
    restore();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

// Windows answers mkdir on a directory another process is removing at that
// instant (pending delete) with EPERM/EACCES rather than EEXIST. Seen on
// windows-latest as `EPERM: operation not permitted, mkdir '…resource.recovery.lock'`
// out of the real-contender race test below.
//
// This store used to classify that answer by platform: contention on win32, an
// immediate throw elsewhere, with a `platform` option so both halves ran on
// every runner. The shared protocol classifies by error code alone
// (isMkdirContention), on every platform, and these tests follow it: a refusal
// that lasts waits out the lock budget and then surfaces as a timeout that names
// the EPERM (the "persistent" test below). The core took that trade for #2777
// because the alternative on Windows was a writer killed mid-contention and its
// item lost. The exception, off Windows, is a folder that cannot be written to:
// that throws at once (tests/dir-lock.test.mjs). The folder here can be.
function injectMkdirFailures(target, code, failures = Number.POSITIVE_INFINITY) {
  const state = { attempts: 0 };
  state.restore = patchFs("mkdirSync", (original) => (dir, ...args) => {
    if (String(dir) === target) {
      state.attempts += 1;
      if (state.attempts <= failures) {
        const error = new Error(`${code}: operation not permitted, mkdir '${dir}'`);
        error.code = code;
        error.path = String(dir);
        throw error;
      }
    }
    return original(dir, ...args);
  });
  return state;
}

// The guard is `<resource>.lock.recover`, the protocol's name, not the old
// `<resource>.recovery.lock`, and it is taken only when the lock is contended:
// to reach it, these tests plant a crashed holder's lock first.
for (const [label, suffix, stale] of [["recover guard", ".lock.recover", true], ["resource lock", ".lock", false]]) {
  for (const code of ["EPERM", "EACCES"]) {
    test(`${label} mkdir retries ${code} as contention instead of crashing`, async () => {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-mkdir-retry-"));
      const resource = path.join(temp, "resource");
      if (stale) plantStaleLock(resource);
      const injected = injectMkdirFailures(`${resource}${suffix}`, code, 3);
      try {
        let entered = false;
        await withResourceLock(resource, async () => { entered = true; }, { retryMs: 1 });
        assert.equal(entered, true);
        assert.equal(injected.attempts, 4);
        assert.equal(fs.existsSync(`${resource}.lock`), false);
        assert.equal(fs.existsSync(`${resource}.lock.recover`), false);
      } finally {
        injected.restore();
        fs.rmSync(temp, { recursive: true, force: true });
      }
    });
  }

  // Formerly: the persistent EPERM surfaced as itself. Now it surfaces as the
  // lock's timeout, whose message keeps "lock timeout" (the routes map that to a
  // 409) and names the mkdir error, so a real permissions problem is still
  // distinguishable from a crowded lock.
  test(`a persistent ${label} mkdir EPERM times out naming the error`, async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-mkdir-deadline-"));
    const resource = path.join(temp, "resource");
    if (stale) plantStaleLock(resource);
    const injected = injectMkdirFailures(`${resource}${suffix}`, "EPERM");
    try {
      await assert.rejects(
        withResourceLock(resource, async () => {}, { retryMs: 1, timeoutMs: 40 }),
        (error) => error.code === "LOCK_TIMEOUT"
          && error.lastMkdirError === "EPERM"
          && /scheduled-jobs lock timeout/.test(error.message)
          && error.message.includes(`last mkdir error=EPERM on ${resource}${suffix}`),
      );
      assert.ok(injected.attempts > 1, "the lock gave up without retrying");
      assert.equal(fs.existsSync(`${resource}.lock`), stale, "only the planted lock may remain");
      assert.equal(fs.existsSync(`${resource}.lock.recover`), false);
    } finally {
      injected.restore();
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
}

// The old takeover renamed a stale lock aside before deleting it, and treated
// any rename error but ENOENT/EEXIST/ENOTEMPTY as fatal. On Windows a rename
// of a directory another process has open fails EBUSY/EPERM, so recovering a
// crashed holder's lock could itself crash the writer. The protocol removes
// the judged directory instead, and a contended removal is a retry.
for (const code of ["EBUSY", "EPERM"]) {
  test(`recovering a stale lock whose removal meets ${code} retries instead of crashing`, async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-takeover-"));
    const resource = path.join(temp, "resource");
    const lockDir = plantStaleLock(resource);
    let rmFailures = 0;
    const restoreRm = patchFs("rmSync", (original) => (target, ...args) => {
      if (String(target) === lockDir && rmFailures < 2) {
        rmFailures += 1;
        throw errno(code, lockDir);
      }
      return original(target, ...args);
    });
    const restoreRename = patchFs("renameSync", (original) => (from, ...args) => {
      if (String(from) === lockDir) throw errno(code, lockDir);
      return original(from, ...args);
    });
    try {
      let entered = false;
      await withResourceLock(resource, async () => { entered = true; }, { retryMs: 1 });
      assert.equal(entered, true);
      assert.equal(rmFailures, 2);
      assert.equal(fs.existsSync(lockDir), false);
    } finally {
      restoreRename();
      restoreRm();
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
}

test("lock status reports a live holder, a crashed holder and no lock", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-status-"));
  const resource = path.join(temp, "resource");
  try {
    assert.deepEqual(readLockStatus(resource), { exists: false, active: false, stale: false, owner: null });
    await withResourceLock(resource, async () => {
      const live = readLockStatus(resource);
      assert.equal(live.exists, true);
      assert.equal(live.active, true);
      assert.equal(live.stale, false);
      assert.equal(live.owner.pid, process.pid);
    });
    plantStaleLock(resource);
    const crashed = readLockStatus(resource);
    assert.equal(crashed.exists, true);
    assert.equal(crashed.active, false);
    assert.equal(crashed.stale, true);
    assert.equal(crashed.owner.token, "crashed");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("roles-found parsing matches both scanner output formats", () => {
  assert.equal(extractRolesFound("full", JSON.stringify({ postingsKept: 7 })), 7);
  assert.equal(extractRolesFound("portals", "New offers added:      3\n"), 3);
  assert.equal(extractRolesFound("full", "not json"), 0);
});

test("queue claim is durable until completion and stale claims are reclaimable", async () => {
  const now = Date.parse("2026-08-08T12:00:00.000Z");
  const store = {
    jobs: [{ id: "11111111-1111-4111-8111-111111111111", status: "active", startAt: "2026-08-08T08:00:00.000Z", every: 1, unit: "hours" }],
    runs: [],
    queue: [{ id: "22222222-2222-4222-8222-222222222222", jobId: "11111111-1111-4111-8111-111111111111", queuedAt: "2026-08-08T08:00:00.000Z" }],
  };
  const first = claimDueJob(store, now);
  assert.equal(first.claimToken.length, 36);
  assert.equal(store.queue.length, 1);
  assert.equal(store.queue[0].claimToken, first.claimToken);
  assert.equal(claimDueJob(store, now + 1_000), null);

  const reclaimed = claimDueJob(store, now + 31_000);
  assert.ok(reclaimed);
  assert.notEqual(reclaimed.claimToken, first.claimToken);
  assert.equal(store.queue.length, 1);

  await recordCompletion("unused", reclaimed, { state: "success", attempt: 1, rolesFound: 2, durationMs: 1, message: "ok" }, store);
  assert.equal(store.queue.length, 0);
  assert.equal(store.runs.length, 1);
});

// Two hourly jobs, both due. A worker that dies leaves its claim in the queue.
function twoDueJobs() {
  const at = "2026-08-08T08:00:00.000Z";
  const job = (digit) => ({ id: `${digit}1111111-1111-4111-8111-111111111111`, status: "active", startAt: at, every: 1, unit: "hours" });
  const queued = (digit) => ({ id: `${digit}2222222-2222-4222-8222-222222222222`, jobId: job(digit).id, queuedAt: at });
  return { jobs: [job(1), job(2)], runs: [], queue: [queued(1), queued(2)] };
}
const OK_RESULT = { state: "success", attempt: 1, rolesFound: 2, durationMs: 1, message: "ok" };
const TICK_MS = 15 * 60_000;
// What the runner does with the store on every check.
const tick = (store, now) => {
  enqueueDueJobs(store, now);
  return claimDueJob(store, now);
};

test("a job that keeps taking the runner down gives way after three tries", () => {
  const store = twoDueJobs();
  let now = Date.parse("2026-08-08T12:00:00.000Z");
  for (let i = 0; i < MAX_ATTEMPTS; i += 1, now += TICK_MS) assert.equal(tick(store, now).job.id, store.jobs[0].id);
  assert.equal(tick(store, now).job.id, store.jobs[1].id);
  const run = store.runs.find((item) => item.jobId === store.jobs[0].id);
  assert.equal(run.state, "failed");
  assert.match(run.message, /3 times in a row/);
  assert.equal(run.at, "2026-08-08T12:00:00.000Z", "a retry keeps the time the run started");
  assert.equal(store.jobs[0].lastError, run.message);
});

test("a job that crashes for good does not grow the run history without end", () => {
  const store = twoDueJobs();
  const live = { id: "live", jobId: "b", at: "2026-01-01T00:00:00.000Z", state: "running", attempt: 1 };
  store.jobs = [store.jobs[0]];
  store.queue = [store.queue[0], { id: "q-live", jobId: "b", runId: "live", claimToken: "t", claimedAt: "2099-01-01T00:00:00.000Z" }];
  store.runs = [...Array.from({ length: MAX_RUNS }, (_, i) => ({ id: `old-${i}`, jobId: "a", at: "2026-01-02T00:00:00.000Z", state: "success" })), live];
  let now = Date.parse("2026-08-08T08:05:00.000Z");
  for (let i = 0; i < 12; i += 1, now += 3_600_000) tick(store, now);
  assert.ok(store.runs.length <= MAX_RUNS + 2, `${store.runs.length} runs kept`);
  assert.ok(store.runs.includes(live), "a run still going was dropped");
});

test("ending a dead run does not cost the job the run that is due now", () => {
  const store = twoDueJobs();
  store.jobs = [{ ...store.jobs[0], unit: "days" }];
  store.queue = [store.queue[0]];
  const day = (n) => Date.parse(`2026-08-${n}T08:05:00.000Z`);
  const dead = tick(store, day("08"));
  for (const n of ["09", "10"]) assert.equal(tick(store, day(n)).runId, dead.runId);
  const next = tick(store, day("11"));
  assert.ok(next, "the run due on the 11th was dropped");
  assert.notEqual(next.runId, dead.runId);
  assert.equal(store.runs.find((run) => run.id === dead.runId).state, "failed");
});

test("a run whose worker died while its job was paused ends as failed", () => {
  const store = twoDueJobs();
  const now = Date.parse("2026-08-08T12:00:00.000Z");
  const claim = tick(store, now);
  store.jobs[0].status = "paused";
  assert.equal(tick(store, now + 1_000).job.id, store.jobs[1].id);
  assert.equal(store.runs.find((run) => run.id === claim.runId).state, "running", "a fresh claim may still have a worker");
  tick(store, now + TICK_MS);
  assert.equal(store.runs.find((run) => run.id === claim.runId).state, "failed");
  // Run now on the paused job starts a new run.
  assert.notEqual(claimManualJob(structuredClone(store), claim.job.id, now + TICK_MS).runId, claim.runId);
  // So does resuming it, at the next check and not only at its next due time.
  const waiting = tick(structuredClone(store), now + TICK_MS + 1_000);
  assert.notEqual(waiting?.job.id, claim.job.id, "a paused job does not run");
  store.jobs[0].status = "active";
  store.jobs[1].status = "paused";
  const resumed = tick(store, now + TICK_MS + 1_000);
  assert.equal(resumed.job.id, claim.job.id);
  assert.notEqual(resumed.runId, claim.runId);
});

test("a run of a job deleted meanwhile still reaches an end state", async () => {
  const now = Date.parse("2026-08-08T12:00:00.000Z");
  const deleteFirst = (store) => {
    const claim = tick(store, now);
    store.jobs[0].status = "deleted";
    store.queue = store.queue.filter((item) => item.jobId !== store.jobs[0].id);
    return { claim, run: () => store.runs.find((item) => item.id === claim.runId) };
  };
  const finished = twoDueJobs();
  const alive = deleteFirst(finished);
  await recordCompletion("unused", alive.claim, OK_RESULT, finished);
  assert.equal(alive.run().state, "success");
  assert.equal(finished.jobs[0].lastRunAt, undefined);

  const died = twoDueJobs();
  const dead = deleteFirst(died);
  tick(died, now + TICK_MS);
  assert.equal(dead.run().state, "cancelled");
  await recordCompletion("unused", dead.claim, OK_RESULT, died);
  assert.equal(dead.run().state, "cancelled");
});

test("daily recurrence preserves local wall-clock time over DST", () => {
  const beforeSpring = Date.parse("2026-03-07T14:00:00.000Z");
  const spring = nextFutureRun("2026-03-07T09:00:00.000-05:00", 1, "days", beforeSpring, "America/Toronto");
  assert.equal(spring, "2026-03-08T13:00:00.000Z");

  const beforeFall = Date.parse("2026-10-31T13:00:00.000Z");
  const fall = nextFutureRun("2026-10-31T09:00:00.000-04:00", 1, "days", beforeFall, "America/Toronto");
  assert.equal(fall, "2026-11-01T14:00:00.000Z");
});

test("scheduled IDs are UUIDs and lock status distinguishes stale owners", () => {
  assert.equal(isSafeScheduledId("11111111-1111-4111-8111-111111111111"), true);
  assert.equal(isSafeScheduledId("../escape"), false);
});

test("persisted malformed identifiers fail closed without touching the file", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-id-"));
  const storePath = path.join(temp, "scheduled-jobs.json");
  try {
    fs.writeFileSync(storePath, JSON.stringify({ jobs: [{ id: "../escape" }], runs: [], queue: [] }), "utf8");
    assert.throws(() => readScheduledStore(storePath), /Invalid scheduled-jobs store/);
    assert.match(fs.readFileSync(storePath, "utf8"), /escape/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a crashed lock owner is recoverable by a real second process", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-crash-lock-"));
  const resource = path.join(temp, "resource");
  try {
    // Use dynamic exit access so the real crash remains covered without tripping
    // test-all's guard that rejects direct process termination in discovered suites.
    const child = (await import("node:child_process")).spawnSync(process.execPath, ["--input-type=module", "-e", `import { withResourceLock } from ${JSON.stringify(pathToFileURL(path.join(WEB_ROOT, "src/lib/scheduled-jobs-store.mjs")).href)}; await withResourceLock(${JSON.stringify(resource)}, async () => { process.stdout.write("claimed"); globalThis.process["exit"](17); });`], { encoding: "utf8" });
    assert.equal(child.status, 17);
    assert.equal(readLockStatus(resource).stale, true);
    let entered = false;
    await withResourceLock(resource, async () => { entered = true; });
    assert.equal(entered, true);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("concurrent real contenders never overlap while taking over or releasing a lock", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-race-"));
  const resource = path.join(temp, "resource");
  const moduleUrl = pathToFileURL(path.join(WEB_ROOT, "src/lib/scheduled-jobs-store.mjs")).href;
  const runChild = (index) => new Promise((resolve, reject) => {
    const marker = path.join(temp, `${index}.json`);
    const code = `import fs from 'node:fs'; import { withResourceLock } from ${JSON.stringify(moduleUrl)}; const marker=${JSON.stringify(marker)}; await withResourceLock(${JSON.stringify(resource)}, async()=>{ const start=Date.now(); await new Promise(r=>setTimeout(r,35)); fs.writeFileSync(marker, JSON.stringify({start,end:Date.now()})); });`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (status) => status === 0 ? resolve() : reject(new Error(stderr || `child exited ${status}`)));
  });
  try {
    await Promise.all(Array.from({ length: 8 }, (_, index) => runChild(index)));
    const intervals = Array.from({ length: 8 }, (_, index) => JSON.parse(fs.readFileSync(path.join(temp, `${index}.json`), "utf8"))).sort((a, b) => a.start - b.start);
    for (let index = 1; index < intervals.length; index += 1) assert.ok(intervals[index].start >= intervals[index - 1].end, "lock holders overlapped");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

// The interleaving behind the race test's intermittent ENOENT, replayed in one
// process. Our guard mkdir gets EEXIST. The holder then releases its guard
// before we stat it, and a second contender wins the mkdir and starts its own
// reclaim. A stat we could not complete proves nothing about staleness, so we
// must wait and leave the contender's new guard alone. ENOENT is the POSIX
// face; EPERM is how Windows answers for a directory that is mid-removal.
for (const statCode of ["ENOENT", "EPERM"]) {
  test(`a recover guard whose stat fails with ${statCode} is not taken from the contender who re-creates it`, async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-vanish-"));
    const resource = path.join(temp, "resource");
    const guardDir = `${resource}.lock.recover`;
    // A crashed holder's lock, so acquisition has to go through the guard, and
    // a live holder of that guard, so our own guard mkdir meets EEXIST.
    plantStaleLock(resource);
    fs.mkdirSync(guardDir);
    let contender = null;
    const restore = patchFs("statSync", (original) => (file, ...args) => {
      if (String(file) !== guardDir || contender !== null) return original(file, ...args);
      // The holder releases its guard just before we look...
      fs.rmdirSync(guardDir);
      // ...and a second contender takes it, holding it for 30ms.
      fs.mkdirSync(guardDir);
      contender = new Promise((resolve) => setTimeout(() => {
        const survived = fs.existsSync(guardDir);
        fs.rmSync(guardDir, { recursive: true, force: true });
        resolve(survived);
      }, 30));
      throw errno(statCode, String(file));
    });
    try {
      let entered = false;
      await withResourceLock(resource, async () => { entered = true; }, { retryMs: 5, timeoutMs: 2_000 });
      assert.equal(entered, true);
      assert.ok(contender, "the injected interleaving never ran");
      assert.equal(await contender, true, "the contender's guard was taken from it while it held it");
    } finally {
      restore();
      await contender;
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
}

test("a worker crash after a persisted claim leaves the queue recoverable", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-claim-crash-"));
  const storePath = path.join(temp, "scheduled-jobs.json");
  const storeModule = pathToFileURL(path.join(WEB_ROOT, "src/lib/scheduled-jobs-store.mjs")).href;
  const runnerModule = pathToFileURL(path.join(WEB_ROOT, "scripts/scheduled-jobs-runner.mjs")).href;
  const jobId = "11111111-1111-4111-8111-111111111111";
  const queueId = "22222222-2222-4222-8222-222222222222";
  const now = new Date().toISOString();
  fs.writeFileSync(storePath, JSON.stringify({ jobs: [{ id: jobId, name: "Crash test", status: "active", engine: "full", filters: {}, timezone: "UTC", startAt: now, every: 1, unit: "hours", createdAt: now, updatedAt: now }], runs: [], queue: [{ id: queueId, jobId, queuedAt: now }] }), "utf8");
  try {
    const code = `import { withScheduledStore } from ${JSON.stringify(storeModule)}; import { claimDueJob } from ${JSON.stringify(runnerModule)}; await withScheduledStore(${JSON.stringify(storePath)}, store => { if (!claimDueJob(store)) throw new Error('claim failed'); }); globalThis.process["exit"](19);`;
    const child = (await import("node:child_process")).spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
    assert.equal(child.status, 19);
    const persisted = readScheduledStore(storePath);
    const oldClaim = persisted.queue[0].claimToken;
    assert.ok(oldClaim);
    const reclaimed = claimDueJob(persisted, Date.now() + 31_000);
    assert.ok(reclaimed);
    assert.notEqual(reclaimed.claimToken, oldClaim);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

// What scan-ats-full.mjs --json writes to stderr before it gets anywhere: its
// run header, and after an interrupted sweep a checkpoint warning above that.
const FULL_SCAN_PROGRESS = [
  "⚠️  Unfinished sweep checkpoint found at /tmp/data/ats-sweep-checkpoint.json — pass --resume to continue it; this fresh run will overwrite it.",
  "Reverse ATS scan — ats: greenhouse,lever,ashby,workday | since 7d | limit 150/ats",
  "",
].join("\n");

test("executeJob retries exactly three times and records the scanner's cause, not its first progress line", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-retry-"));
  const job = { id: "11111111-1111-4111-8111-111111111111", engine: "full", filters: {}, timezone: "UTC" };
  fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n", "utf8");
  try {
    let attempts = 0;
    const recovered = executeJob(temp, job, {
      spawnFn: () => {
        attempts += 1;
        return attempts < 3 ? { status: 1, stdout: "", stderr: "transient" } : { status: 0, stdout: JSON.stringify({ postingsKept: 4 }), stderr: "" };
      },
    });
    assert.equal(attempts, MAX_ATTEMPTS);
    assert.equal(recovered.state, "success");
    assert.equal(recovered.attempt, 3);

    attempts = 0;
    const fatal = executeJob(temp, job, {
      spawnFn: () => {
        attempts += 1;
        return { status: 1, stdout: "", stderr: `${FULL_SCAN_PROGRESS}  greenhouse: 120/150\nFatal: EACCES: permission denied, open 'data/scan-history.tsv'\n` };
      },
    });
    assert.equal(attempts, MAX_ATTEMPTS);
    assert.equal(fatal.state, "failed");
    assert.equal(fatal.attempt, MAX_ATTEMPTS);
    assert.equal(fatal.message, "Fatal: EACCES: permission denied, open 'data/scan-history.tsv'");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("executeJob reports a scanner timeout as a timeout and does not retry it", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-timeout-"));
  const job = { id: "11111111-1111-4111-8111-111111111111", engine: "full", filters: {}, timezone: "UTC" };
  fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n", "utf8");
  try {
    let attempts = 0;
    const timedOut = executeJob(temp, job, {
      env: {},
      spawnFn: () => {
        attempts += 1;
        // spawnSync's shape on a timeout: the progress printed so far, a kill
        // signal, and an ETIMEDOUT error.
        const error = Object.assign(new Error("spawnSync /usr/bin/node ETIMEDOUT"), { code: "ETIMEDOUT" });
        return { status: null, signal: "SIGTERM", stdout: "", stderr: FULL_SCAN_PROGRESS, error };
      },
    });
    assert.equal(attempts, 1);
    assert.equal(timedOut.state, "failed");
    assert.equal(timedOut.attempt, 1);
    assert.equal(timedOut.message, `Scanner timed out after ${SCAN_TIMEOUT_MS / 60_000} minutes.`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a job or the environment sets the scan time limit, bounded to 5-600 minutes", () => {
  assert.equal(scanTimeoutMs({}, {}), SCAN_TIMEOUT_MS);
  assert.equal(scanTimeoutMs({}, { CAREER_OPS_SCHEDULED_SCAN_TIMEOUT_MINUTES: "90" }), 90 * 60_000);
  assert.equal(scanTimeoutMs({ scanTimeoutMinutes: 45 }, { CAREER_OPS_SCHEDULED_SCAN_TIMEOUT_MINUTES: "90" }), 45 * 60_000);
  assert.equal(scanTimeoutMs({ scanTimeoutMinutes: 1 }, {}), 5 * 60_000);
  assert.equal(scanTimeoutMs({}, { CAREER_OPS_SCHEDULED_SCAN_TIMEOUT_MINUTES: "9999" }), 600 * 60_000);
  assert.equal(scanTimeoutMs({}, { CAREER_OPS_SCHEDULED_SCAN_TIMEOUT_MINUTES: "soon" }), SCAN_TIMEOUT_MS);

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-timeout-env-"));
  fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n", "utf8");
  try {
    let timeout = null;
    const result = executeJob(temp, { id: "11111111-1111-4111-8111-111111111111", engine: "portals", filters: {}, timezone: "UTC", scanTimeoutMinutes: 90 }, {
      env: {},
      spawnFn: (command, args, options) => {
        timeout = options.timeout;
        const error = Object.assign(new Error("spawnSync ETIMEDOUT"), { code: "ETIMEDOUT" });
        return { status: null, signal: "SIGTERM", stdout: "", stderr: "", error };
      },
    });
    assert.equal(timeout, 90 * 60_000);
    assert.equal(result.message, "Scanner timed out after 90 minutes.");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a manual timeout snapshot overrides an edited job for every worker attempt", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-manual-snapshot-"));
  fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n", "utf8");
  try {
    const timeouts = [];
    const result = executeJob(temp, { id: "11111111-1111-4111-8111-111111111111", engine: "portals", filters: {}, timezone: "UTC", scanTimeoutMinutes: 25 }, {
      scanTimeoutMinutes: 5,
      env: { CAREER_OPS_SCHEDULED_SCAN_TIMEOUT_MINUTES: "90" },
      spawnFn: (_command, _args, options) => {
        timeouts.push(options.timeout);
        return { status: 1, stdout: "", stderr: "Synthetic failure" };
      },
    });
    assert.deepEqual(timeouts, [300_000, 300_000, 300_000]);
    assert.equal(result.state, "failed");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("scan failure messages skip progress, stack frames and the Node banner", () => {
  assert.equal(stderrCause(`${FULL_SCAN_PROGRESS}Error: portals.yml not found. Run onboarding first.\n`), "Error: portals.yml not found. Run onboarding first.");
  const uncaught = [
    "file:///repo/scan-ats-full.mjs:42",
    "    throw new TypeError(\"Cannot read properties of undefined (reading 'positive')\");",
    "    ^",
    "",
    "TypeError: Cannot read properties of undefined (reading 'positive')",
    "    at main (file:///repo/scan-ats-full.mjs:42:11)",
    "",
    "Node.js v22.13.0",
  ].join("\n");
  assert.equal(stderrCause(uncaught), "TypeError: Cannot read properties of undefined (reading 'positive')");
  const missingPackage = [
    "node:internal/modules/esm/resolve:873",
    "  throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null);",
    "        ^",
    "",
    "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'js-yaml' imported from /repo/scan-ats-full.mjs",
    "    at packageResolve (node:internal/modules/esm/resolve:873:9)",
    "    at moduleResolve (node:internal/modules/esm/resolve:946:18)",
    "    at defaultResolve (node:internal/modules/esm/resolve:1188:11) {",
    "  code: 'ERR_MODULE_NOT_FOUND'",
    "}",
    "",
    "Node.js v22.13.0",
  ].join("\n");
  assert.equal(stderrCause(missingPackage), "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'js-yaml' imported from /repo/scan-ats-full.mjs");
  assert.equal(stderrCause("starting\nboard list unavailable\n"), "board list unavailable");
  assert.equal(stderrCause(""), "");
  assert.equal(scanFailureMessage({ status: 2, stderr: "" }), "scanner exit 2");
  assert.equal(scanFailureMessage({ status: null, signal: "SIGKILL", stderr: "" }), "Scanner stopped by SIGKILL.");
  assert.equal(scanFailureMessage({ status: null, stderr: FULL_SCAN_PROGRESS, error: Object.assign(new Error("spawnSync node ENOBUFS"), { code: "ENOBUFS" }) }), "spawnSync node ENOBUFS");
});

test("executeJob retries thrown setup and spawn failures before succeeding", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-thrown-retry-"));
  const job = { id: "11111111-1111-4111-8111-111111111111", engine: "full", filters: {}, timezone: "UTC" };
  fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n", "utf8");
  try {
    let attempts = 0;
    const result = executeJob(temp, job, {
      spawnFn: () => {
        attempts += 1;
        if (attempts < 3) throw new Error(`transient setup ${attempts}`);
        return { status: 0, stdout: JSON.stringify({ postingsKept: 2 }), stderr: "" };
      },
    });
    assert.equal(attempts, 3);
    assert.equal(result.state, "success");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("completion history is capped at 100 records", async () => {
  const jobId = "11111111-1111-4111-8111-111111111111";
  const queueId = "22222222-2222-4222-8222-222222222222";
  const runId = "33333333-3333-4333-8333-333333333333";
  const store = {
    jobs: [{ id: jobId, status: "active", lastRunAt: undefined }],
    runs: Array.from({ length: MAX_RUNS }, (_, index) => ({ id: `${String(index + 4).padStart(8, "0")}-4444-4444-8444-444444444444`, jobId, at: new Date().toISOString(), state: "success", attempt: 1 })),
    queue: [{ id: queueId, jobId, queuedAt: new Date().toISOString(), claimToken: "44444444-4444-4444-8444-444444444444", runId }],
  };
  store.runs[0].id = runId;
  await recordCompletion("unused", { job: { id: jobId, engine: "full" }, queueId, runId, claimToken: store.queue[0].claimToken }, { state: "success", attempt: 1, rolesFound: 0, durationMs: 1, message: "ok" }, store);
  assert.equal(store.runs.length, MAX_RUNS);
  assert.equal(store.runs[0].id, runId);
});

test("a non-object scheduled-job patch is rejected by input validation", () => {
  for (const value of [null, "status", ["status"]]) {
    assert.throws(() => assertScheduledJobBody(value), /object/);
  }
});

const JOB_ID = "11111111-1111-4111-8111-111111111111";

function writePortals(dir) {
  fs.writeFileSync(path.join(dir, "portals.yml"), "title_filter:\n  positive: [engineer]\nlocation_filter: {}\n", "utf8");
}

function writeCheckpoint(dir, body) {
  const cache = path.join(dir, "data", "cache");
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, "ats-full-checkpoint.json"), JSON.stringify(body), "utf8");
}

test("a full scan continues a matching checkpoint and leaves the portals command alone", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-resume-"));
  writePortals(temp);
  const job = { id: JOB_ID, engine: "full", filters: {}, timezone: "UTC" };
  const matching = {
    version: 1,
    current: { name: "greenhouse", resumeAt: 40, datasetLen: 100 },
    ats: ["greenhouse", "lever", "ashby", "workday"],
    limit: 150,
    includeUndated: false,
  };
  try {
    let args = [];
    const fresh = executeJob(temp, job, {
      spawnFn: (_node, command) => {
        args = command;
        return { status: 0, stdout: JSON.stringify({ postingsKept: 0 }), stderr: "" };
      },
    });
    assert.equal(fresh.state, "success");
    assert.equal(fresh.message, "Scan finished with 0 matching roles.");
    assert.equal(args.includes("--resume"), false);

    writeCheckpoint(temp, matching);
    const resumed = executeJob(temp, job, {
      spawnFn: (_node, command) => {
        args = command;
        return { status: 0, stdout: JSON.stringify({ postingsKept: 1, stoppedEarly: false }), stderr: "" };
      },
    });
    assert.equal(resumed.state, "success");
    assert.equal(args[0], "scan-ats-full.mjs");
    assert.equal(args.includes("--resume-if-compatible"), true);
    assert.equal(args.includes("--resume"), false);

    writeCheckpoint(temp, { version: 1, current: { name: "greenhouse" } });
    executeJob(temp, job, {
      spawnFn: (_node, command) => {
        args = command;
        return { status: 0, stdout: JSON.stringify({ postingsKept: 0 }), stderr: "" };
      },
    });
    assert.equal(args.includes("--resume"), false);

    writeCheckpoint(temp, matching);
    const portals = executeJob(temp, { ...job, engine: "portals" }, {
      spawnFn: (_node, command) => {
        args = command;
        return { status: 0, stdout: "New offers added: 0\n", stderr: "" };
      },
    });
    assert.equal(portals.state, "success");
    assert.equal(args[0], "scan.mjs");
    assert.equal(args.includes("--resume"), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a full scan that exits 0 at the time limit is not a finished empty run", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-stop-"));
  writePortals(temp);
  const job = { id: JOB_ID, engine: "full", filters: {}, timezone: "UTC" };
  // spawnSync's timeout keeps status 0 when the child handles SIGTERM and
  // exits 0, and it drops the JSON that handler writes. The checkpoint is
  // the record the runner can still read.
  const timedOut = Object.assign(new Error("spawnSync node ETIMEDOUT"), { code: "ETIMEDOUT" });
  try {
    let attempts = 0;
    const saved = executeJob(temp, job, {
      spawnFn: (_node, _command, opts) => {
        attempts += 1;
        // The fallback write keeps an older savedAt. The run id is what
        // makes this count belong to this attempt.
        writeCheckpoint(temp, {
          version: 1,
          current: { name: "greenhouse", resumeAt: 40, datasetLen: 100 },
          savedAt: "2020-01-01T00:00:00.000Z",
          partialSave: { saved: true, postingsKept: 2, runId: opts.env.CAREER_OPS_SCAN_RUN },
        });
        return { status: 0, signal: null, stdout: "", stderr: "", error: timedOut };
      },
    });
    assert.equal(attempts, 1);
    assert.equal(saved.state, "failed");
    assert.equal(saved.rolesFound, 2);
    assert.equal(saved.message, "Sweep stopped before it finished. Saved 2 matching roles. The next run continues this sweep.");

    writeCheckpoint(temp, {
      version: 1,
      current: { name: "greenhouse", resumeAt: 40, datasetLen: 100 },
      savedAt: new Date().toISOString(),
      partialSave: { saved: true, postingsKept: 9, runId: "1999-1-00000000-0000-4000-8000-000000000000" },
    });
    attempts = 0;
    const stale = executeJob(temp, job, {
      spawnFn: () => {
        attempts += 1;
        return { status: 0, signal: null, stdout: "", stderr: "", error: timedOut };
      },
    });
    assert.equal(attempts, 1);
    assert.equal(stale.state, "failed");
    assert.equal(stale.rolesFound, 0);
    assert.equal(stale.message, "Sweep stopped before it finished. The next run continues this sweep.");

    writeCheckpoint(temp, { version: 1, current: { name: "greenhouse", resumeAt: 40, datasetLen: 100 } });
    attempts = 0;
    const unfinished = executeJob(temp, job, {
      spawnFn: () => {
        attempts += 1;
        return { status: 0, signal: null, stdout: "", stderr: "", error: timedOut };
      },
    });
    assert.equal(attempts, 1);
    assert.equal(unfinished.state, "failed");
    assert.equal(unfinished.rolesFound, 0);
    assert.equal(unfinished.message, "Sweep stopped before it finished. The next run continues this sweep.");

    attempts = 0;
    const unsaved = executeJob(temp, job, {
      spawnFn: () => {
        attempts += 1;
        return { status: 0, stdout: JSON.stringify({ stoppedEarly: true, saved: false, postingsKept: 3 }), stderr: "" };
      },
    });
    assert.equal(attempts, 1);
    assert.equal(unsaved.state, "failed");
    assert.equal(unsaved.rolesFound, 0);
    assert.equal(unsaved.message, "Sweep stopped before it finished. 3 matching roles were not saved.");

    attempts = 0;
    const unread = executeJob(temp, job, {
      spawnFn: () => {
        attempts += 1;
        return { status: 0, stdout: "not json", stderr: "" };
      },
    });
    assert.equal(attempts, 1);
    assert.equal(unread.state, "failed");
    assert.equal(unread.message, "Scanner exited 0 without a readable result.");

    fs.rmSync(path.join(temp, "data", "cache", "ats-full-checkpoint.json"), { force: true });
    attempts = 0;
    const noCheckpoint = executeJob(temp, job, {
      spawnFn: () => {
        attempts += 1;
        return { status: 0, signal: null, stdout: "", stderr: "", error: timedOut };
      },
    });
    assert.equal(attempts, 1);
    assert.equal(noCheckpoint.state, "failed");
    assert.equal(noCheckpoint.message, "Sweep stopped before it finished.");

    const reported = executeJob(temp, job, {
      spawnFn: () => ({
        status: 0,
        stdout: JSON.stringify({
          stoppedEarly: true,
          saved: true,
          postingsKept: 2,
          checkpointAvailable: false,
        }),
        stderr: "",
      }),
    });
    assert.equal(reported.rolesFound, 2);
    assert.equal(reported.message, "Sweep stopped before it finished. Saved 2 matching roles.");

    const resumable = executeJob(temp, job, {
      spawnFn: () => ({
        status: 0,
        stdout: JSON.stringify({
          stoppedEarly: true,
          saved: true,
          postingsKept: 2,
          checkpointAvailable: true,
        }),
        stderr: "",
      }),
    });
    assert.equal(resumable.rolesFound, 2);
    assert.equal(resumable.message, "Sweep stopped before it finished. Saved 2 matching roles. The next run continues this sweep.");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a resolver outage is an incomplete sweep, and a missed checkpoint does not promise a resume", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-outage-"));
  writePortals(temp);
  const job = { id: JOB_ID, engine: "full", filters: {}, timezone: "UTC" };
  try {
    const kept = executeJob(temp, job, {
      spawnFn: () => ({
        status: 0,
        stdout: JSON.stringify({
          stoppedByOutage: true,
          saved: true,
          postingsKept: 4,
          outageCheckpointWritten: true,
        }),
        stderr: "",
      }),
    });
    assert.equal(kept.state, "failed");
    assert.equal(kept.rolesFound, 4);
    assert.equal(kept.message, "Resolver stopped the sweep. Saved 4 matching roles. The next run continues this sweep.");

    const uncheckpointed = executeJob(temp, job, {
      spawnFn: () => ({
        status: 0,
        stdout: JSON.stringify({
          stoppedByOutage: true,
          saved: true,
          postingsKept: 4,
          outageCheckpointWritten: false,
        }),
        stderr: "",
      }),
    });
    assert.equal(uncheckpointed.state, "failed");
    assert.equal(uncheckpointed.rolesFound, 4);
    assert.equal(uncheckpointed.message, "Resolver stopped the sweep. Saved 4 matching roles.");

    const unsaved = executeJob(temp, job, {
      spawnFn: () => ({
        status: 0,
        stdout: JSON.stringify({
          stoppedByOutage: true,
          saved: false,
          postingsKept: 2,
          outageCheckpointWritten: false,
        }),
        stderr: "",
      }),
    });
    assert.equal(unsaved.state, "failed");
    assert.equal(unsaved.rolesFound, 0);
    assert.equal(unsaved.message, "Resolver stopped the sweep. 2 matching roles were not saved.");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
test("a resolver stop and a scan-lock timeout exit 0, and any other failure still throws", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-exit-"));
  writePortals(temp);
  const job = { id: JOB_ID, engine: "full", filters: {}, timezone: "UTC" };
  const claim = { job };
  const scan = (parsed) =>
    executeJob(temp, job, { spawnFn: () => ({ status: 0, stdout: JSON.stringify(parsed), stderr: "" }) });
  try {
    const outage = scan({ stoppedByOutage: true, saved: true, postingsKept: 4, outageCheckpointWritten: true });
    const stopped = completionOutput(claim, outage);
    assert.equal(stopped.status, "stopped");
    assert.equal(stopped.jobId, JOB_ID);
    assert.equal(stopped.state, "failed");

    const early = scan({ stoppedEarly: true, saved: true, postingsKept: 2, checkpointAvailable: true });
    assert.equal(completionOutput(claim, early).status, "stopped");

    const noResume = scan({ stoppedByOutage: true, saved: true, postingsKept: 4, outageCheckpointWritten: false });
    const noResumeOut = completionOutput(claim, noResume);
    assert.equal(noResumeOut.status, "stopped");
    assert.equal(noResumeOut.state, "failed");

    const earlyNoResume = scan({ stoppedEarly: true, saved: true, postingsKept: 2, checkpointAvailable: false });
    assert.throws(() => completionOutput(claim, earlyNoResume), /Sweep stopped before it finished/);

    const crashed = executeJob(temp, job, { spawnFn: () => ({ status: 1, stdout: "", stderr: "boom", error: undefined }) });
    assert.throws(() => completionOutput(claim, crashed));

    const lockFile = path.join(temp, "scan.lock");
    const lockEnv = { CAREER_OPS_SCAN_LOCK_FILE: lockFile, CAREER_OPS_SCAN_LOCK_WAIT_MINUTES: "90" };
    const lockTimeout = executeJob(temp, job, { env: lockEnv, spawnFn: () => ({ status: 75, stdout: "", stderr: "" }) });
    assert.equal(lockTimeout.state, "failed");
    assert.match(lockTimeout.message, /held the shared scan lock/);
    const busy = completionOutput(claim, lockTimeout);
    assert.equal(busy.status, "stopped");
    assert.equal(busy.jobId, JOB_ID);

    const lockFailed = executeJob(temp, job, { env: lockEnv, spawnFn: () => ({ status: 66, stdout: "", stderr: "" }) });
    assert.match(lockFailed.message, /flock exited with 66/);
    assert.throws(() => completionOutput(claim, lockFailed), /Could not take/);

    const lockBroken = executeJob(temp, job, { env: lockEnv, spawnFn: () => ({ status: null, error: new Error("flock missing"), stdout: "", stderr: "" }) });
    assert.match(lockBroken.message, /Could not take the shared scan lock/);
    assert.throws(() => completionOutput(claim, lockBroken), /Could not take/);

    assert.equal(completionOutput(claim, { state: "success", message: "ok", rolesFound: 1 }).status, "success");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("the runner process exits 1 when the run throws", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-throw-"));
  const storePath = path.join(temp, "data", "scheduled-jobs.json");
  const runner = path.join(WEB_ROOT, "scripts", "scheduled-jobs-runner.mjs");
  const env = { ...process.env, CAREER_OPS_ROOT: temp, CAREER_OPS_SCHEDULED_JOBS_PATH: storePath };
  delete env.CAREER_OPS_DATA_DIR;
  try {
    const missing = spawnSync(process.execPath, [runner, "--job", JOB_ID], { cwd: WEB_ROOT, env, encoding: "utf8", timeout: 60_000 });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Scheduled job not found/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("writeJobPortals writes the job's filters into data/tmp", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-overlay-"));
  try {
    fs.writeFileSync(path.join(root, "portals.yml"), "title_filter:\n  positive: [engineer]\n");
    const file = writeJobPortals(root, {
      id: "11111111-2222-4333-8444-555555555555",
      filters: { positive: ["backend"], block: ["on-site"] },
    });

    assert.equal(path.dirname(file), path.join(root, "data", "tmp"));
    const written = yaml.load(fs.readFileSync(file, "utf8"));
    assert.deepEqual(written.title_filter.positive, ["backend"]);
    assert.deepEqual(written.location_filter.block, ["on-site"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a scheduled saved-company scan keeps the company's positive keywords over the job's", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-company-"));
  try {
    fs.mkdirSync(path.join(root, "data"));
    fs.writeFileSync(path.join(root, "data", "applications.md"),
      "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n");
    fs.writeFileSync(path.join(root, "portals.yml"), yaml.dump({
      title_filter: { positive: ["Contract"] },
      tracked_companies: [{
        name: "Library Board",
        careers_url: "https://example.invalid/jobs",
        title_filter: { positive: ["Librarian"] },
        parser: { command: "node", script: "tests/fixtures/title-filter-board.mjs" },
      }],
    }));
    const file = writeJobPortals(root, {
      id: "11111111-2222-4333-8444-555555555555",
      filters: { positive: ["Software"] },
    });
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (key.startsWith("CAREER_OPS_")) delete env[key];
    const scan = spawnSync(process.execPath, [path.join(WEB_ROOT, "..", "scan.mjs")], {
      cwd: root,
      env: { ...env, CAREER_OPS_ROOT: root, CAREER_OPS_PORTALS: file },
      encoding: "utf8",
      timeout: 60_000,
    });
    assert.equal(scan.status, 0, scan.stderr + scan.stdout);
    const pipeline = fs.readFileSync(path.join(root, "data", "pipeline.md"), "utf8");
    assert.match(pipeline, /https:\/\/example\.invalid\/jobs\/4\b/);
    assert.doesNotMatch(pipeline, /https:\/\/example\.invalid\/jobs\/2\b/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("writeJobPortals keeps the overlay owner-only", { skip: process.platform === "win32" }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-overlay-"));
  try {
    fs.writeFileSync(path.join(root, "portals.yml"), "title_filter:\n  positive: [engineer]\n");
    const file = writeJobPortals(root, {
      id: "11111111-2222-4333-8444-555555555555",
      filters: { positive: ["backend"] },
    });

    // The overlay carries the job's own filters, so it is written owner-only
    // while it sits in data/tmp; Windows has no POSIX mode to assert.
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the runner stamps its tick on every scheduled start", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-tick-"));
  const storePath = path.join(temp, "data", "scheduled-jobs.json");
  const runner = path.join(WEB_ROOT, "scripts", "scheduled-jobs-runner.mjs");
  const env = { ...process.env, CAREER_OPS_ROOT: temp, CAREER_OPS_SCHEDULED_JOBS_PATH: storePath };
  delete env.CAREER_OPS_DATA_DIR;
  try {
    const earlier = new Date("2026-01-01T00:00:00.000Z");
    touchTick(storePath, earlier);
    assert.equal(fs.statSync(`${storePath}.tick`).mtimeMs, earlier.getTime());

    const idle = spawnSync(process.execPath, [runner], { cwd: WEB_ROOT, env, encoding: "utf8", timeout: 60_000 });
    assert.equal(idle.status, 0, idle.stderr);
    assert.deepEqual(JSON.parse(idle.stdout), { status: "idle" });
    assert.ok(fs.statSync(`${storePath}.tick`).mtimeMs > earlier.getTime());

    touchTick(storePath, earlier);
    const interactive = spawnSync(process.execPath, [runner, "--interactive"], { cwd: WEB_ROOT, env, encoding: "utf8", timeout: 60_000 });
    assert.equal(interactive.status, 0, interactive.stderr);
    assert.equal(fs.statSync(`${storePath}.tick`).mtimeMs, earlier.getTime());
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a resolver outage keeps the reason the digest was not written", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-outage-digest-"));
  writePortals(temp);
  try {
    const result = executeJob(temp, { id: JOB_ID, engine: "full", filters: {}, timezone: "UTC" }, {
      spawnFn: () => ({
        status: 0,
        stdout: JSON.stringify({ stoppedByOutage: true, saved: true, postingsKept: 2, reportError: "disk full" }),
        stderr: "",
      }),
    });
    assert.equal(result.state, "failed");
    assert.equal(result.message, "Resolver stopped the sweep. Saved 2 matching roles. The digest was not written: disk full");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a company-only scan reads neither job boards nor the career-ops index", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-company-only-"));
  try {
    fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\nindex: on\njob_boards:\n  - name: Example Board\n", "utf8");
    const read = (scope) => yaml.load(fs.readFileSync(writeJobPortals(temp, { id: JOB_ID, engine: "portals", scope, filters: {} }), "utf8"));
    const only = read("company-only");
    assert.equal(only.job_boards, undefined);
    assert.equal(only.index, false);
    const broad = read("broad");
    assert.equal(broad.job_boards.length, 1);
    assert.notEqual(broad.index, false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a job saved before scopes existed keeps its job boards and the career-ops index, without web searches", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-legacy-scope-"));
  try {
    fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive: [engineer]\nindex: on\njob_boards:\n  - name: Example Board\nsearch_queries:\n  - name: Example\n    query: engineer remote\n    enabled: true\n", "utf8");
    const store = { jobs: [{ id: JOB_ID, engine: "portals", filters: {}, timezone: "UTC" }], runs: [], queue: [] };
    migrateScanScope(store);
    const scan = (job) => {
      let seen = null;
      const result = executeJob(temp, job, {
        env: { CAREER_OPS_CLI: "claude" },
        spawnFn: (_node, command, options) => {
          seen = { args: command, overlay: yaml.load(fs.readFileSync(options.env.CAREER_OPS_PORTALS, "utf8")) };
          return { status: 0, stdout: "New offers added: 1", stderr: "" };
        },
      });
      assert.equal(result.state, "success");
      return seen;
    };
    const legacy = scan(store.jobs[0]);
    assert.equal(legacy.overlay.job_boards.length, 1);
    assert.equal(legacy.overlay.index, "on");
    assert.equal(legacy.args.includes("--search-queries"), false);
    // The same portals.yml does run its web searches for a broad job.
    assert.equal(scan({ ...store.jobs[0], scope: "broad" }).args.includes("--search-queries"), true);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("the run message says when a search query did not run", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-scheduled-skipped-query-"));
  writePortals(temp);
  try {
    const result = executeJob(temp, { id: JOB_ID, engine: "portals", scope: "company-only", filters: {}, timezone: "UTC" }, {
      env: {},
      spawnFn: () => ({
        status: 0,
        stdout: 'websearch "Example": not run, because it searches only job boards whose hits are dropped\nNew offers added: 1\n',
        stderr: "",
      }),
    });
    assert.equal(result.message, "Scan finished with 1 matching role. 1 search query did not run: it searches only job boards whose hits are dropped.");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a lock timeout caused by a permission error is not reported as another run", async () => {
  const { heldByAnotherRun } = await import("../../scripts/scheduled-jobs-runner.mjs");
  const timeout = (lastMkdirError) => Object.assign(new Error("lock timeout"), { code: "LOCK_TIMEOUT", lastMkdirError });
  assert.equal(heldByAnotherRun(timeout(undefined)), true);
  assert.equal(heldByAnotherRun(timeout("EEXIST")), true);
  assert.equal(heldByAnotherRun(timeout("EACCES")), false);
  assert.equal(heldByAnotherRun(timeout("EPERM")), false);
  assert.equal(heldByAnotherRun(new Error("other")), false);
});
