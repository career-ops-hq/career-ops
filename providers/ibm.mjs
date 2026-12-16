// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// IBM careers provider — POSTs to IBM's careers search API (Elasticsearch-style;
// the same endpoint the ibm.com/careers/search UI calls). One endpoint serves
// every locale, so results are language-agnostic (lang: "zz").
//
// Configure via a `job_boards` (or `tracked_companies`) entry with `provider: ibm`
// and an optional `ibm:` block of facet filters:
//
//   - name: IBM Germany — SWE & Data
//     provider: ibm
//     ibm:
//       country: Germany                                   # field_keyword_05
//       categories: ["Software Engineering", "Data & Analytics"]  # field_keyword_08
//     enabled: true
//
// Omit `country` / `categories` to widen the search. Paginates via `from` with
// providers/_paginate.mjs: the walk ends only on the board's own end (a short
// or empty page, or a page of already-seen ids), never on a page count. An
// entry's `max_pages` / `max_jobs` is an explicit sample, reported as partial.
//
// Sort. The UI's order (_score, then pageviews) is not a total order: with an
// empty query every _score ties and many postings share a pageviews count, so
// pages overlapped and others were never served (2026-12-15, United States:
// 20 pages gave 600 rows but 506 distinct postings of 1,363). `_id` is unique,
// so sorting on it alone serves each posting exactly once.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { hasWholeWord as containsWholeWord } from './_country.mjs';
import { parseDate } from '../lib/parse-date.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const API_URL = 'https://www-api.ibm.com/search/api/v2';
const PAGE_SIZE = 30;
const PAGE_DELAY_MS = 200;
/** A total order (every _id is unique), so `from` paging neither repeats nor skips. */
export const SORT = [{ _id: 'asc' }];

/**
 * Builds the Elasticsearch post_filter from the entry's `ibm:` config.
 * @param {{ country?: string, categories?: string[] }} cfg
 */
export function buildPostFilter(cfg) {
  const must = [];
  // Sanitize operator config: keep only non-empty trimmed strings so a stray/
  // mistyped entry can't inject empty or non-string filter terms.
  const categories = Array.isArray(cfg.categories)
    ? cfg.categories.filter(c => typeof c === 'string' && c.trim()).map(c => c.trim())
    : [];
  if (categories.length) {
    must.push({ bool: { should: categories.map(c => ({ term: { field_keyword_08: c } })) } });
  }
  const country = typeof cfg.country === 'string' ? cfg.country.trim() : '';
  if (country) must.push({ term: { field_keyword_05: country } });
  return { bool: { must } };
}

/**
 * Epoch ms (UTC midnight) for `dcdate`, or undefined when absent or not a real
 * YYYY-MM-DD calendar day. parseDate round-trips the date, so an impossible one
 * like 2026-02-30 is rejected instead of rolling over to 2 March.
 * @param {unknown} value
 */
function toEpochMs(value) {
  if (typeof value !== 'string') return undefined;
  const date = parseDate(value);
  return date ? date.getTime() : undefined;
}

/**
 * Normalizes one page of the IBM careers API response into job entries.
 * Throws if the response doesn't carry the expected `hits.hits[]` shape, so a
 * silent endpoint change surfaces as a hard error instead of empty results.
 * @param {any} json - A single API response page.
 * @returns {Array<{title: string, url: string, company: string, location: string, postedAt?: number}>}
 */
export function parseIbmResponse(json) {
  const hits = json && json.hits && Array.isArray(json.hits.hits) ? json.hits.hits : null;
  if (!hits) {
    throw new Error(`ibm: unexpected API response — expected hits.hits[], got keys: [${json ? Object.keys(json).join(', ') : 'null'}]`);
  }

  const out = [];
  for (const h of hits) {
    const s = (h && h._source) || {};
    if (typeof s.title !== 'string' || s.title.trim() === '') continue;
    if (typeof s.url !== 'string' || !/^https?:\/\//i.test(s.url.trim())) continue;
    const city = typeof s.field_keyword_19 === 'string' ? s.field_keyword_19.trim() : '';
    const mode = typeof s.field_keyword_17 === 'string' ? s.field_keyword_17.trim() : '';
    const country = typeof s.field_keyword_05 === 'string' ? s.field_keyword_05.trim() : '';
    // "Multiple Cities" names no country, so a country-based location filter
    // rejected every such posting. Add the country IBM files the job under,
    // unless the city already names one ("London, GB", "Berlin, Germany").
    const namesCountry = /,\s*[A-Z]{2}$/.test(city) || containsWholeWord(city, country);
    const loc = country && !namesCountry ? [city, country].filter(Boolean).join(', ') : city;
    /** @type {{title: string, url: string, company: string, location: string, postedAt?: number}} */
    const job = {
      title: s.title.trim(),
      url: s.url.trim(),
      company: 'IBM',
      location: [loc, mode].filter(Boolean).join(' · '),
    };
    // `dcdate` is the only date the API lets a caller request; it tracks the
    // job ids (newer id, later date), so it reads as the posting date.
    const postedAt = toEpochMs(s.dcdate);
    if (postedAt !== undefined) job.postedAt = postedAt;
    out.push(job);
  }
  return out;
}

/** @type {Provider} */
export default {
  id: 'ibm',

  /**
   * Fetches and normalizes postings from IBM's careers search API.
   * @param {{ name?: string, max_pages?: number, ibm?: { country?: string, categories?: string[] } }} entry
   * @param {{ fetchJson: (url: string, opts?: object) => Promise<any>, maxPages?: number, sleep?: (ms: number) => Promise<void> }} ctx
   * @returns {Promise<Array<{title: string, url: string, company: string, location: string}>>}
   */
  async fetch(entry, ctx) {
    const postFilter = buildPostFilter(entry.ibm || {});
    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;

    /** @param {number} from */
    const fetchPage = async (from) => {
      if (from > 0) await sleep(PAGE_DELAY_MS, ctx);
      const body = {
        appId: 'careers',
        scopes: ['careers2'],
        query: { bool: { must: [] } },
        post_filter: postFilter,
        size: PAGE_SIZE,
        from,
        sort: SORT,
        lang: 'zz',
        localeSelector: {},
        sm: { query: '', lang: 'zz' },
        _source: ['_id', 'title', 'url', 'description', 'language', 'dcdate',
          'field_keyword_05', 'field_keyword_08', 'field_keyword_17',
          'field_keyword_18', 'field_keyword_19'],
      };
      // redirect:'error' prevents SSRF via server-side redirects
      const json = await fetchJsonWithRetry(ctx, API_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
      });
      const items = parseIbmResponse(json);
      const hits = json.hits.hits;
      // Progress is judged on every row served, not only the kept ones, so a
      // page of malformed rows is not mistaken for a repeat.
      const ids = hits.map((h, i) => String(h?._id ?? h?._source?.url ?? `${from + i}`));
      const t = json.hits.total;
      const total = Number.isInteger(t) ? t : Number.isInteger(t?.value) && t.relation === 'eq' ? t.value : null;
      return { items, ids, total, next: hits.length < PAGE_SIZE ? null : from + hits.length };
    };

    // A failed first page is a broken board, not an empty one, and a probe needs
    // the rejection unwrapped (ProbePageBudgetReached). Past page one in a real
    // scan, keep what was collected and report the board partial (fetch-error).
    const walk = await paginate(ctx, entry, { start: 0, fetchPage, idOf: (job) => job.url, onError: 'partial' });
    if (walk.error !== undefined && probing) throw walk.error;
    if (walk.error !== undefined) console.error(`⚠️  ibm: ${entry.name} page ${walk.pages + 1} failed: ${/** @type {any} */ (walk.error)?.message ?? walk.error}`);
    return reportWalks(walk.items, 'ibm', entry.name, [walk.truncated]);
  },
};
