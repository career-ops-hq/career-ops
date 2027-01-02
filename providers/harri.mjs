// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Harri provider (→ tracked_companies:). Harri hosts hospitality career pages
// at `https://harri.com/<slug>`; the page reads its jobs from Harri's public
// gateway, in two steps:
//
//   GET  https://gateway.harri.com/core/api/v1/profile/slug/<slug>
//        → { data: { id, type: 'brand', is_archived, ... } }       (brand id)
//   POST https://gateway.harri.com/core/api/v1/harri_search/search_jobs
//        { start, size: 100, source: 'web', brand_level_ids: [<id>],
//          sort: ['publish_date'], sort_type: 'desc', flow: 'CAREER_PORTAL' }
//        → { data: { hits, results: [{ id, aliasPosition, position: { name },
//            brand: { name, slug }, locations: [{ city, state, country }],
//            publishTime }] } }
//
// The POST is what the career page itself sends to read its list. Postings
// live at `https://harri.com/<slug>/job/<id>`. The list carries no job text,
// so no `description` is set.
//
// Detection: `https://harri.com/<slug>` (and `www.harri.com`); reserved
// first path segments of the marketplace (`jobs`, `search`, ...) are not
// claimed. The gateway host is a fixed literal.

import { safeEncodeURIComponent } from './_safe-url.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { coerceId } from './_ids.mjs';
import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const GATEWAY = 'https://gateway.harri.com/core/api/v1';
const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 20;
const MAX_PAGES_CAP = 200;
const INTER_PAGE_DELAY_MS = 250;
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._~-]*$/;
const RESERVED = /^(?:job|jobs|search|login|signup|about|careers|api|static|app|www|employee-records)$/i;

/** @param {unknown} raw @returns {string | null} the brand slug in one candidate URL, or null */
function slugFromUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
  if (host !== 'harri.com' && host !== 'www.harri.com') return null;
  const seg = parsed.pathname.split('/')[1];
  let slug;
  try {
    slug = decodeURIComponent(seg || '');
  } catch {
    return null;
  }
  return SLUG_RE.test(slug) && !RESERVED.test(slug) ? slug : null;
}

function resolveSlug(entry) {
  if (!entry || typeof entry !== 'object') return null;
  for (const raw of [entry.api, entry.careers_url]) {
    const slug = slugFromUrl(raw);
    if (slug) return slug;
  }
  return null;
}

/** @param {any} v */
function clean(v) {
  return typeof v === 'string' ? decodeEntities(v).replace(/\s+/g, ' ').trim() : '';
}

/** @param {any} v */
function toEpochMs(v) {
  if (!v) return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
}

/**
 * Normalize one search page. Exported for unit tests.
 * @param {any} json
 * @param {string} slug
 * @param {string} company
 */
export function parseHarriPage(json, slug, company) {
  const data = json && typeof json === 'object' ? json.data : null;
  if (!data || typeof data !== 'object' || !Array.isArray(data.results)) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`harri: unexpected response for ${company} — expected { data: { results: [] } }, got: [${got}]`);
  }
  const jobs = [];
  const baseSlug = encodeURIComponent(slug);
  for (const row of data.results) {
    const id = coerceId(row?.id);
    const seg = id ? safeEncodeURIComponent(id) : null;
    const title = clean(row?.aliasPosition) || clean(row?.position?.name);
    if (!id || !seg || !title) continue;
    const places = [...new Set((Array.isArray(row.locations) ? row.locations : [])
      .map((l) => [l?.city, l?.state, l?.country].map(clean).filter(Boolean).join(', '))
      .filter(Boolean))];
    const job = {
      title,
      url: `https://harri.com/${baseSlug}/job/${seg}`,
      company: clean(row.brand?.name) || company,
      location: places.join(' | '),
      // The payload's own id, never trimmed: a padded id keeps the posting but gets no identity.
      ...(row.id !== undefined && id === String(row.id) && !/\p{Cc}/u.test(id) ? { listingIdentity: { ats_provider: 'harri', board_slug: slug, posting_id: id } } : {}),
    };
    const postedAt = toEpochMs(row.publishTime);
    if (postedAt !== undefined) job.postedAt = postedAt;
    jobs.push(job);
  }
  return { jobs, rawCount: data.results.length, hits: Number(data.hits) };
}

/** @type {Provider} */
export default {
  id: 'harri',

  detect(entry) {
    const slug = resolveSlug(entry);
    if (!slug) return null;
    const seg = encodeURIComponent(slug);
    return { url: `https://harri.com/${seg}` };
  },

  async fetch(entry, ctx) {
    const slug = resolveSlug(entry);
    if (!slug) throw new Error(`harri: cannot derive brand slug for ${entry?.name} — use https://harri.com/<slug>`);
    const entryMax = Number.isInteger(entry?.max_pages) && entry.max_pages > 0 ? Math.min(entry.max_pages, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
    const probeMax = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const maxPages = Math.min(entryMax, probeMax);
    const company = entry.name || slug;

    const profile = /** @type {any} */ (await fetchJsonWithRetry(ctx, `${GATEWAY}/profile/slug/${encodeURIComponent(slug)}`, { redirect: 'error' }));
    const brand = profile?.data;
    if (!brand || typeof brand !== 'object' || brand.type !== 'brand' || brand.is_archived || !Number.isInteger(brand.id)) {
      throw new Error(`harri: "${slug}" is not a live brand page for ${company}`);
    }

    const jobs = [];
    const seen = new Set();
    let stop = 'complete';
    for (let page = 0; page < maxPages; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const start = page * PAGE_SIZE;
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, `${GATEWAY}/harri_search/search_jobs`, {
          redirect: 'error',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ start, size: PAGE_SIZE, source: 'web', brand_level_ids: [brand.id], sort: ['publish_date'], sort_type: 'desc', flow: 'CAREER_PORTAL' }),
        });
      } catch (err) {
        if (page === 0 || Number.isInteger(ctx?.maxPages)) throw err;
        console.warn(`harri: ${company}: page ${page + 1} failed (${err?.message}); keeping ${jobs.length} postings`);
        stop = 'fetch-error';
        break;
      }
      const parsed = parseHarriPage(json, slug, company);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      // A short page ends the walk (counted on rows the source returned); the reported total only bounds it further.
      const more = parsed.rawCount >= PAGE_SIZE && (!Number.isFinite(parsed.hits) || start + parsed.rawCount < parsed.hits);
      if (!more) break;
      if (page === maxPages - 1 && entryMax <= probeMax) stop = 'cap';
    }
    if (stop === 'cap') console.warn(`harri: ${company}: stopped at ${maxPages} pages; raise max_pages on this entry`);
    if (stop !== 'complete') markTruncated(jobs, stop === 'cap' ? 'page-cap' : 'fetch-error', { fetched: jobs.length });
    return jobs;
  },
};
