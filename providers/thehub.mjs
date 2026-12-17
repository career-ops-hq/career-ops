// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// The Hub provider — board-wide aggregator feed (Nordic / EU startups):
// https://thehub.io/api/v2/jobsandfeatured
// Response shape: { jobs: { docs: [ { id, key, title, company: { name, ... },
//   location: { address, locality, country }, isRemote, ... } ], total, page,
//   pages, limit } }. No job URL or posting date in the response, so
// `normalizeHubJob` builds the URL from `id` and the Job shape omits `postedAt`.
//
// `countryCode` is required on every request: omitting it scopes results to
// the caller's geo-IP, making scan coverage depend on where this process runs.
//
// The site's "Remote jobs only" filter is a separate query mode, not a value
// combinable with `countryCode` — it queries `isRemote=true` with no
// `countryCode` at all. Covering both a region and remote postings takes two
// separate paginated passes, merged and deduped by job id. Configure via a
// `thehub:` block:
//
//   - name: The Hub — EU startups
//     provider: thehub
//     thehub:
//       countryCode: EU     # optional; any value the API accepts. Default: EU
//       includeRemote: true # optional; also runs an isRemote=true pass, merged in. Default: false
//
// Paginated 15/page via `?page=N` (1-indexed). Each pass walks until the feed
// proves it is done (providers/_paginate.mjs): its reported `pages`, a short or
// empty page, or a page of jobs already seen; never a fixed page count (the old
// default of 3 pages silently read 45 of thousands). An entry `max_pages` /
// `max_jobs` is an explicit sample per pass, reported as a partial read.
//
// Wire in via a `job_boards:` entry with `provider: thehub`.

import { coerceId } from './_ids.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const FEED_BASE = 'https://thehub.io/api/v2/jobsandfeatured';
const TRUSTED_HOST = 'thehub.io';
const DEFAULT_COUNTRY_CODE = 'EU';
const PER_PAGE = 15;

/**
 * Reads the entry's `thehub:` config block. Exported for unit tests.
 * @param {{ thehub?: any }} entry
 * @returns {{ countryCode: string, includeRemote: boolean }}
 */
export function parseThehubConfig(entry) {
  const cfg = (entry && entry.thehub) || {};
  const countryCode = typeof cfg.countryCode === 'string' && cfg.countryCode.trim()
    ? cfg.countryCode.trim()
    : DEFAULT_COUNTRY_CODE;
  return { countryCode, includeRemote: cfg.includeRemote === true };
}

/**
 * Normalize a single The Hub job. Exported for unit tests.
 *
 * Field mapping → the normalized Job shape:
 *   - title:    `title`, trimmed (postings without one are dropped).
 *   - url:      built from `id` as `https://thehub.io/jobs/{id}` (postings
 *               without a usable id are dropped). This host is always
 *               thehub.io, so url is not attacker-controlled; it is the
 *               dedup key and is display-only (written to the
 *               pipeline/history, never fetched here).
 *   - company:  `company.name`, falling back to the portal entry name, then
 *               "The Hub".
 *   - location: `location.address`, else assembled from `location.locality` /
 *               `location.country`; "Remote" is appended when `isRemote` is true.
 *   - externalId: `id`, the feed's own posting id. Every returned row has a
 *               usable id (rows without one are dropped above), so it is
 *               always set here.
 *
 * @param {any} j
 * @param {string} [fallbackCompany]
 * @returns {{ title: string, url: string, company: string, location: string, externalId?: string } | null}
 */
export function normalizeHubJob(j, fallbackCompany) {
  if (!j || typeof j !== 'object') return null;

  const title = typeof j.title === 'string' ? j.title.trim() : '';
  if (!title) return null;

  const id = typeof j.id === 'string' ? j.id.trim() : '';
  if (!id) return null;
  // A lone surrogate in id would throw URIError out of encodeURIComponent and
  // abort the caller's pagination loop; id is also the dedup key (byUrl). Drop
  // this one.
  const encodedId = safeEncodeURIComponent(id);
  if (encodedId === null) return null;
  const url = `https://${TRUSTED_HOST}/jobs/${encodedId}`;

  const company =
    j.company && typeof j.company === 'object' && typeof j.company.name === 'string' && j.company.name.trim()
      ? j.company.name.trim()
      : typeof fallbackCompany === 'string' && fallbackCompany.trim()
        ? fallbackCompany.trim()
        : 'The Hub';

  const loc = j.location && typeof j.location === 'object' ? j.location : {};
  const address = typeof loc.address === 'string' ? loc.address.trim() : '';
  const locality = typeof loc.locality === 'string' ? loc.locality.trim() : '';
  const country = typeof loc.country === 'string' ? loc.country.trim() : '';
  const base = address || [locality, country].filter(Boolean).join(', ');
  const location = [base, j.isRemote === true ? 'Remote' : ''].filter(Boolean).join(', ');

  const externalId = coerceId(j.id);
  return { title, url, company, location, ...(externalId ? { externalId } : {}) };
}

/**
 * Walks one query mode (`?countryCode=X` or `?isRemote=true`) to its proven
 * end, normalizing and appending each hit into `byUrl` (keyed by url, so a job
 * present in both passes is only counted once).
 *
 * `state.succeededOnce` is shared across both passes: a dead board should
 * still read as a failure, but once anything has resolved — in this pass or
 * an earlier one — a later failure (mid-pagination, or the remote pass
 * failing after the region pass already landed) must not discard what's
 * already collected (same `succeededOnce`/`firstErr` idiom as
 * tencent/meituan/alibaba/phenom/radancy/successfactors after #2379).
 * Returns `{ ok: false }` when the pass stopped early on a failure (region-pass
 * caller uses this to skip the remote pass), and the walk's truncation, if any.
 *
 * @param {string} query the query string beyond `?`, e.g. `countryCode=EU` or `isRemote=true`
 * @param {any} entry the portals.yml entry (its max_pages / max_jobs are a reported sample)
 * @param {string | undefined} fallbackCompany
 * @param {Map<string, {title: string, url: string, company: string, location: string, externalId?: string}>} byUrl
 * @param {{ fetchJson: (url: string, opts?: object) => Promise<any>, maxPages?: number }} ctx
 * @param {{ succeededOnce: boolean }} state
 * @returns {Promise<{ ok: boolean, truncated: import('./_paginate.mjs').WalkTruncation | null }>}
 */
async function fetchScope(query, entry, fallbackCompany, byUrl, ctx, state) {
  let walk;
  try {
    walk = await paginate(ctx, entry, {
      start: 1,
      idOf: (job) => job.url,
      onError: 'partial',
      fetchPage: async (page) => {
        const url = `${FEED_BASE}?page=${page}&${query}`;
        // redirect:'error' prevents SSRF via server-side redirects
        const json = await ctx.fetchJson(url, { redirect: 'error' });
        const jobs = json && json.jobs;
        if (!jobs || !Array.isArray(jobs.docs)) {
          throw new Error(
            `thehub: unexpected API response on page ${page} — expected { jobs: { docs: [...] } }, got keys: [${json ? Object.keys(json).join(', ') : 'null'}]`,
          );
        }
        state.succeededOnce = true;
        /** @type {Array<{title: string, url: string, company: string, location: string, externalId?: string}>} */
        const items = [];
        for (const j of jobs.docs) {
          const normalized = normalizeHubJob(j, fallbackCompany);
          if (normalized) items.push(normalized);
        }
        // Progress is judged on every raw row, so rows the normalizer drops
        // neither end the walk nor read as an empty page.
        const ids = jobs.docs.map((j, i) => {
          const id = coerceId(j?.id);
          return id ? `id:${id}` : `row:${page}:${i}`;
        });
        // The last page: a short page, or page >= the reported total pages.
        const last = jobs.docs.length < PER_PAGE || (Number.isInteger(jobs.pages) && page >= jobs.pages);
        return { items, ids, total: Number.isInteger(jobs.total) && jobs.total >= 0 ? jobs.total : null, next: last ? null : page + 1 };
      },
    });
  } catch (err) {
    // A first-page failure: fatal only while nothing at all has resolved yet.
    if (!state.succeededOnce) throw err;
    console.error(`  ⚠ thehub: query "${query}" page 1 failed (${/** @type {any} */ (err)?.message}) — keeping the ${byUrl.size} jobs collected so far`);
    return { ok: false, truncated: { reason: 'fetch-error', fetched: byUrl.size } };
  }
  for (const job of walk.items) if (!byUrl.has(job.url)) byUrl.set(job.url, job);
  if (walk.error) {
    console.error(`  ⚠ thehub: query "${query}" page ${walk.pages + 1} failed (${/** @type {any} */ (walk.error)?.message}) — keeping the ${byUrl.size} jobs collected so far`);
    return { ok: false, truncated: walk.truncated };
  }
  return { ok: true, truncated: walk.truncated };
}

/** @type {Provider} */
export default {
  id: 'thehub',

  async fetch(entry, ctx) {
    const { countryCode, includeRemote } = parseThehubConfig(entry);
    const fallbackCompany = entry?.name;
    const byUrl = new Map();
    const state = { succeededOnce: false };

    const region = await fetchScope(`countryCode=${encodeURIComponent(countryCode)}`, entry, fallbackCompany, byUrl, ctx, state);
    // A pass that stopped on a failure skips the remote pass; that pass is
    // then unread too, and the region walk's fetch-error already says so.
    const remote = region.ok && includeRemote
      ? await fetchScope('isRemote=true', entry, fallbackCompany, byUrl, ctx, state)
      : { ok: true, truncated: null };

    // A partly read pass says so in the result, so scan.mjs logs it partial
    // instead of reachable (lib/board-truncation.mjs).
    return reportWalks([...byUrl.values()], 'thehub', entry?.name, [region.truncated, remote.truncated]);
  },
};
