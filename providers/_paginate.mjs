// @ts-check
// One pagination loop for every paginating provider: it ends a board walk only
// on proof the board is done, never on a fixed count.
//
// Why this exists. Providers each ran their own loop, and each loop ended on
// `page === MAX_PAGES - 1` or `jobs.length >= MAX_JOBS` as well as on the
// board's own end. On a board bigger than the constant, the constant was the
// real termination rule: SuccessFactors stopped a board at 40 pages while
// the board was still returning new postings, IBM stopped at 20 pages, and the
// cure on offer was a per-entry `max_pages` raise, which only moves the cliff.
// A count cannot know how big a board is; only the board can say so.
//
// The rule here: a walk ends when the board proves it is done:
//   - 'empty'       a page came back with no rows;
//   - 'no-new-ids'  a page held only ids already seen (the server ignored the
//                   offset, or looped);
//   - 'last-page'   the source says there is no next page (fetchPage returned
//                   `next: null`: no next cursor, or a short page on an
//                   offset API);
//   - 'end'         the provider proved a deliberate early end it documents
//                   (fetchPage returned `end: '<reason>'`, e.g. a --since
//                   date bound on a newest-first board).
//
// A board's reported total is NOT an end: backends clamp it (Workday's facet
// split, #3310) and overstate it, so it only sizes parallel prefetch
// (providers/ADDING_A_PROVIDER.md, "Paginate with providers/_paginate.mjs"). Only the walk's
// own natural end is proof.
//
// Anything else that stops a walk is a partial read and is reported as one
// (lib/board-truncation.mjs: the scan's "partly read" block and a `partial`
// row in data/portal-health.tsv), never returned as if whole:
//   - 'safety-ceiling'  SAFETY_CEILING_PAGES requests without proof of the
//                       end. Only an endless source gets here: a board that
//                       keeps returning NEW ids for 10,000 pages. It is a bug
//                       to investigate, never a constant to raise.
//   - 'entry-limit'     the user set `max_pages` / `max_jobs` on the portals.yml
//                       entry and the board had more. A deliberate sample, so
//                       it is honoured, but it is still reported as partial.
// A health probe (ctx.maxPages, verify-portals) is the one silent bound: it
// asks only whether the board answers, and its result is never a scan.

import { createHash } from 'node:crypto';
import { markTruncated } from '../lib/board-truncation.mjs';
import { sleep, withRetry, isRetryableError } from './_http.mjs';
import { currentDeadline, withLinkedAbort } from './_connection-scope.mjs';

/** Requests per walk after which a walk with no proof of its end is a failure. */
export const SAFETY_CEILING_PAGES = 10_000;

/**
 * @template T, C
 * @typedef {object} Page
 * @property {unknown[]} rows       REQUIRED: every row the source returned for this
 *                                  page, as returned, before any filtering. Progress
 *                                  and the 'empty' end are decided on these, never on
 *                                  the postings kept, so a page of dropped or id-less
 *                                  rows can neither end a walk nor look new forever.
 *                                  Not an array = the page could not be read (a
 *                                  missing envelope, markup drift): that is a failed
 *                                  page, never an empty board. Never write
 *                                  `rows: json.jobs ?? []`.
 * @property {T[]} items            postings to keep from this page.
 * @property {C | null} [next]      cursor of the next page; null or undefined
 *                                  means the source says this was the last page.
 * @property {number | null} [total] the board's reported total, when it gives one.
 * @property {boolean} [continues]  on a page with no rows: the source itself says the
 *                                  list goes on at `next` (a feed whose empty page still
 *                                  carries a new cursor). The walk follows it, and the
 *                                  request counts like any other. Without it an empty
 *                                  page is the end. Never set it on offset paging, where
 *                                  `next` is computed and proves nothing.
 * @property {string} [end]         a documented, deliberate early end (e.g. 'since-bound').
 */

/**
 * @typedef {{ reason: string, fetched: number, total?: number, detail?: string }} WalkTruncation
 */

/**
 * A row's id as a progress/dedup key: a non-empty string or a finite number,
 * else null. Never coerces an object (String() on a malformed row can throw,
 * or turn every row into "[object Object]"). Use it on raw source ids.
 * @param {unknown} v
 * @returns {string | null}
 */
export function scalarId(v) {
  if (typeof v === 'string') return v.trim() === '' ? null : v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

/**
 * A row's id read from the first of `fields` that holds one, named by its field
 * (`id:12`, `slug:12`), or null when none does. Use it when a source's rows can
 * be identified by more than one field: the bare values share one key space, so
 * one row's slug could pass for another row's id.
 * @param {any} row
 * @param {...string} fields
 * @returns {string | null}
 */
export function fieldId(row, ...fields) {
  for (const field of fields) {
    const id = scalarId(row?.[field]);
    if (id !== null) return `${field}:${id}`;
  }
  return null;
}

/**
 * Whether a whole page was served before, for a source whose progress is a
 * pager position rather than its postings (its pages may overlap, so a page of
 * seen postings is not its end). Every page read is remembered, not only the
 * last, so a source that alternates pages (A, B, A, B) is caught too.
 * @returns {(keys: unknown[]) => number} call once per page, with what the page
 *   listed: how many pages in a row, this one included, were copies of a page
 *   already served (0 for a new page). A pager may show one page twice while the
 *   list shifts, so a source with a pager is looping at 2, not at 1.
 */
export function pageRepeats() {
  const served = new Set();
  let run = 0;
  return (keys) => {
    const page = JSON.stringify(keys);
    run = served.has(page) ? run + 1 : 0;
    served.add(page);
    return run;
  };
}

/**
 * The page for a response with no content at all (`null`, `{}`, a blank body).
 * As a first page it is an empty board; on a later page it is a page that could
 * not be read, never the board's end: a source that has answered with rows says
 * it is done with an empty list, not with nothing.
 * @param {number} index - the page's index in the walk, 0 for the first.
 * @returns {Page<any, any>}
 */
export function contentlessPage(index) {
  return { rows: /** @type {any} */ (index === 0 ? [] : null), items: [], next: null };
}

/**
 * A stable, bounded fingerprint of a raw row, for a row with no usable id: the
 * same row served again gets the same key (so a re-served page reads as
 * 'no-new-ids', not as progress), a different row a different one. Keys are
 * sorted so field order does not matter; values that JSON cannot carry
 * (BigInt, cycles) are replaced rather than thrown on.
 * @param {unknown} row
 * @returns {string}
 */
export function rowFingerprint(row) {
  const seen = new WeakSet();
  let text;
  try {
    text = JSON.stringify(row, function (_k, v) {
      if (typeof v === 'bigint') return `${v}n`;
      if (v && typeof v === 'object') {
        if (seen.has(v)) return '[cycle]';
        seen.add(v);
        if (!Array.isArray(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]));
      }
      return v;
    });
  } catch {
    text = String(Object.prototype.toString.call(row));
  }
  return `\u0000row:${createHash('sha1').update(text ?? 'undefined').digest('hex')}`;
}

/** @param {unknown} v */
function posInt(v) {
  const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v;
  return Number.isInteger(n) && /** @type {number} */ (n) > 0 ? /** @type {number} */ (n) : null;
}

/** @param {any} err */
function isTransportFailure(err) {
  // A socket/DNS code (ECONNRESET, EAI_AGAIN, UND_ERR_SOCKET...), not any code:
  // a provider's own error code (ERR_INVALID_URL...) is not transient.
  const NET = /^(?:E[A-Z]+|UND_ERR_[A-Z_]+)$/;
  return typeof err?.status === 'number' || NET.test(String(err?.code ?? '')) || NET.test(String(err?.cause?.code ?? ''));
}

/**
 * An entry whose legacy sample setting (a provider-specific alias such as
 * `getro_max_pages`, or camelCase `maxPages`) still applies: the alias becomes
 * the entry's max_pages / max_jobs, an explicit sample paginate reports as
 * 'entry-limit', never a silent cap. The canonical key wins when both are set.
 * Call it on the same line as the alias it reads (the caps guard looks for it).
 * @template E
 * @param {E} entry
 * @param {{ pages?: unknown, jobs?: unknown }} aliases
 * @returns {E}
 */
export function aliasLimits(entry, { pages, jobs } = {}) {
  const e = /** @type {any} */ (entry ?? {});
  const out = { ...e };
  if (posInt(e.max_pages) === null && posInt(pages) !== null) out.max_pages = posInt(pages);
  if (posInt(e.max_jobs) === null && posInt(jobs) !== null) out.max_jobs = posInt(jobs);
  return /** @type {E} */ (out);
}

/**
 * The entry for the next walk of a provider that reads one board in several
 * walks (one per locale), so `max_jobs` samples the board and not each walk.
 * Returns the entry with the postings already kept taken off its max_jobs, or
 * null when nothing is left: read no further walk, and report 'entry-limit'.
 * @template E
 * @param {E} entry
 * @param {number} taken - postings kept by the walks so far.
 * @returns {E | null}
 */
export function entryForNextWalk(entry, taken) {
  const limit = posInt(/** @type {any} */ (entry)?.max_jobs);
  if (limit === null) return entry;
  return limit > taken ? /** @type {E} */ ({ ...entry, max_jobs: limit - taken }) : null;
}

/**
 * Name an error for what it is: the request worked, but the page it returned
 * could not be read (changed markup or envelope, an error page answered with
 * 200). On a later page the walk keeps what it read and reports 'malformed-page'
 * with this message; a first page still fails the board. An error that already
 * carries a `walkReason` keeps it.
 * @param {unknown} err - an Error, or the message for a new one.
 * @returns {Error}
 */
export function malformedPage(err) {
  const e = /** @type {any} */ (err instanceof Error ? err : new Error(String(err)));
  if (typeof e.walkReason !== 'string') Object.assign(e, { walkReason: 'malformed-page', walkDetail: e.message });
  return e;
}

/**
 * Run a provider's page parser; what it throws is a page that could not be
 * read (malformedPage), never a failed request. Keep the request outside it.
 * @template R
 * @param {() => R} parse
 * @returns {R}
 */
export function parsePage(parse) {
  try {
    return parse();
  } catch (err) {
    throw malformedPage(err);
  }
}

/** A page whose rows could not be read: a failed page, not an empty board. */
class MalformedPageError extends Error {
  constructor(index) {
    super(`page ${index + 1} could not be read: the response carried no row list (a changed envelope or markup), so it is a failed page, not the board's end`);
    this.name = 'MalformedPageError';
    this.walkReason = 'malformed-page';
  }
}

/**
 * Walk a paginated board to its proven end.
 *
 * Every walk gets, from this one place: progress and 'empty' judged on the raw
 * source rows; a malformed page treated as a failure; a pause before each page
 * after the first (`delayMs`, else the transport's `ctx.pageDelayMs`); a
 * bounded retry of a transient page failure (once: a page the provider already
 * retried with fetchJsonWithRetry is not retried again); a later-page failure
 * returned as a partial read that keeps what was read; a stop before the
 * board's watchdog deadline, also partial. A first-page failure, and any
 * failure in a health probe, is rethrown unchanged.
 *
 * @template T, C
 * @param {{ maxPages?: unknown, pageDelayMs?: unknown, sleep?: (ms: number) => Promise<void> } | undefined | null} ctx - provider ctx.
 * @param {{ max_pages?: unknown, max_jobs?: unknown } | undefined | null} entry - the portals.yml entry; max_pages / max_jobs are an explicit, reported limit.
 * @param {object} opts
 * @param {C} opts.start - cursor of the first page (offset 0, page 1, a token, ...).
 * @param {(cursor: C, index: number) => Promise<Page<T, C>>} opts.fetchPage
 * @param {(item: T) => unknown} opts.idOf - a kept posting's id, for dedup of the output.
 * @param {(row: any) => unknown} opts.rowId - a raw source row's id, for progress. A row
 *   whose id is missing or not a scalar is keyed by rowFingerprint(row), so it stays
 *   stable across a re-served page.
 * @param {number} [opts.delayMs] - this source's own pause between pages; defaults to ctx.pageDelayMs.
 * @param {{ width: number, step: (cursor: C) => C }} [opts.parallel] - once the board
 *   has reported a total, fetch up to `width` pages at a time; `step` gives the
 *   cursor of the page after `cursor` (offset + page size, page + 1). Pages are
 *   still consumed in order under the same end rules; the total only sizes the
 *   prefetch (no more than it says are left), and the walk goes on one page at
 *   a time past it if the board keeps returning postings.
 * @param {number} [opts.ceiling] - test seam for SAFETY_CEILING_PAGES; never set by a provider.
 * @returns {Promise<{ items: T[], end: string, truncated: WalkTruncation | null, total: number | null, pages: number, error?: unknown }>}
 */
export async function paginate(ctx, entry, opts) {
  const { start, fetchPage, idOf, rowId, delayMs, parallel, ceiling = SAFETY_CEILING_PAGES } = opts;
  if (typeof rowId !== 'function') throw new TypeError('paginate: opts.rowId is required: progress is judged on the raw source rows');
  if ('onError' in opts || 'ids' in opts) throw new TypeError('paginate: onError/ids were removed: pass page.rows and opts.rowId');
  const probe = posInt(ctx?.maxPages);
  const limitPages = posInt(entry?.max_pages);
  const limitJobs = posInt(entry?.max_jobs);
  const pause = Number.isFinite(delayMs) ? /** @type {number} */ (delayMs) : (Number.isFinite(ctx?.pageDelayMs) ? Number(ctx?.pageDelayMs) : 0);
  /** @type {T[]} */
  const items = [];
  const kept = new Set();
  const seen = new Set();
  /** @type {number | null} */
  let total = null;
  let cursor = start;
  let pages = 0;
  let slowest = 0;
  /** @type {Promise<Page<T, C>>[]} prefetched pages, in order, starting at `cursor` */
  const queue = [];
  /** @param {unknown} row */
  const progressKey = (row) => {
    let raw;
    try { raw = rowId(row); } catch { raw = undefined; }
    return scalarId(raw) ?? rowFingerprint(row);
  };
  /** @param {T[]} rows */
  const keep = (rows) => {
    for (const row of rows) {
      let raw;
      try { raw = idOf(row); } catch { raw = undefined; }
      const id = scalarId(raw);
      if (id !== null) {
        if (kept.has(id)) continue;
        kept.add(id);
      }
      items.push(row);
    }
  };
  /** One page request, paced and retried once, at this one place. */
  const request = (c, i) => {
    // A health probe asks whether the board answers, as it answers now: one
    // request per page, no retry of its own.
    if (probe !== null) return Promise.resolve().then(() => fetchPage(c, i)).then((page) => {
      if (!Array.isArray(page?.rows)) throw new MalformedPageError(i);
      return page;
    });
    const deadlineAt = currentDeadline();
    /** errors the provider's own fetch*WithRetry already retried, with its attempt count */
    const inner = new WeakMap();
    return withRetry(async () => {
      try {
        const page = await fetchPage(c, i);
        if (!Array.isArray(page?.rows)) throw new MalformedPageError(i);
        return page;
      } catch (err) {
        // The provider's own fetch*WithRetry already spent the retries on it.
        if (err && typeof err === 'object' && 'attempts' in err) inner.set(err, err.attempts);
        throw err;
      }
    }, ctx ?? {}, {
      // Only a transport failure (an HTTP status, or a socket error code) is
      // retried here: a provider's own parse error or a malformed page is not
      // transient, and the same response would fail the same way.
      isRetryable: (err) => !(err && typeof err === 'object' && inner.has(err)) && isTransportFailure(err) && isRetryableError(err),
      ...(deadlineAt === null ? {} : { deadlineAt }),
    }).catch((err) => {
      // The provider's own count is the true one: this wrapper made one call.
      if (err && typeof err === 'object' && inner.has(err)) err.attempts = inner.get(err);
      throw err;
    });
  };
  /**
   * Wait for `work`, but leave before the board's watchdog fires: at most half
   * of the time left, so there is always time to return what was read.
   * @template R
   * @param {Promise<R>} work
   * @returns {Promise<R | undefined>} undefined when the time ran out first.
   */
  const inTime = async (work) => {
    const deadlineAt = currentDeadline();
    if (deadlineAt === null) return work;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const out = new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), Math.max(0, (deadlineAt - Date.now()) / 2)); });
    try { return await Promise.race([work, out]); } finally { clearTimeout(timer); }
  };
  /** Cancels the pages this walk prefetched, and nothing else on the board. */
  const prefetch = new AbortController();
  /** End the walk's prefetched pages: none is waited for, or left running into the next walk. */
  const drain = async () => {
    if (queue.length === 0) return;
    prefetch.abort();
    await inTime(Promise.allSettled(queue.splice(0)));
  };
  /**
   * The one way a walk returns. An entry max_jobs sample is applied here, so it
   * holds however the walk ended: postings past it are dropped, and a walk that
   * was otherwise whole is reported 'entry-limit'.
   * @param {string} end @param {{ detail?: string } | null} cut - set when `end` is a partial read's reason.
   */
  const finish = async (end, cut) => {
    await drain();
    const over = limitJobs !== null && probe === null && items.length > limitJobs;
    const read = over ? items.slice(0, limitJobs) : items;
    const reason = cut ? end : over ? 'entry-limit' : null;
    return {
      items: read, end: reason ?? end, total, pages,
      truncated: reason === null ? null : /** @type {WalkTruncation} */ ({ reason, fetched: read.length, ...(total === null ? {} : { total }), ...(cut?.detail ? { detail: cut.detail } : {}) }),
    };
  };
  /** @param {string} reason @param {string} [detail] */
  const partial = (reason, detail) => finish(reason, { detail });
  /** @param {string} end */
  const done = (end) => finish(end, null);
  for (;;) {
    if (probe !== null && pages >= probe) return done('probe');
    // A probe only asks whether the board answers: no bound it meets is a partial read (#7180).
    if (limitPages !== null && pages >= limitPages) return probe !== null ? done('probe') : partial('entry-limit');
    if (pages >= ceiling) return partial('safety-ceiling');
    // Stop before the board's watchdog fires, with time for one more page as
    // slow as the slowest so far, so what was read is returned, not discarded.
    const deadlineAt = currentDeadline();
    if (probe === null && pages > 0 && deadlineAt !== null && Date.now() + 2 * slowest + pause >= deadlineAt) {
      return partial('deadline');
    }
    let page;
    const began = Date.now();
    try {
      if (pages > 0 && queue.length === 0 && pause > 0) await sleep(pause, ctx ?? undefined);
      page = await (queue.shift() ?? request(cursor, pages));
    } catch (error) {
      // A probe's answer, and a first page, are the provider's to report as they are.
      if (probe !== null || pages === 0) { await drain(); throw error; }
      // Pages already in flight were requested before the failure; one that
      // came back is a real part of the board, so keep it (the walk is still
      // reported partial: the failed page's postings were not read).
      while (queue.length > 0 && !(limitJobs !== null && items.length >= limitJobs)) {
        try {
          const sibling = await inTime(queue[0]);
          if (sibling === undefined) break; // out of time: drain() cancels the rest
          keep(Array.isArray(sibling?.items) ? sibling.items : []);
          pages++;
        } catch {
          // a failed sibling adds nothing
        }
        queue.shift();
      }
      // Nothing read to keep: the failure is the whole answer.
      if (items.length === 0) { await drain(); throw error; }
      // A provider names a known refusal (e.g. 'source-window': the API will not
      // serve past offset N) with `error.walkReason`, so it is reported as what it is.
      const reason = typeof (/** @type {any} */ (error))?.walkReason === 'string' ? /** @type {any} */ (error).walkReason : 'fetch-error';
      // A provider-named reason may say what happened in its own words
      // (`error.walkDetail`); reportWalks prints it instead of a generic line.
      const detail = typeof (/** @type {any} */ (error))?.walkDetail === 'string' ? /** @type {any} */ (error).walkDetail : undefined;
      return { ...(await partial(reason, detail)), error };
    }
    slowest = Math.max(slowest, Date.now() - began);
    pages++;
    const rows = /** @type {unknown[]} */ (page.rows);
    if (Number.isFinite(page?.total) && /** @type {number} */ (page.total) >= 0) total = /** @type {number} */ (page.total);
    if (rows.length === 0) {
      keep(Array.isArray(page?.items) ? page.items : []);
      if (page.continues === true && page.next !== null && page.next !== undefined) {
        cursor = page.next;
        continue;
      }
      return done('empty');
    }
    let fresh = 0;
    for (const row of rows) {
      const key = progressKey(row);
      if (!seen.has(key)) { seen.add(key); fresh++; }
    }
    keep(Array.isArray(page?.items) ? page.items : []);
    // Over the entry's sample already: stop here (finish() trims to it).
    if (limitJobs !== null && probe === null && items.length > limitJobs) return partial('entry-limit');
    // A page of only already-seen rows ends the walk either way (more requests
    // would re-serve the same rows), but while the source still reports more
    // rows than were seen, that end is the source's failure to page, not the
    // board's end: it is reported partial. An overstated total can only make a
    // whole read look partial, never a partial one look whole.
    // Only a page the source says leads on (`next`) is a repeat; a short last
    // page of seen rows is the board's own tail.
    if (fresh === 0) {
      const more = page.next !== null && page.next !== undefined;
      return more && total !== null && seen.size < total ? partial('repeated-page') : done(more ? 'no-new-ids' : 'last-page');
    }
    if (page.end) return done(String(page.end));
    if (page.next === null || page.next === undefined) return done('last-page');
    if (limitJobs !== null && items.length >= limitJobs && probe === null) return partial('entry-limit');
    cursor = page.next;
    if (parallel && parallel.width > 1 && total !== null && queue.length === 0) {
      // Prefetch only the pages the reported total still needs, and never past
      // a bound the loop would stop at anyway.
      const left = Math.max(1, Math.ceil((total - seen.size) / rows.length));
      const bound = Math.min(
        left, parallel.width,
        probe === null ? Infinity : probe - pages,
        limitPages === null ? Infinity : limitPages - pages,
        ceiling - pages,
      );
      if (bound > 0 && pause > 0) await sleep(pause, ctx ?? undefined);
      let c = cursor;
      for (let k = 0; k < bound; k++) {
        const at = c;
        const pending = withLinkedAbort(prefetch.signal, () => request(at, pages + k));
        pending.catch(() => {}); // consumed (and rethrown) in order above
        queue.push(pending);
        c = parallel.step(c);
      }
    }
  }
}

/**
 * Mark a provider's final jobs array with its walks' partial read, if any, and
 * say so on stderr. Returns the array.
 *
 * `walks` holds one entry per walk the provider ran, `null` for a walk read to
 * its end. Two rules follow from that:
 *  - the reported reason is the most serious one: a stop the user did not ask
 *    for (a failed page, a source window, ...) outranks an `entry-limit`
 *    sample, so a sample on one keyword never hides a failure on another;
 *  - a reported total belongs to one walk's query, so it is kept only when the
 *    provider ran a single walk. With several, the jobs array is a merge and no
 *    one walk's total describes it.
 *
 * @template T
 * @param {T[]} jobs
 * @param {string} provider
 * @param {string | undefined} name - the portals.yml entry name.
 * @param {Array<WalkTruncation | null | undefined>} walks - one per walk run.
 * @returns {T[]}
 */
export function reportWalks(jobs, provider, name, walks) {
  const hit = /** @type {WalkTruncation[]} */ (walks.filter(Boolean));
  if (hit.length === 0) return jobs;
  const t = hit.find((w) => w.reason !== 'entry-limit') ?? hit[0];
  const total = walks.length === 1 ? t.total : undefined;
  const counts = total === undefined ? `${jobs.length} read` : `${jobs.length} of ${total}`;
  // A provider's own detail says what happened on that source (e.g. a feed with
  // no filter to narrow by), so it wins over the generic advice for the reason.
  const why = t.detail ? t.detail : t.reason === 'entry-limit'
    ? 'stopped at the max_pages/max_jobs set on this entry; remove them to read the whole board'
    : t.reason === 'fetch-error'
      ? 'a page request failed mid-walk'
      : t.reason === 'malformed-page'
        ? 'a page came back without its row list (changed envelope or markup), so the rest of the board was not read'
      : t.reason === 'repeated-page'
        ? 'the source re-served earlier postings while reporting more, so the rest could not be paged to'
      : t.reason === 'deadline'
        ? 'the board ran out of its time budget; what was read is kept'
      : t.reason === 'source-window'
        ? 'the source refuses to page past its result window; split the entry into narrower queries (facets) to read the rest'
      : t.reason === 'safety-ceiling'
        ? `no proof of the board's end after ${SAFETY_CEILING_PAGES} requests; this is a provider bug, not a cap to raise`
        : 'the provider stopped this walk before the board\'s end';
  console.error(`⚠️  ${provider}: ${name ?? '(unnamed)'} partly read (${t.reason}, ${counts}): ${why}`);
  return markTruncated(jobs, t.reason, { fetched: jobs.length, ...(total === undefined ? {} : { total }) });
}
