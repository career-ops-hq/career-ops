// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Manatal provider — a single-company ATS adapter for `tracked_companies:`
// entries, reading the public per-tenant Career Page API.
// Auto-detects `https://(www.)careers-page.com/<slug>` and any page under it.
//
//   GET https://api.manatal.com/open/v3/career-page/<slug>/jobs/?page=<n>&page_size=100
//   → { count, next, previous, results: [{ id, hash, position_name, description,
//       location_display, is_remote, contract_details, … }] }
//
// No token is needed. Manatal documents this endpoint as "Career Page (Legacy)".
// Its newer /open/v1/career-pages/<slug>/job-posts answered
// CAREER_PAGE_NOT_FOUND for several boards that this one serves, and its rows
// carry no `hash`, which the posting page URL needs.
//
// `page_size` is capped at 100 by the server. A page past the last one is a 404,
// so the walk follows `next` only as a "there is more" flag: it points at
// another host (core.api.manatal.com) and is never fetched.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';
import { workplaceField } from './_workplace-type.mjs';

const BOARD_HOSTS = new Set(['careers-page.com', 'www.careers-page.com']);
const API_BASE = 'https://api.manatal.com/open/v3/career-page';
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 50;
const MAX_PAGES_CAP = 500;
const INTER_PAGE_DELAY_MS = 200;

// Same word edges as scan.mjs compileLocationKeyword.
const REMOTE_WORD_RE = /(?<![\p{L}\p{M}\p{N}])remote(?![\p{L}\p{M}\p{N}])/iu;

/**
 * The tenant slug from the entry's careers_url, or null.
 *
 * @param {any} entry
 * @returns {string|null}
 */
function resolveSlug(entry) {
  const raw = typeof entry?.careers_url === 'string' ? entry.careers_url : '';
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return null;
  if (!BOARD_HOSTS.has(parsed.hostname)) return null;
  const slug = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
  return SLUG_RE.test(slug) ? slug : null;
}

/** @param {string} slug @param {number} page */
function pageUrl(slug, page) {
  return `${API_BASE}/${slug}/jobs/?page=${page}&page_size=${PAGE_SIZE}`;
}

/** @param {any} entry */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/**
 * Parse one page of the jobs endpoint. Exported for unit tests.
 *
 * `{ results: [] }` is an empty board; any other envelope throws. Rows without a
 * title or a `hash` (the posting page's id) are dropped.
 *
 * @param {any} json
 * @param {string} companyName
 * @param {string} slug
 * @returns {import('./_types.js').Job[]}
 */
export function parseManatalResponse(json, companyName, slug) {
  const rows = json && Array.isArray(json.results) ? json.results : null;
  if (!rows) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`manatal: unexpected response for ${companyName} — expected results[], got: [${got}]`);
  }

  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  for (const row of rows) {
    const title = typeof row?.position_name === 'string' ? row.position_name.trim() : '';
    const hash = typeof row?.hash === 'string' && row.hash ? safeEncodeURIComponent(row.hash) : null;
    if (!title || !hash) continue;

    const place = typeof row.location_display === 'string' ? row.location_display.trim() : '';
    const parts = place ? [place] : [];
    const namesRemote = REMOTE_WORD_RE.test(place);
    if (row.is_remote === true && !namesRemote) parts.push('Remote');

    const description = typeof row.description === 'string' ? htmlToText(row.description) : '';
    const id = Number.isSafeInteger(row.id) && row.id > 0 ? String(row.id) : '';

    jobs.push({
      title,
      url: `https://www.careers-page.com/${slug}/job/${hash}`,
      company: companyName,
      location: parts.join('; '),
      ...workplaceField(row.is_remote === true ? 'remote' : undefined),
      ...(place && !namesRemote ? { locations: [place] } : {}),
      ...(description ? { description } : {}),
      ...employmentTypeField(row.contract_details),
      ...(id ? { listingIdentity: { ats_provider: 'manatal', board_slug: slug, posting_id: id } } : {}),
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'manatal',

  detect(entry) {
    const slug = resolveSlug(entry);
    return slug ? { url: pageUrl(slug, 1) } : null;
  },

  async fetch(entry, ctx) {
    const slug = resolveSlug(entry);
    if (!slug) {
      throw new Error(`manatal: cannot derive the board for ${entry?.name} — set careers_url to https://www.careers-page.com/<slug>`);
    }

    const probeCap = Number(ctx?.maxPages) > 0 ? Number(ctx.maxPages) : Infinity;
    const entryCap = resolveMaxPages(entry);
    const pages = Math.min(entryCap, probeCap);
    /** @type {import('./_types.js').Job[]} */
    const jobs = [];
    const seen = new Set();

    for (let page = 1; page <= pages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let json;
      let rows;
      try {
        json = await fetchJsonWithRetry(ctx, pageUrl(slug, page), { redirect: 'error' });
        rows = parseManatalResponse(json, entry.name, slug);
      } catch (err) {
        // A first-page failure is the board failing; a probe needs the error as is.
        if (page === 1 || probeCap !== Infinity) throw err;
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`⚠️  manatal: ${entry.name}: page ${page} failed (${message}); keeping ${jobs.length} postings`);
        return markTruncated(jobs, 'fetch-error', { fetched: jobs.length });
      }

      // A posting published mid-walk shifts rows onto the next page.
      for (const job of rows) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      if (!json.next || json.results.length === 0) return jobs;
    }

    if (entryCap <= probeCap) {
      console.warn(`⚠️  manatal: ${entry.name}: stopped at ${pages} pages with more postings left; raise max_pages on this entry`);
      return markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    return jobs;
  },
};
