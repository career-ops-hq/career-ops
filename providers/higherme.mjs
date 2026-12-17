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
// The walk ends only on proof the brand's board is done (providers/_paginate.mjs):
// a short or empty page, or a page of ids already seen. `meta.total` only sizes
// nothing here (no parallel fetch); `meta.last_page` is not an end rule either,
// since a reported count can understate the board. An entry `max_pages` is an
// explicit sample, reported as a partial read.
//
// Detection: `https://app.higherme.com/careers/<brand>`. The host is a fixed
// literal, so no allowlist is needed beyond parsing the brand out of the URL.

import { decodeEntities } from './_html-entities.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { coerceId } from './_ids.mjs';
import { fetchJsonWithRetry } from './_http.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const API = 'https://api.higherme.com/classic/jobs';
const PAGE_SIZE = 100;
const INTER_PAGE_DELAY_MS = 250;
const BRAND_RE = /^[a-z0-9][a-z0-9_-]*$/i;

/** @param {any} entry @returns {string | null} the brand id, or null */
function resolveBrand(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const raw = typeof entry.api === 'string' && entry.api.trim() ? entry.api : entry.careers_url;
  if (typeof raw !== 'string') return null;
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
    const company = entry.name || brand;

    /** @param {number} page */
    const fetchPage = async (page) => {
      const q = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE), includes: 'location,location.brand' });
      q.set('filters[brand.id]', brand);
      const json = await fetchJsonWithRetry(ctx, `${API}?${q}`, { redirect: 'error' });
      const parsed = parseHigherMePage(json, brand, company);
      const total = Number(json.meta.total);
      return {
        // Progress counts every row the API returned, including unpublished or
        // hidden ones the parser skips, so a page of skipped rows is not the end.
        rows: json.data,
        items: parsed.jobs,
        // The pager's own end: a short page, or this page is `meta.last_page`.
        // The API refuses a page past last_page (HTTP 403), so asking for it
        // after a full last page would turn a complete read into a failed one.
        next: parsed.rawCount < PAGE_SIZE || (Number.isInteger(parsed.lastPage) && page >= parsed.lastPage) ? null : page + 1,
        ...(Number.isFinite(total) ? { total } : {}),
      };
    };

    // A failed later page keeps the pages already read, reported partial
    // (fetch-error); a health probe or a first page rethrows (_paginate.mjs).
    const walk = await paginate(ctx, entry, {
      start: 1, fetchPage, idOf: (job) => job.url, rowId: (row) => row?.id, delayMs: INTER_PAGE_DELAY_MS,
    });
    return reportWalks(walk.items, 'higherme', company, [walk.truncated]);
  },
};
