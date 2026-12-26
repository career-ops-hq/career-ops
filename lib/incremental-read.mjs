// @ts-check
// Incremental board reads: read a board only down to the postings an earlier
// scan already recorded, and re-read each board in full on a fixed rotation.
//
// Why: a provider that walks every page of every board on every run asks a
// shared edge (Workday's Cloudflare WAF fronts every tenant) for the whole
// board each day, although almost all of it was read the day before. That
// volume is what the edge challenges, and once it does, every board behind it
// is refused for the rest of the run. A board sorted newest-first holds all of
// its new postings above the first page made only of known ones, so the pages
// past that point carry nothing a scan can add.
//
// Contract with providers (kept pure: no file access, only ctx):
//   ctx.isKnownPosting(job) -> boolean  true when scan-history already has the
//                                       posting (any status, any earlier run).
//   ctx.fullRead            -> boolean  this run reads the board in full.
//
// "This page is known" says nothing about the pages below it: an earlier read
// may have hit a cap before reaching them, or judged them under a filter that
// has moved since. So the stop needs a second fact, a coverage record per
// board: the board was read down to its end, and every posting on it was judged
// under these settings. scan.mjs sets ctx.fullRead unless that record exists
// and matches (coverageAllowsStop), and a read that leaves a gap drops it
// (nextCoverage).
//
// A provider that sorts newest-first and declares `incremental: true` stops
// paging at the first non-empty page whose postings are all known, unless
// ctx.fullRead is set. A caller that passes neither (scan-ats-full.mjs,
// verify-portals.mjs, discover-ats.mjs) gets the full read it always got.

import { createHash } from 'node:crypto';

/** One JSON file per incremental provider, under the data root (provider-id-cache.mjs format). */
export const BOARD_COVERAGE_DIR = 'data/cache/board-coverage';

/** Default for scan_history.full_read_every_days: each board is read in full at least once a week. */
export const DEFAULT_FULL_READ_EVERY_DAYS = 7;

/**
 * Days between full reads of one board, from portals.yml
 * `scan_history.full_read_every_days`. 1 reads every board in full on every
 * run (incremental reads off). Anything else invalid falls back to the default.
 *
 * @param {any} config - Parsed portals.yml.
 * @returns {number}
 */
export function resolveFullReadEveryDays(config) {
  const raw = config?.scan_history?.full_read_every_days;
  const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_FULL_READ_EVERY_DAYS;
}

/**
 * 32-bit FNV-1a. Stable across runs, platforms and Node versions, which is all
 * the rotation needs: the same board must land on the same day of the cycle.
 *
 * @param {string} s
 * @returns {number}
 */
function fnv1a(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * The identity a board keeps across runs: the endpoint it is read from, not
 * its display name or its position in portals.yml.
 *
 * @param {{ name?: string, api?: string, careers_url?: string }} entry
 * @param {string} providerId
 * @returns {string}
 */
export function boardRotationKey(entry, providerId) {
  const where = (typeof entry?.api === 'string' && entry.api)
    || (typeof entry?.careers_url === 'string' && entry.careers_url)
    || String(entry?.name ?? '');
  return `${providerId}|${where.trim().toLowerCase()}`;
}

/**
 * Whether `date` is this board's full-read day. Each board gets one fixed day
 * in every `everyDays`-day cycle, spread across the cycle by a hash of its
 * key, so a run re-reads about 1/everyDays of the boards in full and every
 * board is read in full once per cycle on consecutive daily runs.
 *
 * @param {string} boardKey - boardRotationKey().
 * @param {string} date - Local day, YYYY-MM-DD.
 * @param {number} everyDays
 * @returns {boolean}
 */
export function isFullReadDay(boardKey, date, everyDays) {
  if (!Number.isInteger(everyDays) || everyDays <= 1) return true;
  const day = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
  if (!Number.isFinite(day)) return true; // no usable date: never skip coverage
  return fnv1a(boardKey) % everyDays === ((day % everyDays) + everyDays) % everyDays;
}

// portals.yml keys that list what to scan. They decide nothing about a posting
// on a board already listed, so adding a company must not re-read every board.
// Every other key counts, so a new filter key is covered without an edit here.
const TARGET_LIST_KEYS = new Set(['tracked_companies', 'job_boards', 'search_queries']);

/** JSON with object keys sorted, so reordering portals.yml changes nothing. */
function stableJson(value) {
  return JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
    : v));
}

/**
 * Hash of everything that decides which of a board's postings are read and
 * kept: portals.yml minus its target lists, the board's own entry (its
 * keywords, max_pages and filters), and the inputs that live outside
 * portals.yml.
 *
 * @param {any} config - Parsed portals.yml.
 * @param {any} entry - The board's entry; keys scan.mjs adds (`_provider`, ...) are ignored.
 * @param {Record<string, unknown>} [outside] - e.g. profile values, blacklist verdict.
 * @returns {string}
 */
export function boardSettingsHash(config, entry, outside = {}) {
  const settings = Object.fromEntries(Object.entries(config || {}).filter(([k]) => !TARGET_LIST_KEYS.has(k)));
  const own = Object.fromEntries(Object.entries(entry || {}).filter(([k]) => !k.startsWith('_')));
  return createHash('sha256').update(stableJson({ settings, own, outside })).digest('hex').slice(0, 32);
}

/**
 * @typedef {{ fullReadOn: string, settings: string }} BoardCoverage
 *   fullReadOn: local day the board was last read down to its end.
 *   settings: boardSettingsHash() its postings were judged under.
 */

/**
 * Whether an all-known page may end this board's read.
 *
 * A record older than the rotation cycle does not count: on a day no scan ran,
 * the board's rotation day passed without its full read.
 *
 * @param {any} record - The stored BoardCoverage, if any.
 * @param {string} settings
 * @param {string} date - Local day, YYYY-MM-DD.
 * @param {number} everyDays
 * @returns {boolean}
 */
export function coverageAllowsStop(record, settings, date, everyDays) {
  if (!record || typeof record !== 'object' || record.settings !== settings) return false;
  const age = (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${record.fullReadOn}T00:00:00Z`)) / 86_400_000;
  return age >= 0 && age <= everyDays;
}

/**
 * The board's coverage after a read, or null when the read left postings that
 * are unread or unrecorded.
 *
 * @param {any} record - The coverage before the read.
 * @param {{ settings: string, date: string, stoppedAtKnown: boolean, truncated: boolean, dateWindow: boolean }} read
 *   dateWindow: the run had --since / --posted-after / --posted-before, whose
 *   cut is this run's alone and is not written to scan-history.
 * @returns {BoardCoverage|null}
 */
export function nextCoverage(record, { settings, date, stoppedAtKnown, truncated, dateWindow }) {
  if (truncated || dateWindow) return null;
  if (!stoppedAtKnown) return { fullReadOn: date, settings };
  return record?.settings === settings ? record : null;
}

/**
 * The key function scan-history URLs are recorded under for incremental
 * providers: each provider's own stable posting id (`dedupKey`), so a posting
 * whose URL slug changes (a retitled Workday req) is still recognized. Only
 * providers that declare `incremental: true` contribute, so the observed set
 * holds their postings and nothing else.
 *
 * @param {Iterable<{ incremental?: boolean, dedupKey?: (job: {url: string}) => string|null }> | Map<string, any>} providers
 *   The provider registry (a Map, as loadProviders returns) or a list.
 * @returns {((url: string) => string|null) | null} null when no provider is incremental.
 */
export function observedKeyFn(providers) {
  const list = providers instanceof Map ? [...providers.values()] : [...(providers || [])];
  const keyers = list
    .filter((p) => p?.incremental === true && typeof p.dedupKey === 'function')
    .map((p) => /** @type {(job: {url: string}) => string|null} */ (p.dedupKey));
  if (keyers.length === 0) return null;
  return (url) => {
    if (typeof url !== 'string' || !url) return null;
    for (const key of keyers) {
      let k = null;
      try { k = key({ url }); } catch { k = null; }
      if (k) return k;
    }
    return null;
  };
}

/**
 * ctx.isKnownPosting for one run.
 *
 * @param {Set<string>} observedKeys - keys of every scan-history row, any status.
 * @param {(url: string) => string|null} keyOf - observedKeyFn().
 * @returns {(job: { url?: string }) => boolean}
 */
export function knownPostingPredicate(observedKeys, keyOf) {
  return (job) => {
    const k = keyOf(job?.url ?? '');
    return k !== null && observedKeys.has(k);
  };
}
