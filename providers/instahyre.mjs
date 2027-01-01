// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { markTruncated } from '../lib/board-truncation.mjs';
import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { workplaceField } from './_workplace-type.mjs';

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
//   marks the result truncated ('result-window'), since postings beyond
//   10,000 were never read.
// - The list payload carries no publish date and no description, so neither
//   is set (no per-posting detail fetch; the scanner is zero-token).
//
// Wire in via a `job_boards:` entry with `provider: instahyre`.

const FEED_BASE = 'https://www.instahyre.com/api/v1/job_search';
const ALLOWED_HOSTS = new Set(['www.instahyre.com', 'instahyre.com']);
const PAGE_SIZE = 35; // the API ignores limit and always serves 35 rows
const RESULT_WINDOW = 10000; // offset + limit must stay <= this (server rule)
const INTER_PAGE_DELAY_MS = 250;
const DEFAULT_MAX_PAGES = 100;
const MAX_PAGES_CAP = 285; // 285 pages x 35 = 9,975 — the full result window

/** Resolve the page cap: a positive integer `max_pages` on the entry, capped. */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/**
 * Is this the API's result-window refusal? The server answers HTTP 400 with
 * "Result window is too large" once offset + limit would pass 10,000. That
 * is the source's own ceiling, not a broken board: the walk ends there with
 * the pages it already has.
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
 *   - workplaceType: `'remote'` when `locations` names "Work From Home";
 *               otherwise unset (a place-only posting says nothing about
 *               on-site vs hybrid).
 *   - externalId: the payload's numeric `id` (omitted when absent).
 *   - listingIdentity: instahyre / instahyre / <id> (omitted when the id
 *               is missing or unusable).
 *   The list payload carries no publish date and no description, so neither
 *   is set.
 *
 * @param {any} j
 * @returns {{ title: string, url: string, company: string, location: string, locations?: string[], workplaceType?: 'remote', externalId?: string, listingIdentity?: { ats_provider: string, board_slug: string, posting_id: string } } | null}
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

  /** @type {{ title: string, url: string, company: string, location: string, locations?: string[], workplaceType?: 'remote', externalId?: string, listingIdentity?: { ats_provider: string, board_slug: string, posting_id: string } }} */
  const job = { title, url, company, location, ...workplaceField(isRemote ? 'remote' : undefined) };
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
    const maxPages = resolveMaxPages(entry);
    const ctxMaxPages = Number(ctx?.maxPages);
    const ctxCap = ctxMaxPages > 0 ? ctxMaxPages : Infinity;
    const pagesToFetch = Math.min(maxPages, ctxCap);
    const jobs = [];
    let stopReason = 'complete';
    let stoppedEarly = false;
    let lastPageFull = false;
    let failedAfterFirstPage = false;

    for (let page = 0; page < pagesToFetch; page++) {
      const offset = page * PAGE_SIZE;
      // The next offset would pass the server's 10,000-row result window:
      // the board ends here, as a natural stop, not a truncation.
      if (offset + PAGE_SIZE > RESULT_WINDOW) {
        stoppedEarly = true;
        break;
      }
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      // redirect:'error' prevents SSRF via server-side redirects. The API
      // ignores the requested limit (always 35 rows), but it is sent anyway
      // so the walk's page size is explicit.
      const url = `${FEED_BASE}?limit=${PAGE_SIZE}&offset=${offset}`;
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, url, { redirect: 'error' });
      } catch (err) {
        // A probe rejection propagates unwrapped so verify-portals reads the
        // budget cut-off as "endpoint live", not a broken board.
        if (ctx?.maxPages) throw err;
        if (isResultWindowError(err)) {
          stoppedEarly = true;
          break;
        }
        console.error(
          `⚠️  instahyre: ${entry?.name ?? 'Instahyre'} stopped at page ${page + 1} of ${pagesToFetch} after ${err?.attempts ?? 1} attempt(s): ${err?.message}`,
        );
        stopReason = 'fetch-error';
        if (page > 0) failedAfterFirstPage = true;
        stoppedEarly = true;
        break;
      }
      const rows = json && Array.isArray(json.objects) ? json.objects : null;
      if (!rows) {
        throw new Error(
          `instahyre: unexpected API response on page ${page + 1} — expected { objects: [...] }, got keys: [${json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json}]`,
        );
      }
      // The short-page stop keys off the row count the SOURCE returned, never
      // the count left after malformed rows are dropped.
      const rawCount = rows.length;
      lastPageFull = rawCount >= PAGE_SIZE;
      for (const j of rows) {
        const normalized = normalizeInstahyreJob(j);
        if (normalized) jobs.push(normalized);
      }
      if (rawCount < PAGE_SIZE) {
        stoppedEarly = true;
        break; // short page → last page reached
      }
      if (!json.meta || json.meta.next == null) {
        stoppedEarly = true;
        break; // the server says there is no next page
      }
    }

    // A full page at the cap boundary means the ceiling truncated a healthy
    // board — unless the next page would pass the source's 10,000-row result
    // window (then the window, not the cap, ended the walk) or the ceiling
    // is a probe's ctx.maxPages rather than the entry's max_pages. A short
    // final page or no next page is a natural end and warns nothing. A capped
    // result, a result-window result, and a result cut short by a fetch
    // error after the first page are all marked truncated so scan.mjs counts
    // them as partly read, not complete.
    const windowExhausted = pagesToFetch * PAGE_SIZE + PAGE_SIZE > RESULT_WINDOW;
    const cappedByConfig = pagesToFetch === maxPages;
    if (!stoppedEarly && lastPageFull && !windowExhausted && cappedByConfig) stopReason = 'cap';
    if (stopReason === 'cap') {
      console.error(
        `⚠️  instahyre: ${entry?.name ?? 'Instahyre'} truncated at max_pages=${maxPages} (${jobs.length} jobs) — raise max_pages on this entry for more`,
      );
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    // The window is the source's ceiling, not a full read: postings beyond
    // 10,000 were never fetched, so the walk ends partial, like a cap.
    if (!stoppedEarly && lastPageFull && windowExhausted) {
      console.error(
        `⚠️  instahyre: ${entry?.name ?? 'Instahyre'} stopped at the source's 10,000-row result window (${jobs.length} jobs) — postings beyond 10,000 are unreachable`,
      );
      markTruncated(jobs, 'result-window', { fetched: jobs.length });
    }
    // A fetch error after the first page leaves the pages already read in
    // hand but the rest of the board unread: the same partial signal as the
    // computrabajo walk, which marks any non-'complete' stopReason.
    if (failedAfterFirstPage) {
      markTruncated(jobs, 'fetch-error', { fetched: jobs.length });
    }
    return jobs;
  },
};
