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
// The POST is what the career page itself sends to read its list. The walk
// goes until the board proves its end (providers/_paginate.mjs): a short or
// empty page, or a page of ids already seen. There is no page cap; `hits` is
// not trusted as the end. Postings
// live at `https://harri.com/<slug>/job/<id>`. The list carries no job text,
// so no `description` is set.
//
// Detection: `https://harri.com/<slug>` (and `www.harri.com`); reserved
// first path segments of the marketplace (`jobs`, `search`, ...) are not
// claimed. The gateway host is a fixed literal.

import { safeEncodeURIComponent } from './_safe-url.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { coerceId } from './_ids.mjs';
import { fetchJsonWithRetry } from './_http.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const GATEWAY = 'https://gateway.harri.com/core/api/v1';
const PAGE_SIZE = 100;
const INTER_PAGE_DELAY_MS = 250;
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._~-]*$/;
const RESERVED = /^(?:job|jobs|search|login|signup|about|careers|api|static|app|www|employee-records)$/i;

/** @param {any} entry @returns {string | null} the brand slug as configured, or null */
function resolveSlug(entry) {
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
  // `rows`: every row the source returned, kept or not, so a dropped row still
  // counts as progress for the walk's "page of only seen ids" rule.
  return { jobs, rows: data.results, rawCount: data.results.length, hits: Number(data.hits) };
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
    const company = entry.name || slug;

    const profile = /** @type {any} */ (await fetchJsonWithRetry(ctx, `${GATEWAY}/profile/slug/${encodeURIComponent(slug)}`, { redirect: 'error' }));
    const brand = profile?.data;
    if (!brand || typeof brand !== 'object' || brand.type !== 'brand' || brand.is_archived || !Number.isInteger(brand.id)) {
      throw new Error(`harri: "${slug}" is not a live brand page for ${company}`);
    }

    // A first-page failure (and any failure under a health probe, which reads
    // one page) propagates unwrapped: there is no partial board to keep.
    const walk = await paginate(ctx, entry, {
      start: 0,
      idOf: (job) => job.url,
      // A row with no usable id is keyed by the walker's full-row fingerprint,
      // never a truncated prefix: two rows that differ anywhere are distinct.
      rowId: (/** @type {any} */ row) => coerceId(row?.id),
      delayMs: INTER_PAGE_DELAY_MS,
      fetchPage: async (start) => {
        const json = await fetchJsonWithRetry(ctx, `${GATEWAY}/harri_search/search_jobs`, {
          redirect: 'error',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ start, size: PAGE_SIZE, source: 'web', brand_level_ids: [brand.id], sort: ['publish_date'], sort_type: 'desc', flow: 'CAREER_PORTAL' }),
        });
        const parsed = parseHarriPage(json, slug, company);
        // A short page ends the walk, counted on rows the source returned (a
        // malformed row it returned still counts as progress via `rows`).
        return {
          rows: parsed.rows,
          items: parsed.jobs,
          next: parsed.rawCount < PAGE_SIZE ? null : start + parsed.rawCount,
          ...(Number.isFinite(parsed.hits) ? { total: parsed.hits } : {}),
        };
      },
    });
    if (walk.error && walk.truncated?.reason === 'fetch-error') console.warn(`harri: ${company}: a page failed (${/** @type {any} */ (walk.error)?.message}); keeping ${walk.items.length} postings`);
    return reportWalks(walk.items, 'harri', entry.name, [walk.truncated]);
  },
};
