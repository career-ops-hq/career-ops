// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { paginate, reportWalks } from './_paginate.mjs';
import { fetchJsonWithRetry, sleep } from './_http.mjs';

// Instahyre provider — India tech job board (job_boards: entry):
// https://www.instahyre.com
// Response shape: { objects: [ { id, title, candidate_title, public_url,
//   locations, keywords, employer: { id, company_name, ... }, ... } ],
//   meta: { offset, limit, total_count, previous, next } }
//
// Live behaviour, verified 2026-12-02 (GET /api/v1/job_search?offset=0&limit=2):
// - The API ignores the requested `limit` and always returns 35 rows
//   (meta.limit echoes 35, meta.total_count was 49,817), so the walk pages
//   with `?limit=35&offset=N` and keys its short-page stop off 35.
// - meta.next carries the next offset URL (relative path); the walk builds
//   its own offset URLs and treats a null meta.next as the end of the board.
// - The API enforces a hard result window: offset + limit must be <= 10000
//   (a request past it answers HTTP 400 "Result window is too large"), so
//   only the first 10,000 postings are reachable — the walk stops there and
//   reports the result partial ('source-window'), since postings beyond
//   10,000 were never read. That window is the source's refusal, not a cap
//   of ours: the walk otherwise ends only on proof the board is done
//   (providers/_paginate.mjs: a short or empty page, a page of ids already
//   seen, or a null meta.next), never on a fixed page count. An entry
//   `max_pages` / `max_jobs` is an explicit sample, reported as partial.
// - The list payload carries no publish date and no description, so neither
//   is set (no per-posting detail fetch; the scanner is zero-token).
//
// Wire in via a `job_boards:` entry with `provider: instahyre`.

const FEED_BASE = 'https://www.instahyre.com/api/v1/job_search';
const ALLOWED_HOSTS = new Set(['www.instahyre.com', 'instahyre.com']);
const PAGE_SIZE = 35; // the API ignores limit and always serves 35 rows
const RESULT_WINDOW = 10000; // offset + limit must stay <= this (server rule)
const INTER_PAGE_DELAY_MS = 250;

/** The source's result-window refusal, reported as a 'source-window' partial read. */
function sourceWindowError() {
  return Object.assign(new Error(`instahyre: the API serves no rows past offset ${RESULT_WINDOW}`), { walkReason: 'source-window' });
}

/**
 * Is this the API's result-window refusal? The server answers HTTP 400 with
 * "Result window is too large" once offset + limit would pass 10,000. That
 * is the source's own ceiling, not a broken board: the walk ends there with
 * the pages it already has, reported as partial.
 * @param {any} err
 */
function isResultWindowError(err) {
  return (
    err?.status === 400 &&
    typeof err?.body === 'string' &&
    err.body.includes('Result window is too large')
  );
}

/**
 * Instahyre posting ids are positive integers. Validate the raw id before
 * it becomes an identity: a non-numeric, zero, negative or fractional id
 * would mint a bogus listingIdentity that confidently matches the wrong
 * posting, so anything but a positive integer is absent, not coerced.
 * Identity components are never trimmed or case-folded: a padded id, or
 * one carrying a control character, is omitted rather than repaired.
 * @param {unknown} raw
 */
function validInstahyreId(raw) {
  if (typeof raw === 'number') return Number.isInteger(raw) && raw > 0;
  if (typeof raw === 'string') return /^(?!0+$)\d+$/.test(raw);
  return false;
}

/**
 * Split the API's comma-joined `locations` string ("Bangalore,Mumbai" or
 * "Chennai,Work From Home") into places and a work-from-home flag. "Work
 * From Home" is a work model, not a place: it never enters `locations`.
 * @param {unknown} raw
 */
function parseLocations(raw) {
  const parts =
    typeof raw === 'string'
      ? raw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  const isRemote = parts.some((p) => p.toLowerCase() === 'work from home');
  const places = parts.filter((p) => p.toLowerCase() !== 'work from home');
  return { places, isRemote };
}

/**
 * Normalize a single Instahyre job. Exported for unit tests.
 *
 * Field mapping → the normalized Job shape:
 *   - title:    `title`, trimmed (items without one are dropped).
 *   - url:      `public_url` — an absolute `https:` posting URL host-locked
 *               to instahyre.com / www.instahyre.com (an off-host or
 *               non-https URL is untrusted and drops the item). It is the
 *               dedup key.
 *   - company:  `employer.company_name`, trimmed. When the employer is
 *               unknown the company stays unknown (''), never the board's
 *               name — the Job shape allows an empty company.
 *   - location: `locations` places joined with ", ", with "Remote" appended
 *               when the row is work-from-home ("Remote" alone when there
 *               are no places).
 *   - locations: the places from `locations`, without the work model
 *               (omitted when empty).
 *   - externalId: the payload's numeric `id` (omitted when absent).
 *   - listingIdentity: instahyre / instahyre / <id> (omitted when the id
 *               is missing or unusable).
 *   The list payload carries no publish date and no description, so neither
 *   is set.
 *
 * @param {any} j
 * @returns {{ title: string, url: string, company: string, location: string, locations?: string[], externalId?: string, listingIdentity?: { ats_provider: string, board_slug: string, posting_id: string } } | null}
 */
export function normalizeInstahyreJob(j) {
  if (!j || typeof j !== 'object') return null;

  const title = typeof j.title === 'string' ? j.title.trim() : '';
  if (!title) return null;

  // url must be an absolute https posting link on the operator's own hosts —
  // Instahyre always serves postings there, so an off-host URL is untrusted
  // and drops the item.
  let url = '';
  const rawUrl = typeof j.public_url === 'string' ? j.public_url.trim() : '';
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:' && ALLOWED_HOSTS.has(parsed.hostname)) {
        url = parsed.href;
      }
    } catch {
      // malformed URL → leave url = '' → dropped below
    }
  }
  if (!url) return null;

  const employer = j.employer && typeof j.employer === 'object' ? j.employer : null;
  const company =
    employer && typeof employer.company_name === 'string' && employer.company_name.trim()
      ? employer.company_name.trim()
      : '';

  const { places, isRemote } = parseLocations(j.locations);
  const location = [...places, ...(isRemote ? ['Remote'] : [])].join(', ');

  /** @type {{ title: string, url: string, company: string, location: string, locations?: string[], externalId?: string, listingIdentity?: { ats_provider: string, board_slug: string, posting_id: string } }} */
  const job = { title, url, company, location };
  if (places.length > 0) job.locations = places;
  const externalId = validInstahyreId(j.id) ? String(j.id) : undefined;
  if (externalId) {
    job.externalId = externalId;
    job.listingIdentity = { ats_provider: 'instahyre', board_slug: 'instahyre', posting_id: externalId };
  }
  return job;
}

/** @type {Provider} */
export default {
  id: 'instahyre',

  detect(entry) {
    const raw = entry?.careers_url ?? entry?.api;
    if (typeof raw !== 'string' || !raw) return null;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'https:') return null;
    if (!ALLOWED_HOSTS.has(parsed.hostname)) return null;
    return { url: FEED_BASE };
  },

  async fetch(entry, ctx) {
    const probing = Number(ctx?.maxPages) > 0;
    const name = entry?.name ?? 'Instahyre';

    // One walk to the board's proven end. A probe (ctx.maxPages) is a silent
    // bound the helper applies, and its rejection propagates unwrapped so
    // verify-portals reads the budget cut-off as "endpoint live". In a scan a
    // later page that fails keeps the pages already read, reported partial.
    const walk = await paginate(ctx, entry, {
      start: 0,
      idOf: (job) => job.url,
      onError: probing ? 'throw' : 'partial',
      fetchPage: async (offset, index) => {
        // The page would pass the server's 10,000-row result window: the
        // source refuses it, so the walk ends there, reported partial.
        if (offset + PAGE_SIZE > RESULT_WINDOW) throw sourceWindowError();
        if (index > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
        // redirect:'error' prevents SSRF via server-side redirects. The API
        // ignores the requested limit (always 35 rows), but it is sent anyway
        // so the walk's page size is explicit.
        const url = `${FEED_BASE}?limit=${PAGE_SIZE}&offset=${offset}`;
        let json;
        try {
          json = await fetchJsonWithRetry(ctx, url, { redirect: 'error' });
        } catch (err) {
          if (!probing && isResultWindowError(err)) throw Object.assign(sourceWindowError(), { cause: err });
          throw err;
        }
        const rows = json && Array.isArray(json.objects) ? json.objects : null;
        if (!rows) {
          throw new Error(
            `instahyre: unexpected API response on page ${index + 1} — expected { objects: [...] }, got keys: [${json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json}]`,
          );
        }
        const items = [];
        for (const j of rows) {
          const normalized = normalizeInstahyreJob(j);
          if (normalized) items.push(normalized);
        }
        // Progress and the short-page stop key off the rows the SOURCE
        // returned, never the count left after malformed rows are dropped.
        const ids = rows.map((j, i) => (j && (typeof j.id === 'number' || typeof j.id === 'string') && String(j.id) ? `id:${j.id}` : `row:${offset + i}`));
        const total = Number.isSafeInteger(json?.meta?.total_count) && json.meta.total_count >= 0 ? json.meta.total_count : null;
        // A short page, or a null meta.next (the server says there is no next page), ends the board.
        const last = rows.length < PAGE_SIZE || !json.meta || json.meta.next == null;
        return { items, ids, total, next: last ? null : offset + rows.length };
      },
    });
    if (walk.error && walk.end === 'fetch-error') {
      const err = /** @type {any} */ (walk.error);
      console.error(`⚠️  instahyre: ${name} stopped at page ${walk.pages + 1} after ${err?.attempts ?? 1} attempt(s): ${err?.message}`);
    }
    // A sampled, windowed or failed walk is marked so scan.mjs counts it as
    // partly read, not complete (lib/board-truncation.mjs).
    return reportWalks(walk.items, 'instahyre', name, [walk.truncated]);
  },
};
