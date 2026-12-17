// @ts-check
// One pagination loop for every paginating provider: it ends a board walk only
// on proof the board is done, never on a fixed count.
//
// Why this exists. Providers each ran their own loop, and each loop ended on
// `page === MAX_PAGES - 1` or `jobs.length >= MAX_JOBS` as well as on the
// board's own end. On a board bigger than the constant, the constant was the
// real termination rule: SuccessFactors stopped Celestica at 40 pages while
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

import { markTruncated } from '../lib/board-truncation.mjs';

/** Requests per walk after which a walk with no proof of its end is a failure. */
export const SAFETY_CEILING_PAGES = 10_000;

/**
 * @template T, C
 * @typedef {object} Page
 * @property {T[]} items            postings to keep from this page.
 * @property {string[]} [ids]       ids of every row the source returned, used for
 *                                  progress; defaults to items.map(idOf). Pass it
 *                                  when the provider drops rows it does not keep
 *                                  (title-less tiles), so a dropped row is not
 *                                  read as "no new ids".
 * @property {C | null} [next]      cursor of the next page; null or undefined
 *                                  means the source says this was the last page.
 * @property {number | null} [total] the board's reported total, when it gives one.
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

/** @param {unknown} v */
function posInt(v) {
  const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v;
  return Number.isInteger(n) && /** @type {number} */ (n) > 0 ? /** @type {number} */ (n) : null;
}

/**
 * Walk a paginated board to its proven end.
 *
 * @template T, C
 * @param {{ maxPages?: unknown } | undefined | null} ctx - provider ctx; only ctx.maxPages (a health probe) is read.
 * @param {{ max_pages?: unknown, max_jobs?: unknown } | undefined | null} entry - the portals.yml entry; max_pages / max_jobs are an explicit, reported limit.
 * @param {object} opts
 * @param {C} opts.start - cursor of the first page (offset 0, page 1, a token, ...).
 * @param {(cursor: C, index: number) => Promise<Page<T, C>>} opts.fetchPage
 * @param {(item: T) => string} opts.idOf - stable posting id, for dedup and progress.
 * @param {'throw' | 'partial'} [opts.onError] - a page that throws after the first
 *   page: 'throw' (default) rethrows; 'partial' keeps what was read and reports the
 *   walk as partial ('fetch-error'). A first-page error always throws.
 * @param {{ width: number, step: (cursor: C) => C }} [opts.parallel] - once the board
 *   has reported a total, fetch up to `width` pages at a time; `step` gives the
 *   cursor of the page after `cursor` (offset + page size, page + 1). Pages are
 *   still consumed in order under the same end rules; the total only sizes the
 *   prefetch (no more than it says are left), and the walk goes on one page at
 *   a time past it if the board keeps returning postings.
 * @param {number} [opts.ceiling] - test seam for SAFETY_CEILING_PAGES; never set by a provider.
 * @returns {Promise<{ items: T[], end: string, truncated: WalkTruncation | null, total: number | null, pages: number, error?: unknown }>}
 */
export async function paginate(ctx, entry, { start, fetchPage, idOf, onError = 'throw', parallel, ceiling = SAFETY_CEILING_PAGES }) {
  const probe = posInt(ctx?.maxPages);
  const limitPages = posInt(entry?.max_pages);
  const limitJobs = posInt(entry?.max_jobs);
  /** @type {T[]} */
  const items = [];
  const kept = new Set();
  const seen = new Set();
  /** @type {number | null} */
  let total = null;
  let cursor = start;
  let pages = 0;
  /** @type {Promise<Page<T, C>>[]} prefetched pages, in order, starting at `cursor` */
  const queue = [];
  /** @param {string} reason */
  const partial = (reason, detail) => ({
    items, end: reason, total, pages,
    truncated: /** @type {WalkTruncation} */ ({ reason, fetched: items.length, ...(total === null ? {} : { total }), ...(detail ? { detail } : {}) }),
  });
  for (;;) {
    if (probe !== null && pages >= probe) return { items, end: 'probe', truncated: null, total, pages };
    // A probe only asks whether the board answers: no bound it meets is a partial read (#7180).
    if (limitPages !== null && pages >= limitPages) return probe !== null ? { items, end: 'probe', truncated: null, total, pages } : partial('entry-limit');
    if (pages >= ceiling) return partial('safety-ceiling');
    let page;
    try {
      page = await (queue.shift() ?? fetchPage(cursor, pages));
    } catch (error) {
      if (onError !== 'partial' || pages === 0) throw error;
      // Pages already in flight were requested before the failure; one that
      // came back is a real part of the board, so keep it (the walk is still
      // reported partial: the failed page's postings were not read).
      for (const pending of queue.splice(0)) {
        try {
          const sibling = await pending;
          const rows = Array.isArray(sibling?.items) ? sibling.items : [];
          for (const row of rows) {
            const id = scalarId(idOf(row));
            if (id !== null) {
              if (kept.has(id)) continue;
              kept.add(id);
            }
            items.push(row);
          }
          pages++;
        } catch {
          // a failed sibling adds nothing
        }
      }
      // A provider names a known refusal (e.g. 'source-window': the API will not
      // serve past offset N) with `error.walkReason`, so it is reported as what it is.
      const reason = typeof (/** @type {any} */ (error))?.walkReason === 'string' ? /** @type {any} */ (error).walkReason : 'fetch-error';
      // A provider-named reason may say what happened in its own words
      // (`error.walkDetail`); reportWalks prints it instead of a generic line.
      const detail = typeof (/** @type {any} */ (error))?.walkDetail === 'string' ? /** @type {any} */ (error).walkDetail : undefined;
      return { ...partial(reason, detail), error };
    }
    pages++;
    const rows = Array.isArray(page?.items) ? page.items : [];
    // A malformed id is never coerced: it counts as a fresh row (so it cannot
    // fake a repeated page), and its row is kept without dedup.
    const ids = (Array.isArray(page?.ids) ? page.ids : rows.map((r) => idOf(r))).map((v, i) => scalarId(v) ?? `\u0000unkeyed:${pages}:${i}`);
    if (Number.isFinite(page?.total) && /** @type {number} */ (page.total) >= 0) total = /** @type {number} */ (page.total);
    if (ids.length === 0) return { items, end: 'empty', truncated: null, total, pages };
    let fresh = 0;
    for (const id of ids) if (!seen.has(id)) { seen.add(id); fresh++; }
    for (const row of rows) {
      const id = scalarId(idOf(row));
      if (id !== null) {
        if (kept.has(id)) continue;
        kept.add(id);
      }
      items.push(row);
    }
    // An entry max_jobs sample holds on every page, the last one included: a
    // final page that crosses it is trimmed and reported like any other.
    if (limitJobs !== null && probe === null && items.length > limitJobs) {
      const r = partial('entry-limit');
      r.items = items.slice(0, limitJobs);
      r.truncated.fetched = r.items.length;
      return r;
    }
    if (fresh === 0) return { items, end: 'no-new-ids', truncated: null, total, pages };
    if (page.end) return { items, end: String(page.end), truncated: null, total, pages };
    if (page.next === null || page.next === undefined) return { items, end: 'last-page', truncated: null, total, pages };
    if (limitJobs !== null && items.length >= limitJobs && probe === null) {
      const r = partial('entry-limit');
      r.items = items.slice(0, limitJobs);
      r.truncated.fetched = r.items.length;
      return r;
    }
    cursor = page.next;
    if (parallel && parallel.width > 1 && total !== null && queue.length === 0) {
      // Prefetch only the pages the reported total still needs, and never past
      // a bound the loop would stop at anyway.
      const left = Math.max(1, Math.ceil((total - seen.size) / ids.length));
      const bound = Math.min(
        left, parallel.width,
        probe === null ? Infinity : probe - pages,
        limitPages === null ? Infinity : limitPages - pages,
        ceiling - pages,
      );
      let c = cursor;
      for (let k = 0; k < bound; k++) {
        const pending = fetchPage(c, pages + k);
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
  const why = t.reason === 'entry-limit'
    ? 'stopped at the max_pages/max_jobs set on this entry; remove them to read the whole board'
    : t.reason === 'fetch-error'
      ? 'a page request failed mid-walk'
      : t.reason === 'source-window'
        ? 'the source refuses to page past its result window; split the entry into narrower queries (facets) to read the rest'
      : t.reason === 'safety-ceiling'
        ? `no proof of the board's end after ${SAFETY_CEILING_PAGES} requests; this is a provider bug, not a cap to raise`
        // Any other reason is one a provider named itself (error.walkReason):
        // print its own detail, never the ceiling text.
        : (t.detail ?? 'the provider stopped this walk before the board\'s end');
  console.error(`⚠️  ${provider}: ${name ?? '(unnamed)'} partly read (${t.reason}, ${counts}): ${why}`);
  return markTruncated(jobs, t.reason, { fetched: jobs.length, ...(total === undefined ? {} : { total }) });
}
