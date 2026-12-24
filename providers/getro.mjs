// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Getro provider — multi-employer board adapter for `job_boards:`.
// VC "talent network" portfolio job boards (jobs at a fund's portfolio
// companies). Powers b2venture, Earlybird, Point Nine, Speedinvest,
// Cherry, HV Capital, Atomico, and many other VC boards, all on independently
// hosted vanity domains — no common host suffix to auto-detect against, so
// this is opt-in only via `provider: getro`.
//
// The public search API is:
//   POST https://api.getro.com/api/v2/collections/{collection_id}/search/jobs
//   body: {"hitsPerPage":N,"page":P,"filters":{"page":P},"query":""}
//   -> { results: { jobs: [ {title,url,organization:{name},locations[],created_at,...} ], count } }
//
// A board's numeric collection_id is the `network.id` embedded in the board
// page's __NEXT_DATA__. It resolves from `careers_url` (a GET of the board's
// own jobs page, parsed for __NEXT_DATA__) and is kept in `ctx.idCache`
// (provider-id-cache.mjs), so the page is read again only once the id is older
// than DEFAULT_RECHECK_MS (_cached-lookup.mjs).
// `getro_collection: N` in portals.yml sets it by hand; it is needed only when
// the page stops carrying the id, and a set id is never checked again.
// `careers_url` is required either way: it also supplies the `referer` header
// the search API needs (a bare request without one has been observed
// returning 406).
//
//   - name: b2venture (portfolio)
//     provider: getro
//     careers_url: https://jobs.b2venture.vc/jobs
//     enabled: true
//
// These boards are large (1000-2000+ jobs) but the API returns them
// created_at-DESCENDING (newest first), so we paginate newest-first and STOP
// once postings fall older than `getro_max_age_days` (a pinned `featured`
// posting sits above that order and does not count). This is a PAGINATION
// BOUND for efficiency (don't page through thousands of stale jobs); each job
// still carries `postedAt` (epoch ms) for any downstream freshness handling.
// The bound default (90d) is deliberately wide. Apart from that documented
// bound, the walk ends only on proof the board is done (providers/_paginate.mjs):
// an empty page, a short page (the API serves at most 20 rows a page), or a page
// of only already-seen postings. No page count ends it; `max_pages` on the
// entry is an explicit sample, reported as a partial read.
// Jobs with no created_at are kept ("missing data = pass", same rule as the
// location filter).
//
// The same logical role can appear as several listings in the raw feed (once
// per location) — that's downstream dedup's job (by url), not this
// provider's; do not fold results.count into a "unique roles" assumption.
//
// Each page fetch is retried on a transient failure (429/5xx/timeout-abort)
// via the shared fetchJsonWithRetry — a large board runs into the hundreds of
// pages, so one blip mid-sweep shouldn't truncate the whole run (#2506).

import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry, fetchTextWithRetry } from './_http.mjs';
import { cachedLookup } from './_cached-lookup.mjs';
import { aliasLimits, paginate, reportWalks } from './_paginate.mjs';
import { workplaceField } from './_workplace-type.mjs';

// Getro returns `created_at` as Unix seconds, but older boards have been seen
// emitting ISO strings, so both shapes are handled. Non-positive values return
// null: the pagination cutoff below treats null as "undated, keep", whereas a
// 0 would read as 1970 and stop the walk on the first malformed row.
function toEpochMs(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    // Values below 1e12 are Unix seconds; at or above, already ms.
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) || ms <= 0 ? null : ms;
}

const API_BASE = 'https://api.getro.com/api/v2/collections';
const HITS_PER_PAGE = 20;          // API hard-caps page size at 20
const DEFAULT_MAX_AGE_DAYS = 90;   // pagination bound only; global filter does the real cut

// Delay between successive pages of one tenant's own pagination loop (not
// between tenants). Getro showed no rate-limit evidence in manual testing,
// but a large board is still a long burst of same-host requests without some
// pacing.
const INTER_PAGE_DELAY_MS = 250;

/**
 * A listing's identity for walk progress and in-walk dedup: the API's id when
 * it gives one, else the whole row (the same url can carry several listings).
 * @param {any} j
 * @returns {string}
 */
function listingKey(j) {
  const id = j && typeof j === 'object' ? j.id : undefined;
  return typeof id === 'string' || typeof id === 'number' ? `id:${id}` : `row:${JSON.stringify(j)}`;
}

/** Manual override: `entry.getro_collection`, a positive integer or all-digit string. */
function resolveCollectionOverride(entry) {
  const id = entry.getro_collection;
  if (id == null) return null;
  const s = String(id).trim();
  if (!/^\d+$/.test(s) || !/[1-9]/.test(s)) return null;
  return s;
}

// `careers_url` is locally-authored portals.yml config, not external/untrusted
// input (see AGENTS.md's Untrusted External Content boundary — job postings,
// forms, emails; not the user's own config) — the user names the host on
// purpose. Only HTTPS is enforced (needed to build a correct referer origin);
// no host allowlist.
function resolveCareersUrl(entry) {
  let parsed;
  try {
    parsed = new URL(entry.careers_url || '');
  } catch {
    return null;
  }
  return parsed.protocol === 'https:' ? parsed : null;
}

/**
 * Extract `network.id` from a Getro frontend page's `__NEXT_DATA__` blob.
 * Exported for unit tests. Returns an all-digit string, or null when the
 * page doesn't have the expected shape (no fixup attempted here — the caller
 * decides whether that's fatal).
 *
 * @param {string} html
 * @returns {string | null}
 */
export function extractCollectionId(html) {
  if (typeof html !== 'string') return null;
  // Match on the id attribute alone — tolerates attribute reordering, extra
  // attributes (e.g. a CSP nonce), whitespace around `=`, and either quote
  // style, instead of requiring an exact `id="..." type="..."` sequence.
  // Requires a literal space (not just a \b word boundary) immediately before
  // `id` so a `data-id="__NEXT_DATA__"` attribute can't false-match — `\b`
  // alone also fires on the `-`→`i` transition inside "data-id".
  const m = html.match(/<script\b[^>]*\sid\s*=\s*["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return null;
  }
  const id = data?.props?.pageProps?.network?.id;
  if (typeof id === 'string' && /^\d+$/.test(id)) return id;
  if (typeof id === 'number' && Number.isInteger(id) && id > 0) return String(id);
  return null;
}

/** ctx.idCache key for a board: its host, which is one Getro network. */
function cacheKey(careersUrl) {
  return careersUrl.host.toLowerCase();
}

/**
 * Override wins; otherwise the id kept in ctx.idCache from an earlier scan
 * (checked against the board page again once it is older than
 * DEFAULT_RECHECK_MS, see _cached-lookup.mjs); otherwise fetch careers_url and
 * parse __NEXT_DATA__.
 * A failed board page never drops a cached id: the search API answers an
 * unknown collection with its own 404, which fetch() handles below.
 */
async function resolveCollectionId(entry, ctx, careersUrl) {
  const override = resolveCollectionOverride(entry);
  if (override) return override;

  const label = entry?.name || careersUrl.href;
  return cachedLookup(ctx?.idCache, cacheKey(careersUrl), async () => {
    // Retried like every page fetch below — this single request runs BEFORE
    // pagination even starts, so without a retry a transient blip here (DNS/TLS/
    // connection reset) fails the whole board before a single page is fetched.
    const html = await fetchTextWithRetry(ctx, careersUrl.href, {
      redirect: 'error',
      headers: { accept: 'text/html', 'user-agent': BROWSER_LIKE_USER_AGENT },
    });
    const id = extractCollectionId(html);
    if (!id) {
      throw new Error(
        `getro: ${label} — could not resolve collection_id from ${careersUrl.href} (no network.id found in ` +
        `__NEXT_DATA__; page structure may have changed — set getro_collection: N on this entry as a fallback)`,
      );
    }
    return id;
  }, { isValid: (v) => typeof v === 'string' && /^\d+$/.test(v) && /[1-9]/.test(v) });
}

/**
 * `{min, max, currency}` shape scan.mjs's salary_filter consumes, or null
 * when there's no usable figure. A non-year compensation_period
 * (hourly/monthly/etc.) is treated as "no usable annual figure".
 */
function getroSalary(job) {
  const period = typeof job?.compensation_period === 'string' ? job.compensation_period.trim().toLowerCase() : '';
  if (period && period !== 'year') return null;
  const minCents = Number(job?.compensation_amount_min_cents);
  const maxCents = Number(job?.compensation_amount_max_cents);
  const min = Number.isFinite(minCents) && minCents > 0 ? minCents / 100 : null;
  const max = Number.isFinite(maxCents) && maxCents > 0 ? maxCents / 100 : null;
  if (min === null && max === null) return null;
  const currency = typeof job?.compensation_currency === 'string' ? job.compensation_currency.trim() : '';
  return { min: min ?? max, max: max ?? min, currency };
}

/** All known locations joined (not just the first), plus a "Remote" tag when work_mode says so. */
function locationString(job) {
  const fromArray = (arr) => (Array.isArray(arr) ? arr.filter((l) => typeof l === 'string' && l.trim()).map((l) => l.trim()) : []);
  const primary = fromArray(job.locations);
  let parts = primary.length > 0 ? primary : fromArray(job.searchable_locations);
  if (job.work_mode === 'remote' && !parts.some((l) => /remote/i.test(l))) {
    parts = [...parts, 'Remote'];
  }
  return parts.join(', ');
}

/** @type {Provider} */
export default {
  id: 'getro',

  fetchHost() {
    return new URL(API_BASE).hostname;
  },

  // Getro tenants live on arbitrary vanity domains (careers.atomico.com,
  // talent.cherry.vc, ...) with no common suffix to auto-detect against.
  // Still reports a hit when `getro_collection` is set explicitly, so
  // verify-portals has a probe URL for those entries without a live fetch.
  detect(entry) {
    const id = resolveCollectionOverride(entry);
    return id ? { url: `${API_BASE}/${id}/search/jobs` } : null;
  },

  async fetch(entry, ctx) {
    const careersUrl = resolveCareersUrl(entry);
    if (!careersUrl) throw new Error(`getro: ${entry.name} needs an https careers_url`);

    const collectionId = await resolveCollectionId(entry, ctx, careersUrl);
    const apiUrl = `${API_BASE}/${collectionId}/search/jobs`;

    const maxAgeDays = Number.isFinite(entry.getro_max_age_days) && entry.getro_max_age_days >= 0
      ? entry.getro_max_age_days : DEFAULT_MAX_AGE_DAYS;
    const cutoffMs = maxAgeDays > 0 ? Date.now() - maxAgeDays * 86_400_000 : 0;

    /** @type {number | null} */
    let total = null;
    /** @param {number} page @param {number} index */
    const fetchPage = async (page, index) => {
      let json;
      try {
        // Retried on transient upstream failures (429/5xx/timeout-abort): this
        // board can run into the hundreds of pages, so a single blip mid-sweep
        // used to abort the whole provider and keep only what was fetched so
        // far — now it retries first and only truncates once retries are
        // exhausted (mirrors a16z-speedrun-talent.mjs / workday.mjs, #2506).
        json = await fetchJsonWithRetry(ctx, apiUrl, {
          method: 'POST',
          // redirect:'error' — apiUrl is pinned to api.getro.com (https), so a 3xx
          // to a private/metadata IP must not be followed (matches every provider).
          redirect: 'error',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            referer: `${careersUrl.origin}/`,
          },
          body: JSON.stringify({ hitsPerPage: HITS_PER_PAGE, page, filters: { page }, query: '' }),
        });
      } catch (err) {
        if (index === 0) {
          // An unknown collection answers 404. Drop a cached id for this board
          // so the next scan reads the board page again, in case the network
          // moved to a new collection.
          if (/** @type {any} */ (err)?.status === 404 && !resolveCollectionOverride(entry)) ctx?.idCache?.delete(cacheKey(careersUrl));
          // The FIRST page failing after retries means the board itself is
          // unreachable, not that it has zero listings — returning [] here
          // would misreport "dead board" as "0 open roles". `err` is not
          // guaranteed to be an Error (a promise may reject with anything).
          throw err instanceof Error ? err : new Error(String(err));
        }
        throw err;
      }

      // A response without a results.jobs list is a failed page, never the
      // board's end: the walker throws it on page 1 and keeps a partial after.
      const results = json?.results;
      const jobs = Array.isArray(results?.jobs) ? results.jobs : null;
      if (!jobs) return { rows: null, items: [], next: null };
      if (typeof results.count === 'number') total = results.count;

      const items = [];
      let reachedOld = false;
      for (const j of jobs) {
        const url = (j && typeof j === 'object' && j.url) || '';
        if (!url) continue;
        // Jobs are newest-first; a dated posting older than the cutoff (and
        // everything after it) is stale. Keep undated jobs (missing = pass).
        // A board can pin `featured` postings above that order: Earlybird's
        // first page opened with pins 10, 91 and 152 days old over postings
        // two days old (2026-11-02). An old pin is dropped like any old posting,
        // but it says nothing about the pages after it, so it does not stop
        // the walk.
        const createdMs = toEpochMs(j.created_at);
        if (cutoffMs > 0 && createdMs != null && createdMs < cutoffMs) {
          if (j.featured !== true) reachedOld = true;
          continue;
        }
        const row = {
          // A listing's own identity: the same role appears once per location
          // under one url, and folding those is downstream dedup's job.
          _key: listingKey(j),
          title: j.title || '',
          url,
          // Portfolio jobs belong to the portfolio company, not the fund —
          // expose the real employer so dedup and the tracker read correctly.
          company: j.organization?.name || j.organization_name || entry.name,
          location: locationString(j),
          postedAt: createdMs,
          // Only "remote" sets the type. `work_mode` is "remote" or "on_site", and
          // "on_site" is also what a posting gets when nobody chose one: some
          // "100% Remote" titles carry it. So "on_site" gives no type.
          ...workplaceField(j.work_mode === 'remote' ? 'remote' : undefined),
        };
        const salary = getroSalary(j);
        if (salary) row.salary = salary;
        items.push(row);
      }
      return {
        // Progress counts every row the API returned, kept or dropped.
        rows: jobs,
        items,
        // A short page is the last one, whatever the count says.
        next: jobs.length < HITS_PER_PAGE ? null : page + 1,
        total,
        // Once we've crossed the age cutoff, all later pages are older still:
        // the documented newest-first bound, a deliberate end, not a partial read.
        ...(reachedOld ? { end: 'age-cutoff' } : {}),
      };
    };

    // `getro_max_pages`, this provider's older spelling of `max_pages`, stays an
    // explicit sample the walker reports (entry-limit), never a silent cap.
    const walk = await paginate(ctx, aliasLimits(entry, { pages: entry.getro_max_pages }), { start: 0, fetchPage, idOf: (row) => row._key, rowId: (/** @type {any} */ j) => j?.id, delayMs: INTER_PAGE_DELAY_MS });
    if (walk.error) {
      const err = /** @type {any} */ (walk.error);
      // err.attempts is the real request count: a non-retryable error ends the
      // retry loop after one attempt. A rejection that is not an object cannot
      // carry the count, so the warning says it is unknown.
      const cause = err instanceof Error ? err.message : String(err);
      const attempts = err?.attempts;
      const attemptsText = attempts === undefined
        ? 'an unknown number of attempts'
        : `${attempts} attempt${attempts === 1 ? '' : 's'}`;
      const of = total !== null ? ` of ${Math.ceil(total / HITS_PER_PAGE)}` : '';
      console.error(`⚠️  getro: ${entry.name || collectionId} truncated at page ${walk.pages + 1}${of} after ${attemptsText} (${walk.items.length} jobs): ${cause}`);
    }
    const out = walk.items.map(({ _key, ...row }) => row);
    // A partly read board says so in the return value, so scan.mjs logs it
    // `partial` instead of `reachable` (lib/board-truncation.mjs).
    return reportWalks(out, 'getro', entry.name || String(collectionId), [walk.truncated]);
  },
};
