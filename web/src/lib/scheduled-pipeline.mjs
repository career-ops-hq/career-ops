import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { loadYaml } from "./core/yaml-document.mjs";

// The optional steps a scheduled job runs after its scan succeeds, in the
// order a cron or systemd pipeline ran them before this existed: find reposts,
// close expired postings, archive the pending postings, score the new rows, and
// rebuild the ranked list. A job without `pipeline` scans only, as before.

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
// flock -E: its own exit for a lock it could not get, apart from its other errors.
const LOCK_BUSY_EXIT = 75;
// batch-runner.sh --fail-on-error: the batch finished, but some offers failed.
const OFFERS_FAILED_EXIT = 65;
export const STEP_TIMEOUT_MS = 120 * 60 * 1_000;

/**
 * @param {unknown} raw the request's `pipeline` value
 * @param {object | undefined} base the stored value, kept when the request omits it
 * @param {{ create?: boolean }} [options] `create` gives a new job the default steps when the request omits them
 */
export function cleanPipeline(raw, base, options = {}) {
  if (raw === undefined) {
    if (base === undefined && options.create) return cleanPipeline({});
    return base;
  }
  if (raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid pipeline steps.");
  const flag = (key) => raw[key] === true;
  const result = {
    verify: flag("verify"),
    detectReposts: raw.detectReposts === undefined ? true : flag("detectReposts"),
    liveness: flag("liveness"),
    archivePostings: flag("archivePostings"),
    refresh: flag("refresh"),
    commute: flag("commute"),
  };
  if (raw.score !== undefined && raw.score !== null) {
    const score = raw.score;
    if (typeof score !== "object" || Array.isArray(score)) throw new Error("Invalid scoring step.");
    const model = typeof score.model === "string" ? score.model.trim() : "";
    if (model && !MODEL_RE.test(model)) throw new Error("Invalid scoring model.");
    const limit = Number(score.limit);
    result.score = {
      ...(model ? { model } : {}),
      limit: Number.isFinite(limit) ? Math.min(500, Math.max(1, Math.round(limit))) : 20,
      livenessGate: score.livenessGate === true,
      resumePaused: score.resumePaused === true,
    };
  }
  return result;
}

/**
 * What a saved-company scan looks at. "broad" also runs the portals.yml
 * search_queries, so discovery is not limited to the saved list.
 * "company-only" checks the saved list and nothing else. A job with no scope
 * is broad. The full-board engine is always broad.
 */
export const SCAN_SCOPES = Object.freeze(["broad", "company-only"]);

/** @param {{ engine?: string, scope?: string } | null | undefined} job */
export function scanScope(job) {
  if (job?.engine !== "portals") return "broad";
  return job.scope === "company-only" ? "company-only" : "broad";
}

/**
 * @param {unknown} raw the request's `scope` value
 * @param {string | undefined} base the stored value, kept when the request omits it
 */
export function cleanScope(raw, base) {
  if (raw === undefined) return base;
  if (typeof raw === "string" && SCAN_SCOPES.includes(raw)) return raw;
  throw new Error("Invalid search scope.");
}

/**
 * A new saved-company job is broad unless it asks otherwise. A job saved before
 * `scope` existed stays company-only, so an edit cannot start search queries.
 *
 * @param {unknown} raw the request's `scope` value
 * @param {{ engine?: string, scope?: string } | undefined} saved the job being edited
 */
export function resolveScope(raw, saved) {
  return cleanScope(raw, saved?.scope) ?? (saved?.engine === "portals" ? "company-only" : "broad");
}

/** Extra scan.mjs flags. The full-board engine takes none of these. */
export function pipelineScanArgs(job) {
  const pipeline = job.pipeline;
  if (!pipeline || job.engine !== "portals") return [];
  return pipeline.verify ? ["--verify"] : [];
}

/** @param {string} root the user's data root */
function hasDayforceBoards(root) {
  try {
    const config = loadYaml(fs.readFileSync(path.join(root, "portals.yml"), "utf8"));
    return Array.isArray(config?.dayforce_boards) && config.dayforce_boards.length > 0;
  } catch (error) {
    // A file that cannot be read or parsed keeps the step, so the run names it.
    return error?.code !== "ENOENT";
  }
}

// One plugin call fills about ten rows inside the plugin's hook time limit and
// says "run again" while rows remain, so the step repeats it within a cap.
const COMMUTE_MAX_PASSES = 30;

function commutePluginEnabled(dataRoot) {
  if (!dataRoot) return false;
  try {
    const config = loadYaml(fs.readFileSync(path.join(dataRoot, "config", "plugins.yml"), "utf8"));
    return config?.plugins?.commute?.enabled === true;
  } catch (error) {
    // Only a missing file means "off"; any other fault keeps the step, so the run names it.
    return error?.code !== "ENOENT";
  }
}

/**
 * The lane inbox scan.mjs writes: the environment's, else the one in the
 * data-root .env, which scan.mjs loads and this process does not.
 */
export function laneInbox(root, codeRoot, env = process.env) {
  // As dotenv does: a set variable wins, even when empty.
  if (env.CAREER_OPS_PIPELINE !== undefined || !root) return env.CAREER_OPS_PIPELINE?.trim() || "";
  try {
    // scan.mjs's own parser. Without it, scan.mjs loads no .env either.
    const { parse } = createRequire(path.join(codeRoot, "package.json"))("dotenv");
    return parse(fs.readFileSync(path.join(root, ".env"), "utf8")).CAREER_OPS_PIPELINE?.trim() || "";
  } catch {
    return "";
  }
}

/**
 * The commands to run after a successful scan. `optional` steps may fail
 * without failing the run; `scanLock` steps reach job boards and share the
 * scan's cross-user lock.
 *
 * @param {object} job
 * @param {string} codeRoot
 * @param {string} [root] the user's data root; a saved-company scan reads the Dayforce boards its portals.yml lists
 * @returns {{ name: string, command: string, args: string[], optional: boolean, scanLock: boolean, repeat?: { whileOutput: string, maxPasses: number } }[]}
 */
export function postScanSteps(job, codeRoot, root, lane = laneInbox(root, codeRoot)) {
  const pipeline = job.pipeline;
  const node = process.execPath;
  const hasScript = (script) => fs.existsSync(path.join(codeRoot, script));
  const steps = [];
  // The scan writes to a lane inbox when this is set; the later steps must read it.
  const inbox = lane ? ["--pipeline", lane] : [];
  // scan.mjs has no Dayforce provider, so scan-dayforce.mjs reads those boards.
  if (job.engine === "portals" && root && hasDayforceBoards(root)) {
    steps.push({ name: "dayforce", command: node, args: ["scan-dayforce.mjs"], optional: true, scanLock: true, jobPortals: true, countOffers: true });
  }
  if (!pipeline) return steps;
  if (pipeline.detectReposts !== false) {
    steps.push({ name: "reposts", command: node, args: ["detect-reposts.mjs", "--window", "30", "--min-span", "14", "--summary"], optional: true, scanLock: false });
  }
  if (pipeline.liveness) {
    steps.push({ name: "liveness", command: node, args: ["check-liveness.mjs", "--tracker", "--pipeline", "--discard-expired", "--apply", "--uncertain-ok", "--expired-ok"], optional: true, scanLock: true });
  }
  if (pipeline.commute && commutePluginEnabled(root)) {
    steps.push({
      name: "commute",
      command: node,
      args: ["plugins.mjs", "run", "commute", "ingest"],
      optional: true,
      scanLock: false,
      repeat: { whileOutput: "run again", maxPasses: COMMUTE_MAX_PASSES },
    });
  }
  // Before scoring: it checks scored rows off, and --pipeline archives only pending ones.
  if (pipeline.archivePostings) {
    steps.push({ name: "archive", command: node, args: ["archive-posting.mjs", "--pipeline", "--failures-ok"], optional: true, scanLock: false, relock: true });
  }
  if (pipeline.score) {
    const { model, limit, livenessGate, resumePaused } = pipeline.score;
    // An install with its own batch-input builder keeps using it.
    const ownBuilder = "batch/pipeline-to-batch-input.mjs";
    steps.push({ name: "batch input", command: node, args: hasScript(ownBuilder) ? [ownBuilder] : ["sync-batch-input.mjs", ...inbox], optional: false, scanLock: false });
    const args = [
      "batch/batch-runner.sh",
      ...(model ? ["--model", model] : []),
      "--limit", String(limit),
      // The runner otherwise exits 0 with failed offers, and the run would count as scored.
      "--fail-on-error",
      ...(livenessGate ? ["--liveness-gate"] : []),
    ];
    // Some failed offers fail the run, but the scored ones still get the later steps.
    steps.push({ name: "scoring", command: "bash", args, optional: false, scanLock: false, continueOnExit: OFFERS_FAILED_EXIT });
    // A default run skips rows paused by a spend or session limit.
    if (resumePaused) steps.push({ name: "paused rows", command: "bash", args: [...args, "--resume-paused"], optional: false, scanLock: false, continueOnExit: OFFERS_FAILED_EXIT });
  }
  if (pipeline.refresh) {
    // The last three rebuild the ranked list and arrive with #9029; until then only the first runs.
    const scripts = ["reconcile-pipeline.mjs", "build-features.mjs", "rescore.mjs", "shortlist.mjs"].filter(hasScript);
    for (const script of scripts) {
      const summary = script === "rescore.mjs" || script === "shortlist.mjs" ? ["--summary"] : [];
      // reconcile-pipeline.mjs reads the lane from the environment itself.
      steps.push({ name: "refresh", command: node, args: [script, ...summary], optional: false, scanLock: false });
    }
  }
  return steps;
}

// Mirrors MAX_ATTEMPTS in scripts/scheduled-jobs-runner.mjs.
const SCAN_ATTEMPTS = 3;

/**
 * How long a "Run now" request lets the runner work: the scan budget, plus the
 * wait for the shared scan lock, plus the time limit of every follow-up step.
 */
export function runNowTimeoutMs(scanBudgetMs, job, codeRoot, root, env = process.env, steps = postScanSteps(job, codeRoot, root)) {
  const lockMs = env.CAREER_OPS_SCAN_LOCK_FILE?.trim() ? lockWaitSeconds(env) * 1_000 : 0;
  // A step that takes the lock again can wait for it a second time.
  const relockMs = steps.some((step) => step.relock) ? lockMs : 0;
  // The job's or the environment's scan limit may exceed the route's budget, and
  // a failed scan is tried three times, each with that limit.
  const set = [job.scanTimeoutMinutes, env.CAREER_OPS_SCHEDULED_SCAN_TIMEOUT_MINUTES].map(Number).find((n) => n > 0);
  const scanMs = Math.max(scanBudgetMs, set ? (Math.min(600, Math.max(5, Math.round(set))) * SCAN_ATTEMPTS + 1) * 60_000 : 0);
  // Node fires a timer past 2^31-1 ms at once.
  return Math.min(2_147_483_647, scanMs + lockMs + relockMs + steps.length * STEP_TIMEOUT_MS);
}

/**
 * A "Run now" request's time limit, and the runner arguments naming the steps it
 * covers: a step that a later config change adds waits for the next run.
 */
export function runNowPlan(scanBudgetMs, job, codeRoot, root, env = process.env) {
  const steps = postScanSteps(job, codeRoot, root);
  return {
    timeoutMs: runNowTimeoutMs(scanBudgetMs, job, codeRoot, root, env, steps),
    runnerArgs: ["--steps", steps.map((step) => step.name).join(",")],
  };
}

function lockWaitSeconds(env) {
  const waitMinutes = Number(env.CAREER_OPS_SCAN_LOCK_WAIT_MINUTES);
  return Number.isFinite(waitMinutes) && waitMinutes >= 0 ? Math.round(waitMinutes * 60) : 90 * 60;
}

/**
 * Take the cross-user scan lock named by CAREER_OPS_SCAN_LOCK_FILE, so users
 * who share one egress IP scan one at a time. flock(1) locks the file
 * description this process opened and passes as fd 3, so the lock outlives the
 * flock process, works across containers that mount the same file, and drops
 * when this process closes the fd or dies. The directory locks elsewhere in
 * the app judge staleness by PID, which another container cannot see.
 *
 * @returns {number | null} the fd to pass to releaseScanLock, or null when no lock is configured
 */
export function acquireScanLock(env = process.env, spawnFn) {
  const lockPath = env.CAREER_OPS_SCAN_LOCK_FILE?.trim();
  if (!lockPath) return null;
  const waitSeconds = lockWaitSeconds(env);
  const fd = fs.openSync(lockPath, "a");
  const result = spawnFn("flock", ["-E", String(LOCK_BUSY_EXIT), "-w", String(waitSeconds), "3"], {
    stdio: ["ignore", "ignore", "pipe", fd],
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status === 0) return fd;
  fs.closeSync(fd);
  if (result.error) throw new Error(`Could not take the shared scan lock: ${result.error.message}`);
  if (result.status !== LOCK_BUSY_EXIT) throw new Error(`Could not take the shared scan lock: flock exited with ${result.status ?? result.signal}.`);
  throw Object.assign(new Error(`Another scan held the shared scan lock for ${Math.round(waitSeconds / 60)} minutes.`), { code: "SCAN_LOCK_TIMEOUT" });
}

export function releaseScanLock(fd) {
  if (fd === null || fd === undefined) return;
  try {
    fs.closeSync(fd);
  } catch {
    // Closing an fd that is already closed leaves nothing to release.
  }
}

/** One line for the run history: the scan message plus each step that did not pass. */
export function pipelineMessage(scanMessage, outcomes) {
  const failed = outcomes.filter((outcome) => !outcome.ok);
  if (!outcomes.length) return scanMessage;
  if (!failed.length) return `${scanMessage} Ran ${outcomes.length} follow-up step${outcomes.length === 1 ? "" : "s"}.`;
  const names = [...new Set(failed.map((outcome) => outcome.name))].join(", ");
  return `${scanMessage} Follow-up step failed: ${names}.`;
}
