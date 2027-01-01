/**
 * pipeline-health.mjs — what the scanner and the batch scorer last did, read
 * from the ledgers they already write. Pure: text in, facts out.
 *
 *   data/scan-runs.tsv      one row per scan run (scan.mjs appendScanRunSummary)
 *   data/portal-health.tsv  one row per company per run (scan.mjs appendPortalHealth)
 *   batch/batch-state.tsv   one row per scored posting (batch/batch-runner.sh)
 *
 * A page that shows no new roles has to say whether the scan ran, so an idle
 * page and a broken scan do not look the same.
 */

import { inboxScoreTarget } from "./inbox-score-target.mjs";
import { evaluationGateForJob, evaluationNeedsReview } from "./job-gate.mjs";

const lines = (text) => String(text ?? "").split(/\r?\n/).filter((line) => line.trim() !== "");

const count = (cell) => {
  const n = Number(String(cell ?? "").trim());
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
};

// One spelling per posting URL: sync-batch-input.mjs writes `new URL(raw).href`,
// while the inbox keeps the address as it was typed.
const urlKey = (url) => {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
};

/** A map keyed by posting URL, so any spelling of one address finds its entry. */
export class PostingUrlMap extends Map {
  get(url) {
    return super.get(urlKey(url));
  }

  has(url) {
    return super.has(urlKey(url));
  }

  set(url, value) {
    return super.set(urlKey(url), value);
  }
}

const validTime = (cell) => {
  const text = String(cell ?? "").trim();
  return text && Number.isFinite(Date.parse(text)) ? text : null;
};

/**
 * Rows of data/scan-runs.tsv, oldest first. Columns are found by header name,
 * so a ledger with added columns still parses. A row with no readable
 * timestamp is dropped. scan.mjs appends today's wider rows under an old
 * header. Under the one without filtered_posting_age, which was inserted
 * mid-row, such a row keeps its date and status and its figures are null.
 *
 * @param {string | null | undefined} tsv
 * @returns {{timestamp: string, status: string, companies: number | null, boards: number | null, found: number | null, newAdded: number | null, errors: number | null}[]}
 */
export function parseScanRuns(tsv) {
  const rows = lines(tsv);
  if (rows.length < 2) return [];
  const header = rows[0].split("\t").map((cell) => cell.trim());
  const at = (name) => header.indexOf(name);
  const col = { timestamp: at("timestamp"), status: at("status"), companies: at("companies"), boards: at("boards"), found: at("found"), newAdded: at("new_added"), errors: at("errors") };
  if (col.timestamp < 0) return [];
  const shiftsWhenWider = at("filtered_posting_age") < 0;
  const out = [];
  for (const row of rows.slice(1)) {
    const cells = row.split("\t");
    // A row cut off part way would read as a run that checked 0 companies.
    if (cells.length < header.length) continue;
    const timestamp = validTime(cells[col.timestamp]);
    if (!timestamp) continue;
    const shifted = shiftsWhenWider && cells.length > header.length;
    const figure = (index) => (shifted ? null : index < 0 ? 0 : count(cells[index]));
    out.push({
      timestamp,
      status: col.status < 0 ? "" : String(cells[col.status] ?? "").trim(),
      companies: figure(col.companies),
      boards: figure(col.boards),
      found: figure(col.found),
      newAdded: figure(col.newAdded),
      errors: figure(col.errors),
    });
  }
  return out;
}

/**
 * The most recent scan run by timestamp, or null when none is recorded.
 *
 * @param {ReturnType<typeof parseScanRuns>} runs
 */
export function lastScanRun(runs) {
  let last = null;
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!last || Date.parse(run.timestamp) >= Date.parse(last.timestamp)) last = run;
  }
  return last;
}

export const WIDE_SCAN_DAYS = 7;

/**
 * The run that checked the most companies in the last `WIDE_SCAN_DAYS`, when
 * that is more than the latest run checked. A one-company run by hand is the
 * latest scan but says little about coverage, so the line names both. Null
 * when the latest run is already the widest.
 *
 * @param {ReturnType<typeof parseScanRuns>} runs
 * @returns {{timestamp: string, status: string, companies: number, found: number, newAdded: number, errors: number} | null}
 */
export function widerRecentScan(runs) {
  const last = lastScanRun(runs);
  if (!last || last.companies === null) return null;
  const floor = Date.parse(last.timestamp) - WIDE_SCAN_DAYS * 86_400_000;
  let widest = null;
  for (const run of runs) {
    if (run.status === "failed" || Date.parse(run.timestamp) < floor || run.companies <= last.companies) continue;
    if (!widest || run.companies > widest.companies || (run.companies === widest.companies && Date.parse(run.timestamp) > Date.parse(widest.timestamp))) widest = run;
  }
  return /** @type {ReturnType<typeof widerRecentScan>} */ (widest);
}

/**
 * How scan.mjs's portal-health statuses read to a person. The groups follow
 * scan.mjs computeConsecutiveFailures: reachable, empty and partial are a
 * board that answered. `unverified_zero` is a board that returned 0 jobs with
 * no successful response to confirm it. Every other status is a failed read,
 * including one this table does not list yet.
 */
export const PORTAL_STATUS = Object.freeze({
  reachable: { group: "ok", label: "Answered" },
  empty: { group: "ok", label: "Answered, 0 open jobs" },
  partial: { group: "partial", label: "Read only partly" },
  unverified_zero: { group: "unverified", label: "0 jobs, not confirmed" },
  slug_gone: { group: "failing", label: "Board address no longer exists" },
  network: { group: "failing", label: "Network error" },
  auth: { group: "failing", label: "Blocked (401 or 403)" },
  server: { group: "failing", label: "Server error (5xx)" },
  unknown: { group: "failing", label: "Unknown error" },
});

/** @param {string} status */
export function portalStatusInfo(status) {
  const key = String(status ?? "").trim();
  return Object.hasOwn(PORTAL_STATUS, key) ? PORTAL_STATUS[key] : { group: "failing", label: key ? `Failed (${key})` : "Failed" };
}

/**
 * Each company's most recent row in data/portal-health.tsv.
 *
 * @param {string | null | undefined} tsv
 * @returns {Map<string, {timestamp: string, status: string}>}
 */
export function latestPortalHealth(tsv) {
  const latest = new Map();
  const rows = lines(tsv);
  for (let i = 0; i < rows.length; i++) {
    const cells = rows[i].split("\t");
    if (cells.length < 3) continue;
    const timestamp = validTime(cells[0]);
    const company = cells[1].trim();
    if (!timestamp || !company) continue;
    const seen = latest.get(company);
    if (!seen || Date.parse(timestamp) >= Date.parse(seen.timestamp)) latest.set(company, { timestamp, status: cells[2].trim() });
  }
  return latest;
}

export const PORTAL_WINDOW_DAYS = 7;

/**
 * Portal counts from each company's latest check. `names`, when given, is the
 * boards portals.yml scans now, and each keeps its last result however old.
 * Without it, a company whose latest check is older than `windowDays` before
 * the newest check in the ledger is left out as removed or paused.
 *
 * @param {Map<string, {timestamp: string, status: string}>} latest
 * @param {{windowDays?: number, names?: Iterable<string> | null}} [options]
 * @returns {{checked: number, ok: number, partial: number, unverified: number, failing: number, asOf: string | null, problems: {company: string, status: string, label: string, group: string, timestamp: string}[]}}
 */
export function summarizePortals(latest, { windowDays = PORTAL_WINDOW_DAYS, names = null } = {}) {
  const only = names ? new Set(names) : null;
  let newest = -Infinity;
  for (const [company, row] of latest) {
    if (only && !only.has(company)) continue;
    newest = Math.max(newest, Date.parse(row.timestamp));
  }
  const summary = { checked: 0, ok: 0, partial: 0, unverified: 0, failing: 0, asOf: null, problems: [] };
  if (!Number.isFinite(newest)) return summary;
  summary.asOf = new Date(newest).toISOString();
  const floor = newest - windowDays * 86_400_000;
  for (const [company, row] of latest) {
    if (only && !only.has(company)) continue;
    if (!only && Date.parse(row.timestamp) < floor) continue;
    const info = portalStatusInfo(row.status);
    summary.checked += 1;
    summary[info.group] += 1;
    if (info.group === "failing" || info.group === "unverified") {
      summary.problems.push({ company, status: row.status, label: info.label, group: info.group, timestamp: row.timestamp });
    }
  }
  summary.problems.sort((a, b) => (a.group === b.group ? a.company.localeCompare(b.company) : a.group === "failing" ? -1 : 1));
  return summary;
}

const BATCH_STATE_HEADER = "id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries";

/**
 * batch/batch-state.tsv by posting URL. A URL listed twice keeps the attempt
 * that started last: batch-runner.sh rewrites a row where it is, so file order
 * does not tell which is newer.
 *
 * @param {string | null | undefined} tsv
 * @returns {Map<string, {status: string, error: string, startedAt: string, completedAt: string, retries: number}>}
 */
export function parseBatchState(tsv) {
  const byUrl = new Map();
  let rows = lines(tsv);
  if (rows.length === 0) return byUrl;
  // The runner's column order is fixed. A file that lost its header row keeps
  // its rows readable instead of dropping every skip back to "not scored".
  if (rows[0].split("\t")[0].trim() !== "id") rows = [BATCH_STATE_HEADER, ...rows];
  if (rows.length < 2) return byUrl;
  const header = rows[0].split("\t").map((cell) => cell.trim());
  const at = (name) => header.indexOf(name);
  const col = { url: at("url"), status: at("status"), error: at("error"), started: at("started_at"), completed: at("completed_at"), retries: at("retries") };
  if (col.url < 0 || col.status < 0) return byUrl;
  const text = (cells, index) => {
    const value = index < 0 ? "" : String(cells[index] ?? "").trim();
    return value === "-" ? "" : value;
  };
  for (const row of rows.slice(1)) {
    const cells = row.split("\t");
    const url = text(cells, col.url);
    const status = text(cells, col.status);
    if (!url || !status) continue;
    keepNewest(byUrl, urlKey(url), {
      status,
      error: text(cells, col.error),
      startedAt: text(cells, col.started),
      completedAt: text(cells, col.completed),
      retries: count(cells[col.retries]),
    });
  }
  return byUrl;
}

// A row with no readable start time cannot be ordered, so the later one wins.
function keepNewest(byUrl, key, row) {
  const seen = byUrl.get(key);
  if (seen && Date.parse(row.startedAt) < Date.parse(seen.startedAt)) return;
  byUrl.set(key, row);
}

/**
 * Whether the process named in the runner's PID file is alive. EPERM means it
 * exists and belongs to someone else.
 *
 * @param {string} pidText
 * @param {(pid: number, signal: number) => unknown} [kill]
 */
export function runnerAlive(pidText, kill = process.kill.bind(process)) {
  const pid = Number(String(pidText ?? "").trim());
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

/**
 * One optional ledger. A read error is reported beside the value, so the page
 * still renders and names the file.
 *
 * @template T
 * @param {() => T} read
 * @returns {{value: T | null, broken: boolean}}
 */
export function readLedger(read) {
  try {
    return { value: read(), broken: false };
  } catch {
    return { value: null, broken: true };
  }
}

/**
 * The runner's state from its PID file. A missing file is no runner. Any other
 * read error is `broken`: it does not say whether a run is alive.
 *
 * @param {() => string} read
 * @param {(pid: number, signal: number) => unknown} [kill]
 */
export function readRunner(read, kill) {
  try {
    return { active: runnerAlive(read(), kill), broken: false };
  } catch (err) {
    return { active: false, broken: err?.code !== "ENOENT" };
  }
}

export const SCORING_REFRESH_MS = 30_000;

/**
 * Calls `refresh` every `ms` and when the tab is shown again, never while it is
 * hidden. Returns the function that stops it.
 *
 * @param {Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">} doc
 * @param {() => void} refresh
 * @param {number} [ms]
 */
export function refreshWhileVisible(doc, refresh, ms = SCORING_REFRESH_MS) {
  const tick = () => {
    if (doc.visibilityState === "visible") refresh();
  };
  const timer = setInterval(tick, ms);
  doc.addEventListener("visibilitychange", tick);
  return () => {
    clearInterval(timer);
    doc.removeEventListener("visibilitychange", tick);
  };
}

/**
 * One map from the state files that exist, with the newest attempt per URL.
 *
 * @param {...(ReturnType<typeof parseBatchState> | null)} states
 */
export function mergeBatchStates(...states) {
  const merged = new Map();
  for (const state of states) for (const [url, row] of state ?? []) keepNewest(merged, url, row);
  return merged;
}

/**
 * Every state file, merged. One that cannot be read empties the result: showing
 * the other file alone could present an older attempt as the newest.
 *
 * @param {string[]} files
 * @param {(file: string) => any} read
 */
export function readBatchStates(files, read) {
  try {
    return { batch: mergeBatchStates(...files.map(read)), broken: false };
  } catch {
    return { batch: new Map(), broken: true };
  }
}

/**
 * Keep the browser attempt unless the ledger records a later start.
 * @param {number | undefined} startedAt
 * @param {{startedAt?: string} | null | undefined} batch
 */
export function browserAttemptStands(startedAt, batch) {
  return !(Date.parse(batch?.startedAt ?? "") > startedAt);
}

/**
 * The state one inbox row shows. A browser evaluation that is running,
 * stopped at a gate, or failed is newer than what the batch ledger says. `detail` belongs
 * to the attempt that won, so a browser hold never shows a batch question.
 *
 * @param {{running?: boolean, needsReview?: boolean, startedAt?: number, question?: string, failed?: boolean, error?: string} | null | undefined} browser
 * @param {{state: string, detail?: string, startedAt?: string} | null | undefined} batch
 * @returns {{state: string, detail: string}}
 */
export function rowScoreState(browser, batch) {
  if (browser?.running) return { state: "scoring", detail: "" };
  if (browser && browserAttemptStands(browser.startedAt, batch)) {
    if (browser.needsReview) return { state: "held", detail: browser.question ?? "" };
    if (browser.failed) return { state: "failed", detail: browser.error ?? "" };
  }
  return { state: batch?.state ?? "unscored", detail: batch?.detail ?? "" };
}

/**
 * True while a row can still change on disk, so the open page keeps reading it.
 * `unknown` counts: the state file may be readable again on the next read. So does a
 * posting finished in the last hour, because the runner takes it off the list only at
 * the end of its run. An older one is not waiting for that step.
 */
export function scoresMayChange(byUrl, now = Date.now()) {
  return Object.values(byUrl ?? {}).some(({ state, startedAt, completedAt }) => ["scoring", "paused", "unconfirmed", "unknown"].includes(state)
    || (["unscored", "skipped", "belowMinimum", "unrecorded"].includes(state) && now - Date.parse(completedAt || startedAt) < 3_600_000));
}

/**
 * The latest browser evaluation per posting URL, as `rowScoreState` reads it.
 *
 * @param {{kind?: string, input?: string, status?: string, startedAt: number, result?: {score?: number | null} | null, reportN?: number | null}[]} jobs
 */
export function browserEvaluations(jobs) {
  const latest = new PostingUrlMap();
  for (const job of jobs) {
    if (!job.input || job.kind !== "evaluate") continue;
    if (!latest.has(job.input) || job.startedAt > latest.get(job.input).startedAt) latest.set(job.input, job);
  }
  return new PostingUrlMap([...latest].map(([url, job]) => [url, {
    running: job.status === "running",
    needsReview: evaluationNeedsReview(job),
    startedAt: job.startedAt,
    score: job.result?.score ?? null,
    reportN: job.reportN ?? null,
    question: evaluationGateForJob(job)?.message ?? "",
    ...browserFailure(job),
  }]));
}

/**
 * What a browser evaluation that ended in an error adds to its row. The reason
 * is the last status line of its log.
 *
 * @param {{status?: string, steps?: {kind: string, label: string}[]}} job
 * @returns {{failed?: true, error?: string}}
 */
export function browserFailure(job) {
  if (job.status !== "error") return {};
  return { failed: true, error: job.steps?.findLast((step) => step.kind === "status")?.label ?? "" };
}

/**
 * The server's counts, moved to what each pending row shows once the browser's
 * own evaluations are applied.
 *
 * @param {Record<string, number>} counts
 * @param {Record<string, {state: string, startedAt?: string}>} byUrl
 * @param {string[]} pendingUrls
 * @param {ReturnType<typeof browserEvaluations>} browser
 */
export function countsWithBrowser(counts, byUrl, pendingUrls, browser) {
  const out = { ...counts };
  for (const url of pendingUrls) {
    const job = browser.get(url);
    if (!job || (!job.running && !browserAttemptStands(job.startedAt, byUrl[url]))) continue;
    const before = byUrl[url]?.state ?? "unscored";
    // A finished evaluation shows its score on the row, so it waits on nothing.
    if (!job.running && inboxScoreTarget(job).evaluated) {
      if (before in out) out[before] -= 1;
      continue;
    }
    const after = rowScoreState(job, byUrl[url]).state;
    if (before === after || !(before in out)) continue;
    out[before] -= 1;
    out[after] += 1;
  }
  return out;
}

/**
 * The health line with its scoring fact moved by the browser's own evaluations.
 * It reads the pending URLs from the server, not from the inbox rows, so every
 * pipeline tab words the same posting the same way.
 *
 * @param {{key: string}[]} health
 * @param {{counts: Record<string, number>, pendingUrls: string[], batchError?: boolean, runnerError?: boolean}} scoringHealth
 * @param {Record<string, {state: string, startedAt?: string}>} byUrl
 * @param {ReturnType<typeof browserEvaluations>} browser
 */
export function healthWithBrowser(health, scoringHealth, byUrl, browser) {
  const counts = countsWithBrowser(scoringHealth.counts, byUrl, scoringHealth.pendingUrls, browser);
  const facts = health.map((fact) => (fact.key === "scoring" ? scoringFact({ ...scoringHealth, scoring: { counts } }) : fact));
  return { facts, skippedCount: counts.skipped };
}

/**
 * Where one unscored posting stands with the scorer.
 *
 *   unscored  no scoring run has taken it
 *   scoring   a run took it and has not finished (batch status `processing`)
 *   unconfirmed  a run took it, and no live runner is known: it may have stopped
 *   paused    the run stopped on a rate limit and resumes later
 *   held      the run stopped for a person to answer a question (batch status `needs_confirmation`)
 *   failed    the run ended in an error
 *   skipped   the run closed it without a score (dealbreaker, expired posting)
 *   belowMinimum  the run scored it under the minimum score
 *   unrecorded  the run scored it, but wrote no usable tracker addition
 *   unknown   a batch state file could not be read
 *
 * Any other `completed` row is `unscored` here: the caller asks only about postings
 * that are still pending, and a finished score is shown from the tracker. It
 * keeps its start time, so it can end an older browser hold.
 *
 * @param {{status: string, error: string, startedAt: string, completedAt?: string} | null | undefined} row
 * @returns {{state: "unscored" | "scoring" | "unconfirmed" | "paused" | "held" | "failed" | "skipped" | "belowMinimum" | "unrecorded" | "unknown", detail: string, startedAt: string, completedAt?: string}}
 */
export function scoreState(row) {
  const status = String(row?.status ?? "").trim().toLowerCase();
  const detail = String(row?.error ?? "").trim();
  const startedAt = String(row?.startedAt ?? "").trim();
  const completedAt = String(row?.completedAt ?? "").trim();
  const finished = completedAt ? { completedAt } : {};
  if (status === "processing") return { state: "scoring", detail: "", startedAt };
  if (status === "paused_rate_limit" || status === "rate_limited") return { state: "paused", detail, startedAt };
  if (status === "needs_confirmation") return { state: "held", detail, startedAt };
  if (status === "failed") return { state: "failed", detail, startedAt };
  // batch-runner.sh writes this on a posting it scored under --min-score.
  if (status === "skipped" && detail === "below-min-score") return { state: "belowMinimum", detail: "", startedAt, ...finished };
  if (status === "skipped") return { state: "skipped", detail, startedAt, ...finished };
  // batch-runner.sh writes this reason on a completed row whose tracker row never comes.
  if (status === "completed" && detail.startsWith("no valid tracker addition:")) return { state: "unrecorded", detail, startedAt, ...finished };
  return { state: "unscored", detail: "", startedAt: status === "completed" ? startedAt : "", ...(status === "completed" ? finished : {}) };
}

/**
 * Score states for the pending inbox, plus their counts.
 *
 * @param {string[]} pendingUrls
 * @param {ReturnType<typeof parseBatchState>} batch
 * @param {{runnerActive?: boolean, batchError?: boolean}} [options] false when no batch runner is known
 *   to be alive. A `processing` row is then `unconfirmed`: a stopped run left it
 *   behind, or the workers of a killed runner are still finishing it.
 *   `batchError` marks every pending URL `unknown`.
 * @returns {{counts: {unscored: number, scoring: number, unconfirmed: number, paused: number, held: number, failed: number, skipped: number, belowMinimum: number, unrecorded: number}, byUrl: Record<string, {state: string, detail: string, startedAt: string, completedAt?: string}>}}
 */
export function inboxScoreStates(pendingUrls, batch, { runnerActive = true, batchError = false } = {}) {
  const counts = { unscored: 0, scoring: 0, unconfirmed: 0, paused: 0, held: 0, failed: 0, skipped: 0, belowMinimum: 0, unrecorded: 0 };
  const byUrl = {};
  for (const url of Array.isArray(pendingUrls) ? pendingUrls : []) {
    if (batchError) {
      byUrl[url] = { state: "unknown", detail: "", startedAt: "" };
      continue;
    }
    const state = scoreState(batch.get(urlKey(url)));
    if (state.state === "scoring" && !runnerActive) state.state = "unconfirmed";
    counts[state.state] += 1;
    if (state.state !== "unscored" || state.startedAt) byUrl[url] = state;
  }
  return { counts, byUrl };
}

/**
 * "3 hours ago" for a past instant, by the largest whole unit. Empty for an
 * unreadable or future instant, so a clock skew prints nothing, not "in 2h".
 *
 * @param {string | null | undefined} iso
 * @param {number} now epoch ms
 */
export function agoText(iso, now) {
  const then = Date.parse(String(iso ?? ""));
  if (!Number.isFinite(then) || !Number.isFinite(now) || then > now) return "";
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

export const STALE_SCAN_HOURS = 36;

/**
 * True when the last scan is older than `STALE_SCAN_HOURS`. Not every install
 * schedules a daily scan, so this is a prompt to check and not a failure.
 *
 * @param {string | null | undefined} iso
 * @param {number} now epoch ms
 */
export function scanIsStale(iso, now) {
  const then = Date.parse(String(iso ?? ""));
  return Number.isFinite(then) && now - then > STALE_SCAN_HOURS * 3_600_000;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * The three facts of the pipeline health line, as text. Each fact has a tone
 * so the page can mark it, and the tone is never the only signal: the text
 * says what is wrong.
 *
 *   scan     when the scanner last ran and what it added
 *   portals  how many watched boards failed their latest read
 *   scoring  how many found roles have no score, and why
 *
 * @param {{scanError?: boolean, portalLedgerError?: boolean, runnerError?: boolean, batchError?: boolean, portalsError?: boolean, lastScan: {timestamp: string, status?: string, companies: number | null, boards?: number | null, newAdded: number | null, errors: number | null} | null, widerScan?: {timestamp: string, companies: number, newAdded: number} | null, portals: {checked: number, failing: number, unverified: number, partial: number} | null, scoring: {counts: {unscored: number, scoring: number, unconfirmed: number, paused: number, held: number, failed: number, skipped: number, belowMinimum?: number, unrecorded?: number}}}} health
 * @param {number} now epoch ms
 * @returns {{key: "scan" | "portals" | "scoring", tone: "ok" | "warn" | "bad" | "idle", text: string, href: string, at?: string}[]}
 */
export function healthLine(health, now) {
  const out = [];
  const scan = health.lastScan;
  if (health.scanError) {
    out.push({ key: "scan", tone: "warn", text: "data/scan-runs.tsv could not be read, so the last scan is unknown", href: "/portals" });
  } else if (!scan) {
    out.push({ key: "scan", tone: "warn", text: "No scan recorded yet", href: "/explore" });
  } else {
    const ago = agoText(scan.timestamp, now);
    const stale = scanIsStale(scan.timestamp, now);
    const what = scan.companies === null
      ? ""
      // The ledger counts both board targets and keyword searches in boards.
      : `: ${scan.companies === 0 && scan.boards > 0 ? `${plural(scan.boards, "board or search", "boards or searches")} checked` : `${plural(scan.companies, "company", "companies")} checked`}, ${plural(scan.newAdded, "new role", "new roles")}`;
    const errors = scan.errors === null
      ? ", error count unavailable"
      : scan.errors > 0 ? `, ${plural(scan.errors, "error", "errors")}` : "";
    const failed = scan.status === "failed";
    const wider = health.widerScan && !stale
      ? `. Largest scan this week: ${plural(health.widerScan.companies, "company", "companies")}, ${plural(health.widerScan.newAdded, "new role", "new roles")}, ${agoText(health.widerScan.timestamp, now)}`
      : "";
    out.push({
      key: "scan",
      tone: failed ? "bad" : stale || errors ? "warn" : "ok",
      // A failed run's counts are not a result: new_added is written as 0.
      text: failed
        ? `Last scan ${ago || "recorded"} failed before it finished${errors}`
        : stale ? `Last scan ${ago}. No scan has run since` : `Last scan ${ago || "recorded"}${what}${errors}${wider}`,
      href: "/portals",
      at: scan.timestamp,
    });
  }

  const portals = health.portals;
  if (health.portalLedgerError) {
    out.push({ key: "portals", tone: "warn", text: "data/portal-health.tsv could not be read, so portal state is unknown", href: "/portals" });
  } else if (portals && portals.checked > 0) {
    const parts = [];
    if (portals.failing > 0) parts.push(`${portals.failing} of ${plural(portals.checked, "portal", "portals")} failing`);
    else if (portals.unverified > 0) parts.push(`${portals.checked - portals.unverified} of ${plural(portals.checked, "portal", "portals")} answered`);
    else parts.push(`All ${plural(portals.checked, "portal", "portals")} answered`);
    if (portals.unverified > 0) parts.push(`${portals.unverified} returned 0 jobs, not confirmed`);
    if (portals.partial > 0) parts.push(`${portals.partial} read only partly`);
    if (health.portalsError) parts.push("portals.yml could not be read, so removed boards may be counted");
    out.push({
      key: "portals",
      tone: portals.failing > 0 ? "bad" : health.portalsError || portals.unverified > 0 || portals.partial > 0 ? "warn" : "ok",
      text: parts.join(", "),
      href: "/portals",
    });
  } else {
    out.push({ key: "portals", tone: "idle", text: "No portal check recorded yet", href: "/portals" });
  }

  out.push(scoringFact(health));
  return out;
}

/** The health line's scoring fact. */
export function scoringFact(health) {
  const c = health.scoring.counts;
  const waiting = c.unscored + c.scoring + c.unconfirmed + c.paused + c.held + c.failed + c.skipped + (c.belowMinimum ?? 0) + (c.unrecorded ?? 0);
  if (health.batchError) {
    return { key: "scoring", tone: "warn", text: "batch/batch-state.tsv could not be read, so scoring state is unknown", href: "/pipeline" };
  } else if (waiting === 0) {
    return { key: "scoring", tone: "ok", text: "Every found role is scored", href: "/pipeline" };
  } else {
    const parts = [];
    if (c.unscored > 0) parts.push(`${plural(c.unscored, "role", "roles")} not scored yet`);
    if (c.scoring > 0) parts.push(`${c.scoring} scoring now`);
    if (c.unconfirmed > 0) parts.push(`${c.unconfirmed} may have stopped scoring${health.runnerError ? " (batch-runner.pid could not be read)" : ""}`);
    if (c.paused > 0) parts.push(`${c.paused} paused on a rate limit`);
    if (c.held > 0) parts.push(`${c.held} held for review`);
    if (c.failed > 0) parts.push(`${c.failed} scoring failed`);
    if (c.skipped > 0) parts.push(`${c.skipped} closed without a score`);
    if (c.belowMinimum > 0) parts.push(`${c.belowMinimum} scored below your minimum`);
    if (c.unrecorded > 0) parts.push(`${c.unrecorded} scored but missing from the tracker`);
    return { key: "scoring", tone: c.failed > 0 ? "bad" : "warn", text: parts.join(", "), href: "/pipeline" };
  }
}
