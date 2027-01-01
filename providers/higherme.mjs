// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// HigherMe provider (→ tracked_companies:). HigherMe hosts hourly-hiring
// career pages at `https://app.higherme.com/careers/<brand>`; the page reads
// its postings from a public, no-auth JSON API that serves every HigherMe
// brand and filters by brand id:
//
//   GET https://api.higherme.com/classic/jobs
//         ?page=N&limit=100&includes=location,location.brand&filters[brand.id]=<brand>
//   → { data: [{ id, attributes: { title, status, hide_job_from_search_engines, ... },
//                relations: { location: { attributes: { city, state: {name}, country: {name} } } } }],
//       meta: { current_page, last_page, total } }
//
// The unfiltered endpoint lists every brand's jobs, so the provider always
// sends the brand filter taken from the entry; it never walks the whole API.
// `attributes.summary` is an HTML teaser, not a full description, so no
// `description` is set. A posting marked `hide_job_from_search_engines` is
// skipped, as is anything whose `status` is not `published`.
//
// Detection: `https://app.higherme.com/careers/<brand>`. The host is a fixed
// literal, so no allowlist is needed beyond parsing the brand out of the URL.

import { decodeEntities } from './_html-entities.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { coerceId } from './_ids.mjs';
import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const API = 'https://api.higherme.com/classic/jobs';
const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 20;
const MAX_PAGES_CAP = 200;
const INTER_PAGE_DELAY_MS = 250;
const BRAND_RE = /^[a-z0-9][a-z0-9_-]*$/i;

/** @param {unknown} raw @returns {string | null} the brand id in one candidate URL, or null */
function brandFromUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  if (parsed.hostname.replace(/\.$/, '').toLowerCase() !== 'app.higherme.com') return null;
  const m = parsed.pathname.match(/^\/careers\/([^/]+)\/?/i);
  if (!m) return null;
  let brand;
  try {
    brand = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  return BRAND_RE.test(brand) ? brand : null;
}

function resolveBrand(entry) {
  if (!entry || typeof entry !== 'object') return null;
  for (const raw of [entry.api, entry.careers_url]) {
    const brand = brandFromUrl(raw);
    if (brand) return brand;
  }
  return null;
}

/** @param {any} v */
function text(v) {
  return typeof v === 'string' ? decodeEntities(v).replace(/\s+/g, ' ').trim() : '';
}

/**
 * Normalize one API page. Exported for unit tests.
 * @param {any} json
 * @param {string} brand
 * @param {string} company
 */
export function parseHigherMePage(json, brand, company) {
  const rows = json && typeof json === 'object' && !Array.isArray(json) ? json.data : null;
  if (!Array.isArray(rows) || !json.meta || typeof json.meta !== 'object') {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`higherme: unexpected response for ${company} — expected { data: [], meta: {} }, got: [${got}]`);
  }
  const jobs = [];
  for (const row of rows) {
    const attrs = row?.attributes;
    if (!attrs || attrs.status !== 'published' || attrs.hide_job_from_search_engines === true) continue;
    const id = coerceId(row.id);
    const seg = id ? safeEncodeURIComponent(id) : null;
    const title = text(attrs.title);
    if (!id || !seg || !title) continue;
    const loc = row.relations?.location?.attributes ?? {};
    const location = [loc.city, loc.state?.name, loc.country?.name].map(text).filter(Boolean).join(', ');
    jobs.push({
      title,
      url: `https://app.higherme.com/jobs/${seg}`,
      company,
      location,
      // The payload's own id, never trimmed: a padded id keeps the posting but gets no identity.
      ...(id === String(row.id) && !/\p{Cc}/u.test(id) ? { listingIdentity: { ats_provider: 'higherme', board_slug: brand, posting_id: id } } : {}),
    });
  }
  return { jobs, rawCount: rows.length, lastPage: Number(json.meta.last_page) };
}

/** @type {Provider} */
export default {
  id: 'higherme',

  detect(entry) {
    const brand = resolveBrand(entry);
    if (!brand) return null;
    const seg = encodeURIComponent(brand);
    return { url: `https://app.higherme.com/careers/${seg}` };
  },

  async fetch(entry, ctx) {
    const brand = resolveBrand(entry);
    if (!brand) throw new Error(`higherme: cannot derive brand id for ${entry?.name} — use https://app.higherme.com/careers/<brand>`);
    const entryMax = Number.isInteger(entry?.max_pages) && entry.max_pages > 0 ? Math.min(entry.max_pages, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
    const probeMax = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const maxPages = Math.min(entryMax, probeMax);
    const company = entry.name || brand;

    const jobs = [];
    const seen = new Set();
    let stop = 'complete';
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const q = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE), includes: 'location,location.brand' });
      q.set('filters[brand.id]', brand);
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, `${API}?${q}`, { redirect: 'error' });
      } catch (err) {
        if (page === 1 || Number.isInteger(ctx?.maxPages)) throw err;
        console.warn(`higherme: ${company}: page ${page} failed (${err?.message}); keeping ${jobs.length} postings`);
        stop = 'fetch-error';
        break;
      }
      const parsed = parseHigherMePage(json, brand, company);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      // A short page ends the walk; the source's own page count only bounds it further.
      const more = parsed.rawCount >= PAGE_SIZE && (!Number.isFinite(parsed.lastPage) || page < parsed.lastPage);
      if (!more) break;
      if (page === maxPages && entryMax <= probeMax) stop = 'cap';
    }
    if (stop === 'cap') {
      console.warn(`higherme: ${company}: stopped at ${maxPages} pages; raise max_pages on this entry`);
    }
    if (stop !== 'complete') markTruncated(jobs, stop === 'cap' ? 'page-cap' : 'fetch-error', { fetched: jobs.length });
    return jobs;
  },
};
