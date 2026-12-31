import { inboxScoreTarget } from "./inbox-score-target.mjs";
import { evaluationGateForJob, evaluationNeedsReview } from "./job-gate.mjs";

// Turbopack is rooted at web/. The stats-health test checks this mirror against core.
import { scoringFact } from "./core/pipeline-health.mjs";
export * from "./core/pipeline-health.mjs";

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
 * A browser hold ends once a newer batch attempt exists. The row's chip and its
 * Save and score controls must agree on that.
 *
 * @param {{needsReview?: boolean, startedAt?: number} | null | undefined} browser
 * @param {{startedAt?: string} | null | undefined} batch
 */
export function browserHoldStands(browser, batch) {
  return Boolean(browser?.needsReview) && !(Date.parse(batch?.startedAt ?? "") > browser.startedAt);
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
  if (browser && !(Date.parse(batch?.startedAt ?? "") > browser.startedAt)) {
    if (browser.needsReview) return { state: "held", detail: browser.question ?? "" };
    if (browser.failed) return { state: "failed", detail: browser.error ?? "" };
  }
  return { state: batch?.state ?? "unscored", detail: batch?.detail ?? "" };
}

/** True while a row can still change on disk, so the open page keeps reading it. */
export function scoresMayChange(byUrl) {
  return Object.values(byUrl ?? {}).some(({ state }) => state === "scoring" || state === "paused" || state === "unconfirmed");
}

/**
 * The latest browser evaluation per posting URL, as `rowScoreState` reads it.
 *
 * @param {{kind?: string, input?: string, status?: string, startedAt: number, result?: {score?: number | null} | null, reportN?: number | null}[]} jobs
 */
export function browserEvaluations(jobs) {
  const latest = new Map();
  for (const job of jobs) {
    if (!job.input || job.kind !== "evaluate") continue;
    if (!latest.has(job.input) || job.startedAt > latest.get(job.input).startedAt) latest.set(job.input, job);
  }
  return new Map([...latest].map(([url, job]) => [url, {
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
    if (!job) continue;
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
  return health.map((fact) => (fact.key === "scoring" ? scoringFact({ ...scoringHealth, scoring: { counts } }) : fact));
}
