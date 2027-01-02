#!/usr/bin/env node

import fs from "node:fs";
import { lockCommute } from "../../lib/commute-lock.mjs";
import path from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import * as yaml from "js-yaml";
import {
  isSafeScheduledId,
  withResourceLock,
  withScheduledStore,
} from "../src/lib/scheduled-jobs-store.mjs";
import { nextScheduledRun, onAllowedWeekday } from "../src/lib/scheduled-cadence.mjs";
import { isMainModule } from "../../lib/is-main-module.mjs";
import { loadYaml } from "../../lib/yaml-document.mjs";
import { scheduledRunnerResourcePath, scheduledStorePath } from "../src/lib/scheduled-runner-path.mjs";
import { defaultPipelinePath, getCareerOpsRoot } from "../../path-resolver.mjs";
import { pollLinkedInInbox } from "../../lib/linkedin-auto.mjs";
import { getProfilePath } from "../src/lib/core/profile-path.mjs";
import { scanFailureMessage } from "../src/lib/scheduled-scan-error.mjs";
import { fullScanArgs } from "../src/lib/scheduled-full-scan.mjs";
import {
  acquireScanLock,
  pipelineMessage,
  pipelineScanArgs,
  laneInbox,
  postScanSteps,
  scanHistoryOverride,
  releaseScanLock,
  STEP_TIMEOUT_MS,
} from "../src/lib/scheduled-pipeline.mjs";
import { MAX_ATTEMPTS, SCAN_TIMEOUT_MS, scanTimeoutMs } from "../src/lib/scheduled-scan-timeout.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export { STEP_TIMEOUT_MS };
export const MAX_RUNS = 100;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
export const QUEUE_CLAIM_STALE_MS = 30 * 1_000;

const nowIso = () => new Date().toISOString();

export const nextFutureRun = nextScheduledRun;

export function enqueueDueJobs(store, nowMs = Date.now()) {
  // First, or a dead run still in the queue would stand in for the run now due.
  endAbandonedRuns(store, nowMs);
  let queued = 0;
  for (const job of store.jobs) {
    if (job.status !== "active") continue;
    const dueAt = job.nextRunAt || job.startAt;
    const dueMs = Date.parse(dueAt);
    if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;

    const timezone = job.timezone || "UTC";
    // A run due on a day the job skips (its first run, or one saved before the
    // days changed) is passed over, and the schedule moves on. An allowed run
    // that came due after it and before this tick still queues once.
    const allowedDue = onAllowedWeekday(dueMs, timezone, job.weekdays)
      || Date.parse(nextScheduledRun(job.startAt, job.every, job.unit, dueMs, timezone, job.weekdays) ?? "") <= nowMs;
    if (allowedDue && !store.queue.some((item) => item.jobId === job.id)) {
      store.queue.push({ id: randomUUID(), jobId: job.id, queuedAt: new Date(nowMs).toISOString() });
      queued += 1;
    }

    const nextRunAt = nextScheduledRun(job.startAt, job.every, job.unit, nowMs, timezone, job.weekdays);
    if (nextRunAt) job.nextRunAt = nextRunAt;
    job.updatedAt = new Date(nowMs).toISOString();
  }
  return queued;
}

const unfinished = (run) => run.state === "running" || run.state === "queued";

/** Keep the newest MAX_RUNS runs, and every run still going. */
function trimRuns(store) {
  if (store.runs.length > MAX_RUNS) store.runs = store.runs.filter((run, index) => index < MAX_RUNS || unfinished(run));
}

function claimIsStale(item, nowMs) {
  if (!item.claimToken || !item.claimedAt) return false;
  const claimedMs = Date.parse(item.claimedAt);
  return !Number.isFinite(claimedMs) || nowMs - claimedMs >= QUEUE_CLAIM_STALE_MS;
}

/**
 * End the runs no worker will finish. A run whose worker died is retried by the
 * next claim, but that never comes when the job was paused or deleted meanwhile,
 * and a job that takes the runner down each time was retried for ever, first in
 * the queue, so the jobs behind it never ran.
 * Called only just before a claim: main() holds the runner lock then, so no
 * worker is alive. A run keeps the time it started. The scan may have saved
 * roles before its worker died, so the message says only what is known.
 */
function endAbandonedRuns(store, nowMs) {
  const end = (run, state, message) => Object.assign(run, { state, message });
  store.queue = store.queue.filter((item) => {
    if (!claimIsStale(item, nowMs)) return true;
    const job = store.jobs.find((candidate) => candidate.id === item.jobId);
    const run = store.runs.find((candidate) => candidate.id === item.runId);
    const tries = run?.attempt || 0;
    if (job?.status === "active" && tries < MAX_ATTEMPTS) return true;
    const message = job?.status === "active"
      ? `The runner stopped ${tries} times in a row before it recorded a result.`
      : "The runner stopped before it recorded a result, and the job was paused.";
    if (run) end(run, "failed", message);
    if (job) job.lastError = message;
    if (job?.status !== "paused") return false;
    // Still queued, so resuming the job runs it at the next check, as a new run.
    delete item.claimToken;
    delete item.claimedAt;
    delete item.runId;
    return true;
  });
  for (const run of store.runs) {
    if (!unfinished(run)) continue;
    if (store.queue.some((item) => item.runId === run.id)) continue;
    const kept = store.jobs.some((job) => job.id === run.jobId && job.status !== "deleted");
    if (kept) end(run, "failed", "The runner stopped before it recorded a result.");
    else end(run, "cancelled", "The job was deleted before a result was recorded.");
  }
  trimRuns(store);
}

function claimQueueItem(store, item, job, nowMs) {
  if (item.claimToken && !claimIsStale(item, nowMs)) return null;
  if (item.claimToken) {
    const staleRun = item.runId && store.runs.find((run) => run.id === item.runId);
    if (staleRun) {
      staleRun.state = "queued";
      staleRun.message = "Requeued after an interrupted worker.";
    }
  }
  const claimToken = randomUUID();
  item.claimToken = claimToken;
  item.claimedAt = new Date(nowMs).toISOString();
  if (!item.runId || !isSafeScheduledId(item.runId)) item.runId = randomUUID();
  const run = store.runs.find((candidate) => candidate.id === item.runId);
  if (run) {
    run.state = "running";
    run.attempt = (run.attempt || 0) + 1;
  } else {
    store.runs.unshift({ id: item.runId, jobId: job.id, at: new Date(nowMs).toISOString(), state: "running", attempt: 1, engine: job.engine || "full" });
  }
  return { job: structuredClone(job), queueId: item.id, runId: item.runId, claimToken };
}

export function claimDueJob(store, nowMs = Date.now()) {
  for (const item of store.queue) {
    const job = store.jobs.find((candidate) => candidate.id === item.jobId && candidate.status === "active");
    if (!job) continue;
    const claim = claimQueueItem(store, item, job, nowMs);
    if (claim) return claim;
  }
  return null;
}

export function claimManualJob(store, jobId, nowMs = Date.now()) {
  const job = store.jobs.find((candidate) => candidate.id === jobId && candidate.status !== "deleted");
  if (!job) return null;
  endAbandonedRuns(store, nowMs);
  let item = store.queue.find((candidate) => candidate.jobId === jobId);
  if (!item) {
    item = { id: randomUUID(), jobId, queuedAt: new Date(nowMs).toISOString() };
    store.queue.push(item);
  }
  return claimQueueItem(store, item, job, nowMs);
}

export const runnerResourcePath = scheduledRunnerResourcePath;

function numericFilter(value, fallback, minimum, maximum = Number.POSITIVE_INFINITY) {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(number)));
}

export function buildScanCommand(job, root) {
  const filters = job.filters || {};
  const sinceDays = numericFilter(filters.sinceDays, 7, 1);
  if (job.engine === "portals") {
    return {
      script: "scan.mjs",
      args: ["--since", String(sinceDays), "--quiet", ...pipelineScanArgs(job)],
    };
  }

  if (job.fullScan) {
    return {
      script: "scan-ats-full.mjs",
      args: ["--since", String(sinceDays), ...fullScanArgs(job, root), "--json"],
    };
  }

  const ats = Array.isArray(filters.ats) && filters.ats.length
    ? filters.ats.join(",")
    : "greenhouse,lever,ashby,workday";
  const limit = numericFilter(filters.limitPerAts, 150, 50, 500);
  return {
    script: "scan-ats-full.mjs",
    args: ["--since", String(sinceDays), "--ats", ats, "--limit", String(limit), "--json"],
  };
}

export function extractRolesFound(engine, stdout) {
  if (engine === "full") {
    try {
      const result = JSON.parse(stdout);
      return Number.isFinite(Number(result.postingsKept)) ? Number(result.postingsKept) : 0;
    } catch {
      return 0;
    }
  }
  const match = stdout.match(/New offers added:\s*(\d+)/i);
  return match ? Number(match[1]) : 0;
}

// An empty job list keeps the user's own portals.yml list instead of clearing it.
function listOrFallback(jobList, portalsList) {
  if (Array.isArray(jobList) && jobList.length) return jobList;
  return Array.isArray(portalsList) ? portalsList : [];
}

export function writeJobPortals(root, job) {
  if (!isSafeScheduledId(job.id)) throw new Error("Invalid scheduled job identifier.");
  const portalsPath = path.join(root, "portals.yml");
  const base = loadYaml(fs.readFileSync(portalsPath, "utf8"));
  if (!base || typeof base !== "object") throw new Error("portals.yml must contain a mapping");

  const filters = job.filters || {};
  const positive = Array.isArray(filters.positive)
    ? filters.positive.filter((value) => typeof value === "string" && value.trim())
    : [];
  const fallbackPositive = Array.isArray(base.title_filter?.positive)
    ? base.title_filter.positive.filter((value) => typeof value === "string" && value.trim())
    : [];
  if (!positive.length && !fallbackPositive.length) {
    throw new Error("Scheduled scans require title keywords in the job or portals.yml title_filter.positive.");
  }
  base.title_filter = {
    ...(base.title_filter || {}),
    positive: positive.length ? positive : fallbackPositive,
    negative: listOrFallback(filters.negative, base.title_filter?.negative),
  };
  if (base.title_filter_full) {
    base.title_filter_full = {
      ...base.title_filter_full,
      ...base.title_filter,
      negative: listOrFallback(filters.negative, base.title_filter_full.negative),
    };
  }
  base.location_filter = {
    ...(base.location_filter || {}),
    allow: listOrFallback(filters.allow, base.location_filter?.allow),
    block: listOrFallback(filters.block, base.location_filter?.block),
    block_hard: listOrFallback(filters.blockHard, base.location_filter?.block_hard),
    always_allow: listOrFallback(filters.alwaysAllow, base.location_filter?.always_allow),
  };

  const tempDir = path.join(root, "data", "tmp");
  // The overlay carries the user's own title and location filters. Owner-only
  // permissions while it lives under data/tmp, the same rule the PII token map
  // follows: another account on a shared machine has no business reading it.
  fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
  const tempPath = path.join(tempDir, `scheduled-${job.id}-${randomUUID()}.yml`);
  fs.writeFileSync(tempPath, yaml.dump(base, { lineWidth: 120, noRefs: true }), { encoding: "utf8", mode: 0o600 });
  return tempPath;
}

function readFullCheckpoint(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "data", "cache", "ats-full-checkpoint.json"), "utf8"));
  } catch {
    return null;
  }
}

function checkpointCurrentResumable(current) {
  if (current === null) return true;
  if (!current || typeof current !== "object" || Array.isArray(current)) return false;
  if (typeof current.name !== "string") return false;
  if (!Number.isInteger(current.resumeAt) || current.resumeAt < 0) return false;
  if (!Number.isInteger(current.datasetLen) || current.datasetLen < 0) return false;
  if (current.deferred === undefined) return true;
  return Array.isArray(current.deferred)
    && current.deferred.every((index) => Number.isInteger(index) && index >= 0);
}

function hasResumableCheckpointShape(root) {
  const checkpoint = readFullCheckpoint(root);
  if (!checkpoint || checkpoint.version !== 1) return false;
  return checkpointCurrentResumable(checkpoint.current);
}

function parseFullScanResult(stdout) {
  try {
    const result = JSON.parse(stdout);
    if (!result || typeof result !== "object" || Array.isArray(result)) return null;
    return result;
  } catch {
    return null;
  }
}

function stoppedSweepMessage(saved, postingsKept, checkpointAvailable) {
  const count = Number(postingsKept);
  const known = Number.isFinite(count);
  const resume = checkpointAvailable === true ? " The next run continues this sweep." : "";
  if (saved === true && known) {
    return `Sweep stopped before it finished. Saved ${count} matching role${count === 1 ? "" : "s"}.${resume}`;
  }
  if (saved === false && known && count > 0) {
    return `Sweep stopped before it finished. ${count} matching role${count === 1 ? "" : "s"} were not saved.`;
  }
  return `Sweep stopped before it finished.${resume}`;
}

function stoppedSweepResult(startedAt, attempt, saved, postingsKept, checkpointAvailable) {
  const count = Number(postingsKept);
  return {
    state: "failed",
    attempt,
    rolesFound: saved === true && Number.isFinite(count) ? count : 0,
    durationMs: Date.now() - startedAt,
    message: stoppedSweepMessage(saved, postingsKept, checkpointAvailable),
  };
}

function outageStoppedMessage(parsed) {
  const count = Number(parsed.postingsKept);
  const known = Number.isFinite(count);
  const saved = parsed.saved === true;
  let message;
  if (saved && known) {
    message = `Resolver stopped the sweep. Saved ${count} matching role${count === 1 ? "" : "s"}.`;
  } else if (saved !== true && known && count > 0) {
    message = `Resolver stopped the sweep. ${count} matching role${count === 1 ? "" : "s"} were not saved.`;
  } else {
    message = "Resolver stopped the sweep.";
  }
  if (parsed.outageCheckpointWritten === true) {
    message += " The next run continues this sweep.";
  }
  if (parsed.reportError) message += ` The digest was not written: ${parsed.reportError}`;
  return message;
}

function outageStoppedResult(startedAt, attempt, parsed) {
  const count = Number(parsed.postingsKept);
  return {
    state: "failed",
    attempt,
    rolesFound: parsed.saved === true && Number.isFinite(count) ? count : 0,
    durationMs: Date.now() - startedAt,
    message: outageStoppedMessage(parsed),
    resumable: parsed.outageCheckpointWritten === true,
    expected: true,
  };
}

/*
 * A stop the next run continues from a checkpoint, a resolver outage stop, or a
 * scan-lock timeout is an expected, recoverable state, so the process exits 0
 * and systemd keeps the unit green. The run record still says failed.
 * Any other failed result throws, which exits 1.
 */
export function completionOutput(claim, result) {
  if (result.state === "failed" && result.resumable !== true && result.expected !== true) throw new Error(result.message);
  return { status: result.state === "failed" ? "stopped" : "success", jobId: claim.job.id, ...result };
}

/*
 * Keep the temporary portal overlay scoped to each retry. A thrown setup or
 * spawn error is retryable just like a non-zero scanner exit, while cleanup
 * still runs before the next attempt. A scanner that ran into the timeout is
 * not retried: the same sweep would hit the same limit, three times over.
 */

/** A lock timeout that means a live holder, not a folder this user cannot write. */
export function heldByAnotherRun(error) {
  return error?.code === "LOCK_TIMEOUT" && !["EACCES", "EPERM"].includes(error.lastMkdirError);
}

function runScan(root, job, options) {
  const spawnFn = options.spawnFn;
  const timeoutMs = scanTimeoutMs(options.scanTimeoutMinutes === undefined ? job : { scanTimeoutMinutes: options.scanTimeoutMinutes }, options.env || process.env);
  const startedAt = Date.now();
  let lastError = "Scan failed";
  let finalAttempt = MAX_ATTEMPTS;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let tempPortals = null;
    try {
      tempPortals = writeJobPortals(root, job);
      const command = buildScanCommand(job, root);
      const args = [...command.args];
      if (command.script === "scan-ats-full.mjs" && hasResumableCheckpointShape(root)) args.push("--resume-if-compatible");
      const scanRunId = `${startedAt}-${attempt}-${randomUUID()}`;
      const result = spawnFn(
        process.execPath,
        [command.script, ...args],
        {
          cwd: CODE_ROOT,
          env: {
            ...process.env,
            CAREER_OPS_ROOT: root,
            CAREER_OPS_PORTALS: tempPortals,
            CAREER_OPS_PIPELINE: options.lane,
            ...options.historyEnv,
            // The scanner stamps this on partialSave. A timeout drops stdout,
            // and a fallback checkpoint write keeps the previous savedAt, so
            // the timestamp cannot say which attempt saved the roles.
            CAREER_OPS_SCAN_RUN: scanRunId,
            // A run the 15-minute tick started (not one run by hand): the
            // scanner spreads its first request to the career-ops index.
            // With it, the time limit below: the spread takes at most half of it.
            ...(options.trigger === "schedule" ? { CAREER_OPS_SCAN_TRIGGER: "schedule", CAREER_OPS_SCAN_TIMEOUT_MS: String(timeoutMs) } : {}),
            // The scanner runs with cwd = the checkout; a relative override is
            // resolved here, the way the web resolves it, so both read one file.
            ...(process.env.CAREER_OPS_PROFILE?.trim() ? { CAREER_OPS_PROFILE: getProfilePath(root) } : {}),
          },
          encoding: "utf8",
          // The scanner holds the shared lock too, so it lasts as long as the
          // scanner does, even when this process is killed.
          ...(Number.isInteger(options.lockFd) ? { stdio: ["pipe", "pipe", "pipe", options.lockFd] } : {}),
          timeout: timeoutMs,
          maxBuffer: MAX_OUTPUT_BYTES,
          windowsHide: true,
        },
      );

      if (result.status === 0) {
        const engine = job.engine || "full";
        if (engine === "full") {
          const parsed = parseFullScanResult(result.stdout || "");
          if (parsed?.stoppedByOutage === true) {
            return outageStoppedResult(startedAt, attempt, parsed);
          }
          // A sweep that read no board is a failed run, not a success with zero matches.
          if (parsed && parsed.stoppedEarly !== true && parsed.companiesScanned > 0 && parsed.boardsRead === 0) {
            lastError = `Every board failed (${parsed.companiesScanned} of ${parsed.companiesScanned}), so no board could be read.`;
            continue;
          }
          if (parsed && parsed.stoppedEarly !== true) {
            const rolesFound = extractRolesFound(engine, result.stdout || "");
            return {
              state: "success",
              attempt,
              rolesFound,
              durationMs: Date.now() - startedAt,
              message: [
                `Scan finished with ${rolesFound} matching role${rolesFound === 1 ? "" : "s"}.`,
                parsed.reportError && `The digest was not written: ${parsed.reportError}.`,
                // With no matches, the digest error already says the search was incomplete.
                parsed.incompleteSearch && !String(parsed.reportError ?? "").includes("incomplete")
                  && "The search was incomplete: a company list or seed portfolio could not be loaded.",
              ].filter(Boolean).join(" "),
            };
          }
          if (parsed?.stoppedEarly === true) {
            return {
              ...stoppedSweepResult(startedAt, attempt, parsed.saved, parsed.postingsKept, parsed.checkpointAvailable === true),
              resumable: parsed.checkpointAvailable === true,
            };
          }
          // spawnSync with a timeout drops the handler's stdout and still reports status 0.
          // partialSave counts only when this attempt stamped it. An older
          // count stays in the checkpoint and is not reported as this run's.
          if (result.error?.code === "ETIMEDOUT") {
            const checkpoint = readFullCheckpoint(root);
            const partial = checkpoint?.partialSave;
            const thisRun = partial?.runId === scanRunId;
            const available = Boolean(checkpoint?.current) && hasResumableCheckpointShape(root);
            return stoppedSweepResult(
              startedAt,
              attempt,
              thisRun ? partial.saved : undefined,
              thisRun ? partial.postingsKept : undefined,
              available,
            );
          }
          return {
            state: "failed",
            attempt,
            rolesFound: 0,
            durationMs: Date.now() - startedAt,
            message: "Scanner exited 0 without a readable result.",
          };
        }
        const rolesFound = extractRolesFound(engine, result.stdout || "");
        return {
          state: "success",
          attempt,
          rolesFound,
          durationMs: Date.now() - startedAt,
          message: `Scan finished with ${rolesFound} matching role${rolesFound === 1 ? "" : "s"}.`,
        };
      }
      lastError = scanFailureMessage(result, { timeoutMs });
      if (result.error?.code === "ETIMEDOUT") {
        finalAttempt = attempt;
        break;
      }
    } catch (error) {
      lastError = scanFailureMessage({ error });
    } finally {
      if (tempPortals) {
        try {
          fs.rmSync(tempPortals, { force: true });
        } catch {
          // Temporary filter cleanup is best effort.
        }
      }
    }
  }

  return {
    state: "failed",
    attempt: finalAttempt,
    rolesFound: 0,
    durationMs: Date.now() - startedAt,
    message: lastError,
  };
}

/** Best effort: an overlay left behind must not turn a finished step into a crash. */
export function removeOverlay(file, rm = fs.rmSync, log = (line) => process.stderr.write(line)) {
  try {
    rm(file, { force: true });
  } catch (error) {
    log(`Could not remove ${file}: ${error.message}\n`);
  }
}

function stepEnv(root) {
  return {
    ...process.env,
    CAREER_OPS_ROOT: root,
    // batch/pipeline-to-batch-input.mjs reads only this one.
    CAREER_OPS_DATA_DIR: root,
    ...(process.env.CAREER_OPS_PROFILE?.trim() ? { CAREER_OPS_PROFILE: getProfilePath(root) } : {}),
  };
}

// Commute 0.2 reads fixed paths below cwd. Give it the scanner's inputs
// without changing the default inbox or moving its output and cache.
// Copies and a junction, not symlinks: Windows refuses symlinks without
// Developer Mode. Returns the function that saves what commute wrote.
function overlayCommuteFiles(dir, root, env) {
  const data = path.join(dir, "data");
  fs.mkdirSync(data);
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file) : null);
  const copyIn = (source, name) => {
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(data, name));
  };
  const lane = env.CAREER_OPS_PIPELINE;
  const history = env.CAREER_OPS_SCAN_HISTORY;
  copyIn(lane ? path.resolve(CODE_ROOT, lane) : defaultPipelinePath(root), "pipeline.md");
  copyIn(history ? path.resolve(CODE_ROOT, history) : path.join(root, "data", "scan-history.tsv"), "scan-history.tsv");
  copyIn(path.join(root, "data", "applications.md"), "applications.md");
  const outputs = new Map();
  for (const name of ["commute.tsv", ".geocode-cache.json"]) {
    copyIn(path.join(root, "data", name), name);
    outputs.set(name, read(path.join(data, name)));
  }
  fs.symlinkSync(path.resolve(root, "reports"), path.join(dir, "reports"), "junction");
  return () => {
    const lock = lockCommute(root);
    try {
      // Check both snapshots before publishing either output. A manual ingest
      // may have finished while the plugin was routing the lane.
      for (const [name, before] of outputs) {
        const current = read(path.join(root, "data", name));
        if (current === null ? before !== null : !before?.equals(current)) {
          throw new Error(`${name} changed during commute ingest. Retry with fresh data.`);
        }
      }
      for (const [name, before] of outputs) {
        const after = read(path.join(data, name));
        if (after === null || before?.equals(after)) continue;
        fs.copyFileSync(path.join(data, name), path.join(root, "data", name));
        outputs.set(name, after);
      }
    } finally {
      lock.release();
    }
  };
}

function runStep(root, job, step, spawnFn, lockFd) {
  // As for the scanner: a job-board step keeps the lock if this process is killed.
  const lock = (step.scanLock || step.relock) && Number.isInteger(lockFd) ? [lockFd] : [];
  let portals = null;
  let commuteDir = null;
  let saveCommute = null;
  try {
    if (step.name === "commute" && (step.env.CAREER_OPS_PIPELINE || step.env.CAREER_OPS_SCAN_HISTORY)) {
      commuteDir = fs.mkdtempSync(path.join(tmpdir(), "career-ops-commute-"));
      saveCommute = overlayCommuteFiles(commuteDir, root, step.env);
    }
    // The job's own title and location filters, as the main scan read them.
    if (step.jobPortals) portals = writeJobPortals(root, job);
    // A plugin reads its data files from the working directory, so such a step
    // starts in the data root and names its script in full.
    const args = step.dataRootCwd ? [path.join(CODE_ROOT, step.args[0]), ...step.args.slice(1)] : step.args;
    const spawn = (timeout, capture) => spawnFn(step.command, args, {
      cwd: commuteDir ?? (step.dataRootCwd ? root : CODE_ROOT),
      env: { ...stepEnv(root), ...step.env, ...(portals ? { CAREER_OPS_PORTALS: portals } : {}) },
      encoding: "utf8",
      // Step output goes to the runner's stderr, which the scheduler logs.
      stdio: ["ignore", capture ? "pipe" : 2, 2, ...lock],
      maxBuffer: MAX_OUTPUT_BYTES,
      timeout,
      windowsHide: true,
    });
    // Saved after each pass, so a later failure keeps the rows already routed.
    const spawnOnce = (timeout, capture) => {
      const result = spawn(timeout, capture);
      saveCommute?.();
      return result;
    };
    if (!step.repeat) {
      const result = spawnOnce(STEP_TIMEOUT_MS, step.countOffers === true);
      const output = step.countOffers ? result.stdout || "" : "";
      if (output) process.stderr.write(output);
      return {
        name: step.name,
        ok: result.status === 0 && !result.error,
        optional: step.optional,
        added: Number(/^New offers:\s+(\d+)/m.exec(output)?.[1] || 0),
        // scan-dayforce.mjs exits 0 when only some boards fail.
        unread: Number(/^Errors \((\d+)\):/m.exec(output)?.[1] || 0),
        // It skips a malformed entry before any read, and still exits 0.
        malformed: Number(/^\s*Skipping (\d+) malformed/m.exec(output)?.[1] || 0),
      };
    }
    // A step that does its work in slices runs again while its output says so,
    // inside one step timeout in total.
    const deadline = Date.now() + STEP_TIMEOUT_MS;
    for (let pass = 1; pass <= step.repeat.maxPasses; pass += 1) {
      const result = spawnOnce(Math.max(1, deadline - Date.now()), true);
      const output = typeof result.stdout === "string" ? result.stdout : "";
      if (output) process.stderr.write(output);
      if (result.status !== 0 || result.error) return { name: step.name, ok: false, optional: step.optional, added: 0 };
      // The next pass would call the same failing service again at once.
      if (step.repeat.failOn?.test(output)) return { name: step.name, ok: false, optional: step.optional, added: 0 };
      if (!output.includes(step.repeat.whileOutput) || Date.now() >= deadline) break;
    }
    return { name: step.name, ok: true, optional: step.optional, added: 0 };
  } catch (error) {
    process.stderr.write(`${step.name}: ${error instanceof Error ? error.message : String(error)}\n`);
    return { name: step.name, ok: false, optional: step.optional, added: 0 };
  } finally {
    if (commuteDir) removeOverlay(commuteDir, (dir) => fs.rmSync(dir, { recursive: true, force: true }));
    if (portals) removeOverlay(portals);
  }
}

/*
 * Scan, then run the job's follow-up steps. The shared scan lock, when one is
 * configured, covers the scan and every step that reaches job boards, and is
 * released after the last of those so the next user's scan can start.
 */
export function executeJob(root, job, options = {}) {
  const spawnFn = options.spawnFn || spawnSync;
  const env = options.env || process.env;
  const startedAt = Date.now();
  // Read once, so a .env edit during the scan cannot move the follow-up steps.
  const lane = laneInbox(root, CODE_ROOT, env);
  // detect-reposts.mjs reads the history but loads no .env.
  const history = scanHistoryOverride(root, CODE_ROOT, env);
  const historyEnv = { CAREER_OPS_SCAN_HISTORY: history };
  // Steps without a --pipeline flag (archive) read the variable.
  const stepsEnv = { CAREER_OPS_PIPELINE: lane, ...historyEnv };
  // Planned before the lock wait, as the request budget is: a board added meanwhile waits for the next run.
  const planned = options.plannedSteps;
  const steps = postScanSteps(job, CODE_ROOT, root, lane).filter((step) => !planned || planned.includes(step.name)).map((step) => ({ ...step, env: stepsEnv }));
  let lockFd = null;
  try {
    lockFd = acquireScanLock(env, spawnFn);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { state: "failed", attempt: 1, rolesFound: 0, durationMs: Date.now() - startedAt, message, ...(error?.code === "SCAN_LOCK_TIMEOUT" ? { expected: true } : {}) };
  }
  try {
    const scan = runScan(root, job, { ...options, spawnFn, lockFd, lane, historyEnv });
    if (scan.state !== "success") return scan;
    const lastLocked = steps.findLastIndex((step) => step.scanLock);
    if (lastLocked < 0) {
      releaseScanLock(lockFd);
      lockFd = null;
    }
    const outcomes = [];
    let failed = false;
    for (const [index, step] of steps.entries()) {
      let outcome;
      // A step that reaches job boards after the lock was released takes it again.
      if (step.relock && lockFd === null) {
        try {
          lockFd = acquireScanLock(env, spawnFn);
          outcome = runStep(root, job, step, spawnFn, lockFd);
        } catch (error) {
          process.stderr.write(`${step.name}: ${error instanceof Error ? error.message : String(error)}\n`);
          outcome = { name: step.name, ok: false, optional: step.optional, added: 0 };
        }
        releaseScanLock(lockFd);
        lockFd = null;
      } else {
        outcome = runStep(root, job, step, spawnFn, lockFd);
      }
      outcomes.push(outcome);
      if (index === lastLocked) {
        releaseScanLock(lockFd);
        lockFd = null;
      }
      if (!outcome.ok && !outcome.optional) {
        failed = true;
        break;
      }
    }
    const added = outcomes.reduce((sum, outcome) => sum + outcome.added, 0);
    const unread = outcomes.reduce((sum, outcome) => sum + (outcome.unread ?? 0), 0);
    const malformed = outcomes.reduce((sum, outcome) => sum + (outcome.malformed ?? 0), 0);
    const found = [
      scan.message,
      added ? `Dayforce added ${added} role${added === 1 ? "" : "s"}.` : "",
      unread ? `Dayforce could not read ${unread} board${unread === 1 ? "" : "s"}.` : "",
      malformed ? `Dayforce skipped ${malformed} malformed board entr${malformed === 1 ? "y" : "ies"}.` : "",
    ].filter(Boolean).join(" ");
    return {
      ...scan,
      rolesFound: scan.rolesFound + added,
      state: failed ? "failed" : "success",
      durationMs: Date.now() - startedAt,
      message: pipelineMessage(found, outcomes),
    };
  } finally {
    releaseScanLock(lockFd);
  }
}

function runResult(at, job, result) {
  return { at, durationMs: result.durationMs, state: result.state, attempt: result.attempt, message: result.message, rolesFound: result.rolesFound, engine: job.engine || "full" };
}

export async function recordCompletion(storePath, claim, result, inMemoryStore = null) {
  const at = nowIso();
  const apply = (store) => {
    const job = claim.job;
    const queueItem = claim.queueId && store.queue.find((item) => item.id === claim.queueId && item.claimToken === claim.claimToken);
    // A stale worker may finish after another worker reclaimed the item. Its
    // result must not overwrite the newer claim's run or job metadata.
    if (claim.queueId && !queueItem) {
      // Deleting the job takes its queue item, and no other worker has this run.
      const orphan = store.queue.some((item) => item.id === claim.queueId) ? null
        : store.runs.find((item) => item.id === claim.runId && item.state === "running");
      if (orphan) Object.assign(orphan, runResult(at, job, result));
      return;
    }
    const current = store.jobs.find((item) => item.id === job.id);
    if (current) {
      current.lastRunAt = at;
      current.rolesFoundCount = result.rolesFound;
      current.updatedAt = at;
      if (result.state === "failed") current.lastError = result.message;
      else delete current.lastError;
    }

    const run = store.runs.find((item) => item.id === claim.runId && item.jobId === job.id);
    if (run) Object.assign(run, runResult(at, job, result));
    else store.runs.unshift({ id: claim.runId || randomUUID(), jobId: job.id, ...runResult(at, job, result) });
    store.queue = store.queue.filter((item) => !(item.id === claim.queueId && item.claimToken === claim.claimToken));
    trimRuns(store);
  };
  if (inMemoryStore) apply(inMemoryStore);
  else await withScheduledStore(storePath, apply);
}

async function takeDueJob(storePath) {
  return withScheduledStore(storePath, (store) => {
    enqueueDueJobs(store);
    return claimDueJob(store);
  });
}

function requestedJobId(args) {
  const index = args.indexOf("--job");
  return index >= 0 ? args[index + 1] || null : null;
}

/** The step names a "Run now" request budgeted for, or null when the runner was started without them. */
export function requestedSteps(args) {
  const index = args.indexOf("--steps");
  return index >= 0 ? (args[index + 1] || "").split(",").filter(Boolean) : null;
}

/**
 * Stamp `<store>.tick`, the last-check time the Scheduled scans page shows.
 * The install scripts' cron and launchd lines touch it too; a scheduler that
 * calls the runner directly gets it from here.
 */
export function touchTick(storePath, now = new Date()) {
  const tick = `${storePath}.tick`;
  try {
    fs.mkdirSync(path.dirname(tick), { recursive: true });
    fs.closeSync(fs.openSync(tick, "a"));
    fs.utimesSync(tick, now, now);
  } catch (error) {
    process.stderr.write(`scheduler tick: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

async function main() {
  const root = getCareerOpsRoot();
  const args = process.argv.slice(2);
  const manualJobId = requestedJobId(args);
  const timeoutIndex = args.indexOf("--scan-timeout-minutes");
  const scanTimeoutMinutes = timeoutIndex < 0 ? undefined : Number(args[timeoutIndex + 1]);
  if (timeoutIndex >= 0 && (!manualJobId || !Number.isInteger(scanTimeoutMinutes) || scanTimeoutMinutes < 5 || scanTimeoutMinutes > 600)) {
    throw new Error("Manual scan timeout must be an integer from 5 to 600 minutes.");
  }
  const storePath = scheduledStorePath(root);
  const runnerResource = runnerResourcePath(storePath);
  // A start from the page's "Check due jobs now" is not the outside scheduler
  // checking in, so it must not refresh the heartbeat the page reports.
  if (!manualJobId && !args.includes("--interactive")) touchTick(storePath);

  // A long scoring run holds the runner lock across several 15-minute ticks.
  // A tick that finds it held has nothing to do, which is not a failure.
  let entered = false;
  try {
    return await withResourceLock(
      runnerResource,
      async () => {
        entered = true;
        // The inbox belongs to the 15-minute worker. Running one job by hand does not drain it.
        // The poll shares this lock so two workers cannot plan the same alert.
        if (!manualJobId) {
          try {
            await pollLinkedInInbox(root, {
              log: (line) => process.stderr.write(`${line}\n`),
            });
          } catch (error) {
            process.stderr.write(`linkedin inbox: ${error instanceof Error ? error.message : String(error)}\n`);
          }
        }
        let claim;
        if (manualJobId) {
          if (!isSafeScheduledId(manualJobId)) throw new Error("Invalid scheduled job identifier.");
          claim = await withScheduledStore(storePath, (store) => {
            const job = store.jobs.find((item) => item.id === manualJobId && item.status !== "deleted");
            if (!job) throw new Error("Scheduled job not found.");
            const manualClaim = claimManualJob(store, manualJobId);
            if (!manualClaim) throw new Error("Scheduled job is already running.");
            return manualClaim;
          });
        } else {
          claim = await takeDueJob(storePath);
        }

        if (!claim) return { status: "idle" };

        const result = executeJob(root, claim.job, manualJobId ? { scanTimeoutMinutes, plannedSteps: requestedSteps(args) } : { trigger: "schedule" });
        await recordCompletion(storePath, claim, result);
        return completionOutput(claim, result);
      },
      { timeoutMs: 1_000, staleMs: SCAN_TIMEOUT_MS * MAX_ATTEMPTS + 60_000 },
    );
  } catch (error) {
    if (!entered && !manualJobId && heldByAnotherRun(error)) return { status: "busy" };
    throw error;
  }
}

if (isMainModule(import.meta.url)) {
  main()
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
