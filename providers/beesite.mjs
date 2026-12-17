// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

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
// the end returns an empty item list. The walk goes until the board proves its
// end (providers/_paginate.mjs): a short or empty page, or a page of ids
// already seen (the server ignored FirstItem). There is no page or job cap, and
// SearchResultCountAll is not trusted as the end. Results are sorted
// newest-first, so an explicit entry max_pages / max_jobs sample (reported as
// a partial read) keeps the most recent postings.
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
import { paginate, reportWalks, scalarId } from './_paginate.mjs';

const PAGE_SIZE = 100; // verified: the endpoint happily serves 100+/page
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
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const ms = Date.UTC(Number(m[1]), month - 1, day);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * Map one search response to raw {id, title, url, location, postedAt} records.
 * @param {any} json
 * `raw` is every item the source returned, before rows are rejected (null when
 * the response has no SearchResultItems list: a failed page, not an empty one);
 * `rawCount` is its length.
 * @returns {{total: number|null, rawCount: number, raw: unknown[] | null, rows: Array<{id:string,title:string,url:string,location:string,postedAt?:number}>}}
 */
export function parseSearchResult(json) {
  const sr = json?.SearchResult;
  const total = typeof sr?.SearchResultCountAll === 'number' ? sr.SearchResultCountAll : null;
  const raw = Array.isArray(sr?.SearchResultItems) ? sr.SearchResultItems : null;
  const rows = [];
  for (const item of raw ?? []) {
    const d = item?.MatchedObjectDescriptor;
    // Only a string or number is an id; a malformed one drops the row, never throws.
    const id = rawItemId(item) ?? '';
    if (!d) continue;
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
  return { total, rows, raw, rawCount: raw?.length ?? 0 };
}

/** An item's source id (MatchedObjectId, else its PositionID), or null. @param {any} item */
const rawItemId = (item) => scalarId(item?.MatchedObjectId) ?? scalarId(item?.MatchedObjectDescriptor?.PositionID);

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

    // A first-page failure throws; a later one keeps what was read, reported
    // partial (providers/_paginate.mjs).
    const walk = await paginate(ctx, entry, {
      start: 1,
      idOf: (row) => row.id,
      rowId: rawItemId,
      delayMs: PAGE_DELAY_MS,
      fetchPage: async (firstItem) => {
        const json = await ctx.fetchJson(buildSearchUrl(cfg, firstItem), {
          redirect: 'error',
          headers: { accept: 'application/json' },
        });
        const { total, rows, raw, rawCount } = parseSearchResult(json);
        return {
          rows: raw,
          items: rows,
          next: rawCount < PAGE_SIZE ? null : firstItem + rawCount,
          ...(total !== null ? { total } : {}),
        };
      },
    });
    const jobs = walk.items.map((row) => {
      const job = { title: row.title, url: row.url, company: entry.name, location: row.location };
      if (typeof row.postedAt === 'number') job.postedAt = row.postedAt;
      return job;
    });
    return reportWalks(jobs, 'beesite', entry.name, [walk.truncated]);
  },
};
