// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { fetchJsonWithRetry } from './_http.mjs';
// Titles arrive HTML-escaped, so the tag strip below is not enough on its own:
// an undecoded "R&amp;D Engineer" fails the user's own title_filter positive
// "r&d" and is silently dropped, and a negative like "sales & marketing" never
// vetoes "Sales &amp; Marketing Lead". Shared decoder, same as softgarden and
// radancy (#2487, #2921).
import { decodeEntities } from './_html-entities.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

// Phenom People provider — the "CareerConnect" career sites many large
// enterprises run (branded domains like careers.exampleco.com). The search
// SPA talks to a public, no-auth JSON widget endpoint on the BRANDED host:
//
//   POST {origin}/widgets
//   Content-Type: application/json
//   {"lang":"en_global","country":"global","ddoKey":"refineSearch",
//    "pageName":"search-results","siteType":"external","jobs":true,"counts":true,
//    "from":0,"size":100,"keywords":"","selected_fields":{…facet filters…},
//    "all_fields":["category","country","city"], …}
//   → {"refineSearch":{"status":200,"totalHits":N,
//        "data":{"jobs":[{"jobId":"98098","title":…,"city":…,"state":…,
//          "country":…,"location":…,"postedDate":"…ISO…","applyUrl":…}]}}}
//
// `from` is a 0-based offset; `size` up to 100/page (verified). The public job
// page the SPA links to is {origin}/{urlPrefix}/job/{jobId}/{slug} — the slug is
// cosmetic (Phenom keys on jobId; a stub slug resolves the same posting), so we
// slugify the title. applyUrl points at the downstream ATS (tenant-specific,
// observed live) and is NOT the public listing, so we don't use it as the
// job URL.
//
// Facets use human-readable values here (unlike CSOD/beesite numeric codes):
// selected_fields:{"country":["Germany"]} narrows to the DACH set. A portals
// entry configures the tenant via a `phenom:` block:
//   phenom:
//     lang: en_global        # widget locale (default en_global)
//     country: global        # widget country scope (default global)
//     urlPrefix: global/en   # public job-page path prefix (default global/en)
//     selectedFields: { country: ["Germany"] }   # optional facet filter
//
// No auto-detection: every tenant we've found (Marsh McLennan, Baker Hughes,
// Omnicable, KCE, ...) permanently 301-redirects its legacy
// <tenant>.phenompeople.com host to its own branded domain, and this
// provider's fetch() uses `redirect: 'error'` (never follows a redirect), so
// even matching that legacy host would still fail to fetch. There is no
// known live tenant reachable via a phenompeople.com URL. Always wire a
// tenant with an explicit `provider: phenom` + `careers_url` pointed at its
// branded origin (the /widgets endpoint lives on that same origin, so no
// separate `api:` is needed).

const PAGE_SIZE = 100; // max the widget serves per page (verified)

// Pagination ends only on proof the board is done (providers/_paginate.mjs):
// an empty page, a page of ids already seen, or a short page. There is no page
// cap: a 20-page default (2,000 postings) silently cut every bigger tenant
// short. `totalHits` is reported context only, never an end.

const PAGE_DELAY_MS = 150; // polite pacing between page requests

/** @param {import('./_types.js').PortalEntry} entry */
export function resolveConfig(entry) {
  const raw = [entry?.api, entry?.careers_url].find((v) => typeof v === 'string' && v.trim());
  if (!raw) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password || u.port) return null;
  const block = entry?.phenom && typeof entry.phenom === 'object' ? entry.phenom : {};
  const urlPrefix = String(block.urlPrefix ?? '').trim().replace(/^\/+|\/+$/g, '') || 'global/en';
  const lang = typeof block.lang === 'string' && block.lang.trim() ? block.lang.trim() : 'en_global';
  const country = typeof block.country === 'string' && block.country.trim() ? block.country.trim() : 'global';
  return {
    origin: u.origin,
    widgetsApi: `${u.origin}/widgets`,
    lang,
    country,
    urlPrefix,
    selectedFields: block.selectedFields && typeof block.selectedFields === 'object' ? block.selectedFields : {},
  };
}

// Slugify a title the way Phenom builds the cosmetic job-page slug: keep
// alphanumerics, collapse every other run to a single hyphen, trim hyphens.
/** @param {string} title */
export function slugify(title) {
  return String(title)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip combining marks (ü→u, é→e)
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'job';
}

// Phenom postedDate is an ISO-8601 instant ("2026-05-07T18:25:30.000+0000").
/** @param {unknown} raw @returns {number | undefined} */
export function parsePhenomDate(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const ms = Date.parse(raw.trim());
  return Number.isFinite(ms) ? ms : undefined;
}

// The widget returns a flat "City, State, Country" via several fields; prefer
// the explicit `location`, else assemble from city/state/country. Strips markup
// and collapses whitespace.
/** @param {any} job @returns {string} */
export function jobLocation(job) {
  const direct = decodeEntities(String(job?.location || job?.cityStateCountry || job?.cityState || '').replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
  if (direct) return direct;
  const parts = [job?.city, job?.state, job?.country].map((p) => String(p || '').trim()).filter(Boolean);
  return [...new Set(parts)].join(', ');
}

/**
 * Map one refineSearch response to {total, rows}. A record without a jobId or a
 * title is skipped (no stable dedup key / no meaningful listing).
 * `rawCount` is how many records the source returned, kept or not.
 * @param {any} json @param {{origin:string, urlPrefix:string}} cfg
 */
export function parseRefineSearch(json, cfg) {
  const rs = json?.refineSearch;
  const total = Number.isFinite(rs?.totalHits) && rs.totalHits >= 0 ? rs.totalHits : null;
  const list = Array.isArray(rs?.data?.jobs) ? rs.data.jobs : [];
  const rows = [];
  for (const job of list) {
    if (!job || typeof job !== 'object') continue;
    const id = job.jobId != null ? String(job.jobId).trim() : '';
    const title = decodeEntities(String(job.title || '').replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
    if (!id || !title) continue;
    // A lone surrogate in id throws URIError out of encodeURIComponent and
    // aborts this loop; id is also the dedup key. Drop just this one.
    const encodedId = safeEncodeURIComponent(id);
    if (encodedId === null) continue;
    rows.push({
      id,
      title,
      url: `${cfg.origin}/${cfg.urlPrefix}/job/${encodedId}/${slugify(title)}`,
      location: jobLocation(job),
      postedAt: parsePhenomDate(job.postedDate || job.dateCreated),
    });
  }
  return { total, rows, rawCount: list.length };
}

/** @type {Provider} */
export default {
  id: 'phenom',

  async fetch(entry, ctx) {
    const cfg = resolveConfig(entry);
    if (!cfg) throw new Error(`phenom: cannot resolve origin for ${entry?.name}`);

    /** @param {number} from */
    const fetchPage = async (from) => {
      // Retries transient failures (429/5xx/timeout) with backoff before
      // giving up on the page. A first-page failure throws out of paginate():
      // a tenant whose very first page fails is broken, not empty.
      const json = await fetchJsonWithRetry(ctx, cfg.widgetsApi, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          lang: cfg.lang,
          deviceType: 'desktop',
          country: cfg.country,
          pageName: 'search-results',
          ddoKey: 'refineSearch',
          sortBy: '',
          subsearch: '',
          from,
          jobs: true,
          counts: true,
          all_fields: ['category', 'country', 'city'],
          size: PAGE_SIZE,
          clearAll: false,
          jdsource: 'facets',
          isSliderEnable: false,
          pageId: 'page10',
          siteType: 'external',
          keywords: '',
          global: cfg.country === 'global',
          selected_fields: cfg.selectedFields,
          locationData: {},
        }),
      });
      const { total, rows, rawCount } = parseRefineSearch(json, cfg);
      // The documented envelope is refineSearch.data.jobs[]: anything else (a
      // `{}` answered with HTTP 200, a changed widget) is a failed page, never
      // the board's end (rows: null).
      const list = Array.isArray(json?.refineSearch?.data?.jobs) ? json.refineSearch.data.jobs : null;
      return {
        // Progress follows the records the source returned, not the rows kept: a
        // full page whose rows were all dropped (blank jobId or title) must not
        // read as the end of the board.
        rows: list,
        items: rows,
        total,
        // A short source page is the end of the board, whatever the total claims.
        next: rawCount < PAGE_SIZE ? null : from + PAGE_SIZE,
      };
    };
    const walk = await paginate(ctx, entry, {
      start: 0, fetchPage, idOf: (row) => row.id,
      rowId: (/** @type {any} */ job) => (typeof job?.jobId === 'string' ? job.jobId.trim() : job?.jobId),
      delayMs: PAGE_DELAY_MS,
    });
    if (walk.error) {
      // A page failed after its retries: keep earlier pages and say so, so a
      // rate-limit/WAF block on page N is distinguishable from a board that
      // genuinely ends there.
      console.error(`⚠️  phenom: ${entry.name} page ${walk.pages + 1} failed (${walk.items.length}${walk.total !== null ? ` of ${walk.total}` : ''} jobs read): ${/** @type {any} */ (walk.error)?.message}`);
    }
    const jobs = walk.items.map((row) => {
      const job = { title: row.title, url: row.url, company: entry.name, location: row.location };
      if (typeof row.postedAt === 'number') job.postedAt = row.postedAt;
      return job;
    });
    return reportWalks(jobs, 'phenom', entry?.name, [walk.truncated]);
  },
};
