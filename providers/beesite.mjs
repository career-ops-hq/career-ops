// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { markTruncated } from '../lib/board-truncation.mjs';

// beesite (milch & zucker GJB) provider — the search backend behind branded
// portals like jobs.mercedes-benz.com. The SPA calls a public, no-auth JSON
// endpoint on the tenant's *.app.beesite.de host:
//
//   GET {origin}/search?data={URL-encoded JSON}
//   data = {"LanguageCode":"EN",
//           "SearchParameters":{"FirstItem":1,"CountItem":100,
//             "Sort":[{"Criterion":"PublicationStartDate","Direction":"DESC"}],
//             "MatchedObjectDescriptor":[…field list…]},
//           "SearchCriteria":[…optional facet filters…]}
//   → {"SearchResult":{"SearchResultCount":N,"SearchResultCountAll":TOTAL,
//        "SearchResultItems":[{"MatchedObjectId":"200325",
//          "MatchedObjectDescriptor":{"PositionID":"mer0003yhd",
//            "PositionTitle":…,"PositionURI":"https://jobs.mercedes-benz.com/…",
//            "PositionLocation":[{"CityName":"Bremen"}],
//            "PublicationStartDate":"2026-07-04"}}]}}
//
// PositionURI is the BRANDED job page (jobs.mercedes-benz.com/…), so listings
// link straight to the public posting. FirstItem is 1-based; requesting past
// the end returns an empty item list. We sort newest-first so a bounded walk
// (max_pages / MAX_JOBS) keeps the most recent postings.
//
// Facet criteria use tenant-internal numeric term codes (Mercedes: country
// 329 = Germany, discoverable via MatchedObjectDescriptor "Facet:…" queries).
// A portals.yml entry can pin them via:
//   beesite:
//     searchCriteria:
//       - { CriterionName: PositionLocation.Country, CriterionValue: [329] }

// Titles arrive HTML-escaped, so the tag strip below is not enough on its own:
// an undecoded "R&amp;D Engineer" fails the user's own title_filter positive
// "r&d" and is silently dropped, and a negative like "sales & marketing" never
// vetoes "Sales &amp; Marketing Lead". Shared decoder, same as softgarden and
// radancy (#2487, #2921).
import { decodeEntities } from './_html-entities.mjs';
import { sleep } from './_http.mjs';

const PAGE_SIZE = 100; // verified: the endpoint happily serves 100+/page
const MAX_PAGES = 40; // safety cap on request count (40*100 = 4000 postings)
const MAX_JOBS = 1000; // cap total postings pulled (newest-first sort)
const PAGE_DELAY_MS = 150; // polite pacing between page requests

const DESCRIPTOR = [
  'PositionID',
  'PositionTitle',
  'PositionURI',
  'PositionLocation.CityName',
  'PublicationStartDate',
];

/** @param {import('./_types.js').PortalEntry} entry */
export function resolveConfig(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const raw = entry.api || entry.careers_url || '';
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return null;
  const host = u.hostname.replace(/\.$/, '').toLowerCase();
  if (host !== 'beesite.de' && !host.endsWith('.beesite.de')) return null;
  // Only the validated hostname is kept: the input's scheme and port never
  // choose the service the search is sent to.
  const origin = `https://${host}`;
  const cfgBlock = entry.beesite && typeof entry.beesite === 'object' ? entry.beesite : {};
  return {
    searchApi: `${origin}/search`,
    languageCode: typeof cfgBlock.languageCode === 'string' ? cfgBlock.languageCode : 'EN',
    searchCriteria: Array.isArray(cfgBlock.searchCriteria) ? cfgBlock.searchCriteria : [],
  };
}

/** Build the ?data= payload for one page. @param {any} cfg @param {number} firstItem */
export function buildSearchUrl(cfg, firstItem) {
  const data = {
    LanguageCode: cfg.languageCode,
    SearchParameters: {
      FirstItem: firstItem,
      CountItem: PAGE_SIZE,
      Sort: [{ Criterion: 'PublicationStartDate', Direction: 'DESC' }],
      MatchedObjectDescriptor: DESCRIPTOR,
    },
    SearchCriteria: cfg.searchCriteria,
  };
  return `${cfg.searchApi}?data=${encodeURIComponent(JSON.stringify(data))}`;
}

// "2026-07-04" → epoch ms (UTC for determinism).
/** @param {unknown} raw @returns {number | undefined} */
export function parseBeesiteDate(raw) {
  const m = typeof raw === 'string' ? raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
  if (!m) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const ms = Date.UTC(year, month - 1, day);
  // Date.UTC rolls an impossible day forward (2026-02-31 becomes 3 March), so
  // require the calendar day to survive the round trip.
  const d = new Date(ms);
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? ms : undefined;
}

/**
 * Map one search response to raw {id, title, url, location, postedAt} records.
 * @param {any} json
 * `rawCount` is the number of items the source returned, before rows are rejected.
 * @returns {{total: number|null, rawCount: number, rows: Array<{id:string,title:string,url:string,location:string,postedAt?:number}>}}
 */
export function parseSearchResult(json) {
  const sr = json?.SearchResult;
  const total = typeof sr?.SearchResultCountAll === 'number' ? sr.SearchResultCountAll : null;
  const items = Array.isArray(sr?.SearchResultItems) ? sr.SearchResultItems : [];
  const rows = [];
  for (const item of items) {
    const d = item?.MatchedObjectDescriptor;
    if (!d) continue;
    const id = item.MatchedObjectId != null ? String(item.MatchedObjectId) : String(d.PositionID || '');
    const title = decodeEntities(String(d.PositionTitle || '').replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
    const rawUrl = String(d.PositionURI || '').trim();
    if (!id || !title || !rawUrl) continue;
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      continue;
    }
    if ((parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') || parsedUrl.username || parsedUrl.password) continue;
    // Store the validated, absolute form, not the raw string.
    const url = parsedUrl.href;
    const locs = Array.isArray(d.PositionLocation) ? d.PositionLocation : [];
    const cities = [];
    for (const l of locs) {
      const c = String(l?.CityName || '').trim();
      if (c && !cities.includes(c)) cities.push(c);
    }
    rows.push({
      id,
      title,
      url,
      location: cities.join(' / '),
      postedAt: parseBeesiteDate(d.PublicationStartDate),
    });
  }
  return { total, rows, rawCount: items.length };
}

/** Resolve the page cap: positive integer `max_pages`, else default. */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES);
  return MAX_PAGES;
}

/** @type {Provider} */
export default {
  id: 'beesite',

  detect(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const url = entry.api || entry.careers_url || '';
    if (typeof url !== 'string') return null;
    return resolveConfig({ api: url }) ? { url } : null;
  },

  async fetch(entry, ctx) {
    const cfg = resolveConfig(entry);
    if (!cfg) throw new Error(`beesite: cannot resolve search host for ${entry?.name || 'beesite'}`);

    const probeMax = Number(ctx?.maxPages) > 0 ? Math.max(1, Math.floor(Number(ctx.maxPages))) : MAX_PAGES;
    const maxPages = Math.min(resolveMaxPages(entry), probeMax);
    const jobs = [];
    const seen = new Set();
    let total = null;
    // A walk that ends at a cap instead of at the end of the results is a short
    // read; the response already said how many postings the board has.
    let atCap = maxPages > 0;

    for (let page = 0; page < maxPages; page++) {
      if (page > 0) await sleep(PAGE_DELAY_MS, ctx);
      const json = await ctx.fetchJson(buildSearchUrl(cfg, page * PAGE_SIZE + 1), {
        redirect: 'error',
        headers: { accept: 'application/json' },
      });
      const { total: pageTotal, rows, rawCount } = parseSearchResult(json);
      if (total === null) total = pageTotal;
      if (rawCount === 0) { atCap = false; break; } // past the last page

      let fresh = 0;
      for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        fresh++;
        const job = { title: row.title, url: row.url, company: entry.name, location: row.location };
        if (typeof row.postedAt === 'number') job.postedAt = row.postedAt;
        jobs.push(job);
        if (jobs.length >= MAX_JOBS) break;
      }
      // Server ignored FirstItem (or we've looped). A page whose rows were all
      // rejected is not that: the next page may hold valid ones.
      if (fresh === 0 && rows.length > 0) { atCap = false; break; }
      if (jobs.length >= MAX_JOBS) break;
      if (total !== null && (page + 1) * PAGE_SIZE >= total) { atCap = false; break; }
    }
    // A board whose own count is no larger than what was read was read whole,
    // even when the walk stopped at MAX_JOBS on its last posting: 1,000
    // postings and a 1,000-posting cap is a complete read, not a short one.
    const unread = total === null || jobs.length < total;
    // A probe (verify-portals passes maxPages) reads one page on purpose.
    if (atCap && unread && !(Number(ctx?.maxPages) > 0)) {
      return markTruncated(jobs, jobs.length >= MAX_JOBS ? 'job-cap' : 'page-cap', { fetched: jobs.length });
    }
    return jobs;
  },
};
