// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { hasControlChar } from './_config-utils.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { fetchJsonWithRetry } from './_http.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';
import { paginate, reportWalks, scalarId } from './_paginate.mjs';

// Jobicy provider — board-wide remote-jobs aggregator feed, for a `job_boards:`
// entry with `provider: jobicy` (https://jobicy.com/api/v2/remote-jobs).
//
// Official remote-only feed contract: https://jobicy.com/jobs-rss-feed
// `jobGeo` is remote location eligibility; `jobDescription` is the full HTML JD.
// Preserve those two independent signals: Worldwide is geography, not a mode.
//
// The feed is a 7-day window, newest first, at most 100 postings a page. Each
// response carries an opaque `nextCursor`: passed back unchanged as `cursor`,
// with the same filters, it returns the next page, and `nextCursor: null` /
// `hasMore: false` ends the walk. Reading only the first page covered a sliver
// of the board: on 2026-11-05 the window held 1,358 postings over 14 pages of
// 100, and the newest 50 had all been published that same day.
//
// Optional entry keys, sent as Jobicy's own server-side filters:
//   geo: latam             # a geoSlug from ?get=locations (argentina, europe, usa, ...)
//   industry: engineering  # an industrySlug from ?get=industries (data-science, qa-testing, ...)
//   tag: python            # keyword matched against the job title
// The walk (providers/_paginate.mjs) runs to the feed's own end; there is no
// page cap. A `max_pages` / `max_jobs` on the entry is an explicit sample and
// is reported as a partial read.
// A slug the API does not know is answered with HTTP 400, and that error names
// the list to pick from. Jobicy's fair-use terms ask for one automated pass an
// hour at most, its cursor pages followed in order: one scan is one pass.

const FEED_URL = 'https://jobicy.com/api/v2/remote-jobs';
const PAGE_SIZE = 100; // the API's maximum, and its default
const PAGE_DELAY_MS = 250;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SLUG_LISTS = { geo: 'locations', industry: 'industries' };
const MAX_TAG_LENGTH = 100;
const MAX_CURSOR_LENGTH = 4096;

/**
 * The entry's optional Jobicy filters, validated. Exported for unit tests.
 * Throws on a malformed value: a config error, raised before any request.
 *
 * @param {any} entry - The job_boards entry.
 * @returns {{ geo?: string, industry?: string, tag?: string }}
 */
export function jobicyFilters(entry) {
  /** @type {{ geo?: string, industry?: string, tag?: string }} */
  const filters = {};
  const where = `entry "${entry?.name ?? '?'}"`;
  for (const key of /** @type {const} */ (['geo', 'industry'])) {
    const raw = entry?.[key];
    if (raw === undefined || raw === null || raw === '') continue;
    const slug = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!SLUG_RE.test(slug)) {
      throw new Error(`jobicy: ${key} ${JSON.stringify(raw)} in ${where} is not a slug — pick one from ${FEED_URL}?get=${SLUG_LISTS[key]}`);
    }
    filters[key] = slug;
  }
  const tag = entry?.tag;
  if (tag !== undefined && tag !== null && tag !== '') {
    const text = typeof tag === 'string' ? tag.trim() : '';
    if (!text || text.length > MAX_TAG_LENGTH || hasControlChar(text)) {
      throw new Error(`jobicy: tag in ${where} must be one line of 1-${MAX_TAG_LENGTH} characters`);
    }
    filters.tag = text;
  }
  return filters;
}

/**
 * One page's request URL. Exported for unit tests.
 *
 * @param {{ geo?: string, industry?: string, tag?: string }} [filters] - From jobicyFilters().
 * @param {string|null} [cursor] - The previous page's nextCursor; omitted for page one.
 * @returns {string}
 */
export function buildJobicyUrl(filters = {}, cursor = null) {
  const params = new URLSearchParams({ count: String(PAGE_SIZE) });
  for (const key of /** @type {const} */ (['geo', 'industry', 'tag'])) {
    if (filters[key]) params.set(key, filters[key]);
  }
  if (cursor) params.set('cursor', cursor);
  return `${FEED_URL}?${params}`;
}

/**
 * The shared HTTP error says only "HTTP 400 Bad Request". Jobicy's JSON body
 * says which filter it refused and where the valid slugs are listed, so a
 * typo in portals.yml reads as one.
 *
 * @param {any} err
 * @returns {string|null}
 */
function jobicyRejection(err) {
  if (err?.status !== 400 || typeof err.body !== 'string') return null;
  let detail;
  try {
    detail = JSON.parse(err.body)?.error;
  } catch {
    return null;
  }
  if (typeof detail !== 'string') return null;
  const clean = [...detail].filter((c) => c >= ' ' && c !== '\u007f').join('').trim().slice(0, 300);
  return clean ? `Jobicy rejected the request (HTTP 400): ${clean}` : null;
}

/** @type {Provider} */
export default {
  id: 'jobicy',

  detect(entry) {
    if (entry?.provider !== 'jobicy') return null;
    // Never throws: a malformed filter falls back to the unfiltered feed here
    // and is reported by fetch(), which validates before any request.
    try {
      return { url: buildJobicyUrl(jobicyFilters(entry)) };
    } catch {
      return { url: buildJobicyUrl() };
    }
  },

  /**
   * Fetches and normalizes postings from the Jobicy public feed, walking its
   * cursor to the end of the 7-day window.
   * @param {{ name?: string, geo?: string, industry?: string, tag?: string, max_pages?: number, max_jobs?: number }} entry - The job_boards entry being processed.
   * @param {{ fetchJson: (url: string, opts?: { redirect?: 'error'|'follow'|'manual' }) => Promise<any>, maxPages?: number, sleep?: (ms: number) => Promise<void> }} ctx - HTTP context.
   * @returns {Promise<Array<{title: string, url: string, company: string, location: string, postedAt?: number}>>}
   */
  async fetch(entry, ctx) {
    const name = entry?.name || 'Jobicy';
    const filters = jobicyFilters(entry);
    // verify-portals' liveness probe sets ctx.maxPages: 1. It needs to know the
    // feed answers, not how big it is; the helper reads it as a silent bound.
    const probing = Number.isInteger(ctx?.maxPages) && /** @type {number} */ (ctx.maxPages) > 0;
    const cursorsSeen = new Set();
    /** @type {string} */
    let badCursor = '';

    /** @param {string|null} cursor @param {number} page */
    const fetchPage = async (cursor, page) => {
      let json;
      try {
        // redirect:'error' prevents SSRF via server-side redirects; retries
        // 429 / 5xx / timeouts, never a 400.
        json = await fetchJsonWithRetry(ctx, buildJobicyUrl(filters, cursor), { redirect: 'error' });
      } catch (err) {
        // A probe tells ProbePageBudgetReached apart by identity: never wrap it.
        if (probing) throw err;
        const rejection = jobicyRejection(err);
        // Nothing read yet: the feed, or this entry's filters, is broken, and
        // an empty result would read as "no postings". Fail loud (paginate
        // rethrows a first-page error).
        if (page === 0 && rejection) throw new Error(`jobicy: ${name}: ${rejection}`, { cause: err });
        throw Object.assign(/** @type {Error} */ (err), { jobicyDetail: rejection || /** @type {any} */ (err)?.message });
      }

      const rows = json && Array.isArray(json.jobs) ? json.jobs : null;
      if (!rows) {
        const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
        throw Object.assign(new Error(`jobicy: unexpected API response — expected { jobs: [...] }, got keys: [${got}]`), { jobicyUnrecognised: true });
      }

      const items = parseJobicyResponse(json, name);
      // The walk's own end: no next cursor, hasMore false, or an empty page.
      const next = typeof json.nextCursor === 'string' ? json.nextCursor : '';
      if (!next || json.hasMore === false || rows.length === 0) return { rows, items, next: null };
      // A repeated or oversized cursor is a broken page, not a longer board:
      // keep this page, stop, and report the read partial below.
      if (next.length > MAX_CURSOR_LENGTH || cursorsSeen.has(next)) {
        badCursor = cursorsSeen.has(next) ? 'a cursor it had already returned' : 'an oversized cursor';
        return { rows, items, next: null, end: 'bad-cursor' };
      }
      cursorsSeen.add(next);
      return { rows, items, next };
    };

    const walk = await paginate(ctx, entry, {
      start: /** @type {string|null} */ (null), fetchPage, idOf: (j) => j.url, delayMs: PAGE_DELAY_MS,
      // The row's own id (scalar only: an object id is no id, and the walk
      // fingerprints that row), else its URL.
      rowId: (/** @type {any} */ j) => scalarId(j?.id) ?? scalarId(j?.url),
    });
    const jobs = walk.items;
    const err = /** @type {any} */ (walk.error);
    if (err?.jobicyUnrecognised) {
      // A later page that is not the documented feed: keep what was read, say the board is partial.
      console.error(`⚠️  jobicy: ${name} truncated at page ${walk.pages + 1} (${jobs.length} jobs kept): ${err.message}`);
      markTruncated(jobs, 'unrecognised-page', { fetched: jobs.length });
    } else if (badCursor) {
      console.error(`⚠️  jobicy: ${name} stopped at page ${walk.pages} (${jobs.length} jobs kept): the API returned ${badCursor}`);
      markTruncated(jobs, 'unrecognised-page', { fetched: jobs.length });
    } else {
      // Later pages: keep what was read, and say the board is partial.
      if (err) console.error(`⚠️  jobicy: ${name} truncated at page ${walk.pages + 1} (${jobs.length} jobs kept): ${err.jobicyDetail ?? err.message}`);
      reportWalks(jobs, 'jobicy', name, [walk.truncated]);
    }
    return jobs;
  },
};

/**
 * Parse a Jobicy API response. Exported for unit tests.
 *
 * @param {any} json - Raw response payload.
 * @param {string} defaultCompany - Fallback company name.
 * @returns {Array<{title: string, url: string, company: string, location: string}>}
 */
export function parseJobicyResponse(json, defaultCompany = 'Jobicy') {
  if (!json || !Array.isArray(json.jobs)) return [];

  const toEpochMs = (value) => {
    if (!value) return undefined;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  };

  return json.jobs
    .map(j => {
      if (!j || typeof j !== 'object') return null;

      // The feed's text fields arrive HTML-encoded ("Zone &#038; Co").
      const title = typeof j.jobTitle === 'string' ? decodeEntities(j.jobTitle).trim() : '';
      if (!title) return null;

      const rawUrl = typeof j.url === 'string' ? j.url.trim() : '';
      let url = null;
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === 'https:' && (parsed.hostname === 'jobicy.com' || parsed.hostname === 'www.jobicy.com')) {
          url = parsed.href;
        }
      } catch {
        // Invalid or malformed URL
      }
      if (!url) return null;

      // Decided on the decoded name: "&nbsp;" is not blank until it is decoded.
      const company = (typeof j.companyName === 'string' ? decodeEntities(j.companyName).trim() : '') || defaultCompany;
      const location = typeof j.jobGeo === 'string' ? decodeEntities(j.jobGeo).trim() : '';
      const postedAt = toEpochMs(j.pubDate);

      return {
        title,
        url,
        company,
        location,
        isRemote: true,
        ...(typeof j.jobDescription === 'string' ? { description: j.jobDescription } : {}),
        postedAt,
      };
    })
    .filter(j => j !== null);
}
