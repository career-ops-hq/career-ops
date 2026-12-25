import fs from "node:fs";
import path from "node:path";

// The optional steps a scheduled job runs after its scan succeeds, in the
// order a cron or systemd pipeline ran them before this existed: find reposts,
// close expired postings, score the new rows, archive the scored postings, and
// rebuild the ranked list. A job without `pipeline` scans only, as before.

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
// flock -E: its own exit for a lock it could not get, apart from its other errors.
const LOCK_BUSY_EXIT = 75;
// batch-runner.sh --fail-on-error: the batch finished, but some offers failed.
const OFFERS_FAILED_EXIT = 65;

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

const VENDOR_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

function cleanVendorList(value, label) {
  if (!Array.isArray(value)) throw new Error(`Invalid ${label}.`);
  const names = [...new Set(value.map((item) => (typeof item === "string" ? item.trim().toLowerCase() : "")))].filter(Boolean);
  if (names.length > 20 || names.some((name) => !VENDOR_RE.test(name))) throw new Error(`Invalid ${label}.`);
  return names;
}

/**
 * Options of the full-board engine that the reverse-ATS sweep needs: a vendor
 * allow or skip list, Playwright liveness on matches, and a dated markdown
 * digest under the data root. A job with `fullScan` scans every source the
 * engine knows with no per-source cap, unless `vendors` narrows it.
 *
 * @param {unknown} raw the request's `fullScan` value
 * @param {object | undefined} base the stored value, kept when the request omits it
 */
export function cleanFullScan(raw, base) {
  if (raw === undefined) return base;
  if (raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid full scan options.");
  const vendors = raw.vendors === undefined ? [] : cleanVendorList(raw.vendors, "vendor list");
  const skipVendors = raw.skipVendors === undefined ? [] : cleanVendorList(raw.skipVendors, "skipped vendor list");
  return {
    ...(vendors.length ? { vendors } : {}),
    ...(skipVendors.length ? { skipVendors } : {}),
    liveness: raw.liveness === true,
    report: raw.report === true,
  };
}

/** Where a job's markdown digests go; the engine writes `<date>.md` there. */
export const FULL_SCAN_REPORT_DIR = "reverse-ats-digests";

/**
 * scan-ats-full.mjs flags for a job's `fullScan` options. Empty when the job
 * has none, so the caller keeps its --ats and --limit.
 */
export function fullScanArgs(job, root) {
  const fullScan = job.fullScan;
  if (!fullScan || job.engine === "portals") return [];
  return [
    ...(fullScan.vendors?.length ? ["--vendors", fullScan.vendors.join(",")] : []),
    ...(fullScan.skipVendors?.length ? ["--skip-vendors", fullScan.skipVendors.join(",")] : []),
    ...(fullScan.liveness ? ["--liveness"] : []),
    ...(fullScan.report && root ? ["--md-out", path.join(root, FULL_SCAN_REPORT_DIR)] : []),
  ];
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

/** Extra scan.mjs flags. The full-board engine takes none of these. */
export function pipelineScanArgs(job) {
  const pipeline = job.pipeline;
  if (!pipeline || job.engine !== "portals") return [];
  return pipeline.verify ? ["--verify"] : [];
}

/**
 * The commands to run after a successful scan. `optional` steps may fail
 * without failing the run; `scanLock` steps reach job boards and share the
 * scan's cross-user lock.
 *
 * @param {object} job
 * @param {string} codeRoot
 * @returns {{ name: string, command: string, args: string[], optional: boolean, scanLock: boolean }[]}
 */
export function postScanSteps(job, codeRoot) {
  const pipeline = job.pipeline;
  if (!pipeline) return [];
  const node = process.execPath;
  const hasScript = (script) => fs.existsSync(path.join(codeRoot, script));
  const steps = [];
  if (pipeline.detectReposts !== false) {
    steps.push({ name: "reposts", command: node, args: ["detect-reposts.mjs", "--window", "30", "--min-span", "14", "--summary"], optional: true, scanLock: false });
  }
  if (pipeline.liveness) {
    steps.push({ name: "liveness", command: node, args: ["check-liveness.mjs", "--tracker", "--pipeline", "--discard-expired", "--apply", "--uncertain-ok", "--expired-ok"], optional: true, scanLock: true });
  }
  if (pipeline.score) {
    const { model, limit, livenessGate, resumePaused } = pipeline.score;
    // An install with its own batch-input builder keeps using it.
    const ownBuilder = "batch/pipeline-to-batch-input.mjs";
    steps.push({ name: "batch input", command: node, args: [hasScript(ownBuilder) ? ownBuilder : "sync-batch-input.mjs"], optional: false, scanLock: false });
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
  if (pipeline.archivePostings) {
    steps.push({ name: "archive", command: node, args: ["archive-posting.mjs", "--pipeline", "--failures-ok"], optional: true, scanLock: false });
  }
  if (pipeline.refresh) {
    // The last three rebuild the ranked list and arrive with #9029; until then only the first runs.
    for (const script of ["reconcile-pipeline.mjs", "build-features.mjs", "rescore.mjs", "shortlist.mjs"].filter(hasScript)) {
      const summary = script === "rescore.mjs" || script === "shortlist.mjs" ? ["--summary"] : [];
      steps.push({ name: "refresh", command: node, args: [script, ...summary], optional: false, scanLock: false });
    }
  }
  return steps;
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
  const waitMinutes = Number(env.CAREER_OPS_SCAN_LOCK_WAIT_MINUTES);
  const waitSeconds = Number.isFinite(waitMinutes) && waitMinutes >= 0 ? Math.round(waitMinutes * 60) : 90 * 60;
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
