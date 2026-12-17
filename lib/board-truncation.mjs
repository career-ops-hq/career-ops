// @ts-check
// One reading of "this board was not fully read", for scan.mjs.
//
// Providers already signal a short read, but each under its own name, tagged
// on the returned jobs array: workdayTruncated, eightfoldTruncated,
// icimsTruncated, jibeapplyTruncated, adpTruncated, phenomTruncated, ... (19
// providers as of v1.39.0). scan.mjs read none of them, so a board cut short by
// a page cap, a 429 or a fetch error was counted as scanned and logged
// `reachable` in the portal-health ledger: partial coverage that looked
// complete.
//
// Google AIP-217 (https://google.aip.dev/217) is the standard shape for this:
// when an operation can partly succeed, the response must say what it could
// not reach, rather than return the partial result as if it were whole. This
// module is that check. A provider can set the canonical
// `jobs.truncated = { reason, fetched?, total? }`; the legacy per-provider
// `<name>Truncated` tags keep working without any provider change.

/**
 * @typedef {{ reason: string, fetched?: number, total?: number, source: string }} BoardTruncation
 */

// `<name>Truncated` on 19 providers; `peoplesoftIncomplete` is the one
// provider that names the same signal `<name>Incomplete`.
const LEGACY_TAG_RE = /^[a-z][A-Za-z0-9]*(?:Truncated|Incomplete)$/;

/**
 * @param {unknown} value
 * @returns {string}
 */
function reasonOf(value) {
  if (typeof value === 'string' && value) return value;
  if (value && typeof value === 'object') {
    const r = /** @type {any} */ (value).reason;
    if (typeof r === 'string' && r) return r;
  }
  return 'incomplete';
}

/**
 * Whether a provider's result says the board was only partly read, and why.
 *
 * @param {unknown} jobs - the array a provider's fetch() returned.
 * @returns {BoardTruncation | null}
 */
export function boardTruncation(jobs) {
  if (!Array.isArray(jobs)) return null;
  const anyJobs = /** @type {any} */ (jobs);
  const canonical = anyJobs.truncated;
  if (canonical) {
    /** @type {BoardTruncation} */
    const out = { reason: reasonOf(canonical), source: 'truncated' };
    if (typeof canonical === 'object') {
      if (Number.isFinite(canonical.fetched)) out.fetched = canonical.fetched;
      if (Number.isFinite(canonical.total)) out.total = canonical.total;
    }
    return out;
  }
  for (const key of Object.keys(jobs)) {
    if (!LEGACY_TAG_RE.test(key)) continue;
    const value = anyJobs[key];
    if (!value) continue;
    return { reason: value === true ? 'cap-or-fetch-error' : reasonOf(value), source: key };
  }
  return null;
}

/**
 * Mark a jobs array as partly read, in the canonical shape. Returns the array.
 *
 * @template T
 * @param {T[]} jobs
 * @param {string} reason - short machine-readable cause, e.g. 'page-cap', 'rate-limited'.
 * @param {{ fetched?: number, total?: number }} [counts]
 * @returns {T[]}
 */
export function markTruncated(jobs, reason, counts = {}) {
  // An 'entry-limit' is a sample the user asked for; any other reason is a
  // read the board did not finish on its own terms (a failed page, a source
  // window, ...). A sample never replaces such a mark, whichever a provider
  // records first, so a scan never calls a failed read an intentional sample.
  const prior = /** @type {any} */ (jobs).truncated;
  if (reason === 'entry-limit' && prior && typeof prior === 'object' && prior.reason && prior.reason !== 'entry-limit') return jobs;
  /** @type {any} */ (jobs).truncated = { ...counts, reason };
  return jobs;
}

/**
 * Mark a jobs array as read through keyword queries only (#7315), in the shape
 * providers/_types.js asks fetch() for: scan.mjs lists the board under "read
 * through keyword queries only", since every query can complete while titles
 * outside them are never seen. A blank keyword is a whole-board query, so a
 * list holding one is not scoped and the array is returned as it is.
 *
 * @template T
 * @param {T[]} jobs
 * @param {string} config - the portals.yml key that scopes the entry, e.g. 'keywords'.
 * @param {unknown} queries - the keywords the provider ran.
 * @returns {T[]}
 */
export function markKeywordScope(jobs, config, queries) {
  const list = Array.isArray(queries) ? queries.map((q) => String(q ?? '')) : [];
  if (list.length === 0 || list.some((q) => !q.trim())) return jobs;
  return Object.assign(jobs, { queryScope: { config, queries: list.map((q) => q.trim()) } });
}

/**
 * One summary fragment, e.g. "Apple (page-cap, 100 of 340)".
 *
 * @param {string} company
 * @param {BoardTruncation} t
 * @returns {string}
 */
export function describeTruncation(company, t) {
  if (t.reason === 'descriptions-omitted') {
    const counts = Number.isFinite(t.fetched) && Number.isFinite(t.total)
      ? `, ${t.fetched} of ${t.total} with descriptions`
      : '';
    return `${company} (descriptions omitted${counts})`;
  }
  const counts = Number.isFinite(t.fetched) && Number.isFinite(t.total)
    ? `, ${t.fetched} of ${t.total}`
    : Number.isFinite(t.fetched) ? `, ${t.fetched} read` : '';
  return `${company} (${t.reason}${counts})`;
}

/**
 * The scan headline for a set of partial boards. A descriptions-only board
 * returned every posting. A cap or a fetch error left postings unread.
 *
 * @param {BoardTruncation[]} truncations
 * @returns {string}
 */
export function partialBoardsNote(truncations) {
  const onlyDescriptions = truncations.length > 0
    && truncations.every((t) => t.reason === 'descriptions-omitted');
  return onlyDescriptions
    ? 'board(s) returned without some job descriptions'
    : 'board(s) only PARTLY read — postings beyond the cut were not scanned';
}

const PAGE_CAP_REPEAT_HINT = 'For a page cap (a provider not yet on providers/_paginate.mjs), raise max_pages on the entry or narrow its search; a fetch error or rate limit that repeats points at the board\'s host.';
const ENTRY_LIMIT_REPEAT_HINT = 'For entry-limit, remove max_pages / max_jobs from the entry: the board is read to its own end without them.';
const CEILING_REPEAT_HINT = 'For safety-ceiling, the board kept returning new postings for 10,000 requests: a provider bug to report, not a number to raise.';
const WINDOW_REPEAT_HINT = 'For source-window, the source will not page past a fixed result count for one query: split the entry into narrower queries (location or category facets).';
const NOT_CAP = new Set(['descriptions-omitted', 'entry-limit', 'safety-ceiling', 'source-window']);
const DESCRIPTIONS_REPEAT_HINT = 'For descriptions omitted, set greenhouse.fetchDetails: true on the entry when it is off. detailLimit caps how many bodies are fetched, including when that option is already on.';

/**
 * Advice when the same boards stay partial across runs. A descriptions-omitted
 * board already returned every posting, so raising max_pages does not fetch
 * the bodies. The descriptions line covers an entry that already has
 * greenhouse.fetchDetails, because detailLimit and a failed body fetch still
 * leave postings without one. Other reasons are a page cap or a problem at
 * the host.
 *
 * @param {Array<string | undefined>} reasons - One reason per repeated board.
 * @returns {string[]}
 */
export function partialRepeatHints(reasons) {
  const lines = [];
  if (reasons.some((r) => r === 'descriptions-omitted')) lines.push(DESCRIPTIONS_REPEAT_HINT);
  if (reasons.some((r) => r === 'entry-limit')) lines.push(ENTRY_LIMIT_REPEAT_HINT);
  if (reasons.some((r) => r === 'safety-ceiling')) lines.push(CEILING_REPEAT_HINT);
  if (reasons.some((r) => r === 'source-window')) lines.push(WINDOW_REPEAT_HINT);
  if (reasons.some((r) => !NOT_CAP.has(String(r)))) lines.push(PAGE_CAP_REPEAT_HINT);
  return lines;
}
