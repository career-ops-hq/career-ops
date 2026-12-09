// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// BITE provider (b-ite.com "Bewerbermanager" jobs-api, German mid-market ATS).
// Single-company ATS adapter for `tracked_companies:`.
//
// A career page embeds the jobs-api loader with
// `data-bite-jobs-api-listing="<customer>:<listing>"`. The loader reads the
// listing definition `https://cs-assets.b-ite.com/<customer>/jobs-api/<listing>.min.js`,
// which carries a PUBLIC API key (it is served to every visitor's browser),
// and then POSTs `https://jobs.b-ite.com/api/v1/postings/search` with that key.
// This provider does the same two steps: it reads the key out of the listing
// definition at run time (nothing is stored or configured), then pages the
// search. The list has no description. Posting URLs point at the employer's own
// career domain, taken from the response.
//
// Configure either the listing definition URL (auto-detected, as `api:` or
// `careers_url:`) or `provider: bite` with `bite: { customer, listing }`.

import { markTruncated } from '../lib/board-truncation.mjs';
import { coerceId } from './_ids.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { fetchJsonWithRetry, fetchTextWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const ASSET_HOST = 'cs-assets.b-ite.com';
const API_URL = 'https://jobs.b-ite.com/api/v1/postings/search';
const DEF_PATH_RE = /^\/([\w.-]+)\/jobs-api\/([\w-]+?)(?:\.min)?\.js$/;
const CUSTOMER_RE = /^[\w.-]{1,80}$/;
const LISTING_RE = /^[\w-]{1,80}$/;
const KEY_RE = /\bkey\s*:\s*["']([A-Za-z0-9]{16,})["']/;
const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 10;
const MAX_PAGES_CAP = 50;
const INTER_PAGE_DELAY_MS = 250;

/**
 * Resolve { customer, listing } from the `bite:` block, else from a listing
 * definition URL in `api` / `careers_url`.
 * @param {any} entry
 * @returns {{ customer: string, listing: string } | null}
 */
function resolveListing(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const cfg = entry.bite;
  if (entry.provider === 'bite' && cfg && typeof cfg === 'object'
    && typeof cfg.customer === 'string' && typeof cfg.listing === 'string'
    && CUSTOMER_RE.test(cfg.customer) && LISTING_RE.test(cfg.listing)) {
    return { customer: cfg.customer, listing: cfg.listing };
  }
  for (const raw of [entry.api, entry.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed;
    try {
      parsed = new URL(raw.trim());
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    if (parsed.hostname.replace(/\.$/, '').toLowerCase() !== ASSET_HOST) continue;
    const m = parsed.pathname.match(DEF_PATH_RE);
    if (m && CUSTOMER_RE.test(m[1]) && LISTING_RE.test(m[2])) return { customer: m[1], listing: m[2] };
  }
  return null;
}

/** @param {any} entry */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  return Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
}

/** @param {unknown} value */
function toEpochMs(value) {
  if (!value || typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** @param {unknown} v */
const str = (v) => (typeof v === 'string' ? v.trim() : '');

/**
 * Read the public key out of a listing definition script. Exported for tests.
 * @param {string} js
 * @returns {string | null}
 */
export function extractBiteKey(js) {
  return typeof js === 'string' ? (js.match(KEY_RE)?.[1] ?? null) : null;
}

/**
 * Parse one search answer. `rawCount` is the row count the source returned.
 * Exported for unit tests.
 * @param {any} json
 * @param {{ customer: string, listing: string }} board
 * @param {string} company
 * @returns {{ jobs: any[], rawCount: number }}
 */
export function parseBitePage(json, board, company) {
  const rows = json && Array.isArray(json.jobPostings) ? json.jobPostings : null;
  if (!rows) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`bite: unexpected response for ${company} — expected jobPostings[], got: [${got}]`);
  }
  const jobs = [];
  for (const p of rows) {
    if (!p || typeof p !== 'object') continue;
    const title = str(p.title);
    const id = coerceId(p.id);
    let url = '';
    try {
      const u = new URL(str(p.url));
      if (u.protocol === 'https:' && !u.username && !u.password) url = u.href;
    } catch { /* fall back to the platform's own posting page */ }
    if (!url && id) {
      const seg = safeEncodeURIComponent(id);
      if (seg) url = `https://jobs.b-ite.com/jobposting/${seg}`;
    }
    if (!title || !url) continue;
    const a = p.address && typeof p.address === 'object' ? p.address : {};
    const place = [str(a.city) || str(p.jobSite), str(a.country).toUpperCase()].filter(Boolean).join(', ');
    const postedAt = toEpochMs(p.startsOn) ?? toEpochMs(p.activatedOn) ?? toEpochMs(p.createdOn);
    const type = Array.isArray(p.employmentType) ? p.employmentType.join(' ') : p.employmentType;
    jobs.push({
      title,
      url,
      company,
      location: place,
      ...(place ? { locations: [place] } : {}),
      ...(postedAt !== undefined ? { postedAt } : {}),
      ...(str(p.locale) ? { language: str(p.locale) } : {}),
      ...employmentTypeField(type),
      ...(id && id === String(p.id)
        ? { listingIdentity: { ats_provider: 'bite', board_slug: `${board.customer}:${board.listing}`, posting_id: id } }
        : {}),
    });
  }
  return { jobs, rawCount: rows.length };
}

/** @type {Provider} */
export default {
  id: 'bite',

  detect(entry) {
    const board = resolveListing(entry);
    return board ? { url: `https://${ASSET_HOST}/${board.customer}/jobs-api/${board.listing}.min.js` } : null;
  },

  async fetch(entry, ctx) {
    const board = resolveListing(entry);
    if (!board) throw new Error(`bite: cannot derive a <customer>/<listing> for ${entry?.name}`);
    const ctxMax = Number(ctx?.maxPages);
    const probing = Number.isInteger(ctxMax) && ctxMax > 0;
    const entryPages = resolveMaxPages(entry);
    const pages = Math.min(entryPages, probing ? ctxMax : Infinity);

    // One-shot bootstrap (not a results page): the listing definition's public key.
    const def = await fetchTextWithRetry(
      ctx,
      `https://${ASSET_HOST}/${encodeURIComponent(board.customer)}/jobs-api/${encodeURIComponent(board.listing)}.min.js`,
      { redirect: 'error', headers: { accept: '*/*' } },
    );
    const key = extractBiteKey(def);
    if (!key) throw new Error(`bite: no API key in the listing definition of ${board.customer}:${board.listing}`);

    const jobs = [];
    const seen = new Set();
    /** @type {'complete' | 'cap' | 'fetch-error'} */
    let stop = 'complete';
    for (let page = 0; page < pages; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, API_URL, {
          method: 'POST',
          redirect: 'error',
          // The API answers 406 unless the charset is spelled exactly like this.
          headers: { 'content-type': 'application/json;charset=utf-8', accept: 'application/json' },
          body: JSON.stringify({ key, filter: {}, limit: PAGE_SIZE, offset: page * PAGE_SIZE }),
        });
      } catch (err) {
        if (page === 0 || probing) throw err;
        console.warn(`bite: ${entry.name} stopped at page ${page + 1}: ${/** @type {any} */ (err)?.message}`);
        stop = 'fetch-error';
        break;
      }
      const { jobs: rows, rawCount } = parseBitePage(json, board, entry.name);
      for (const job of rows) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      if (rawCount < PAGE_SIZE) break;
      if (page === pages - 1 && entryPages <= (probing ? ctxMax : Infinity)) stop = 'cap';
    }
    if (stop === 'cap') {
      console.warn(`bite: ${entry.name} stopped at the page ceiling (${entryPages}); raise max_pages on this entry`);
      return markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    if (stop === 'fetch-error') return markTruncated(jobs, 'fetch-error', { fetched: jobs.length });
    return jobs;
  },
};
