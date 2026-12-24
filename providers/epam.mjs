// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { fetchJsonWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { coerceId } from './_ids.mjs';
import { workplaceField } from './_workplace-type.mjs';
import { cachedLookup } from './_cached-lookup.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

// EPAM Systems provider — EPAM's own careers site (careers.epam.com). A single-company
// `tracked_companies:` adapter, like bolt.mjs and ibm.mjs. The site is a client-side app with
// no third-party ATS: its job list comes from a public, no-auth JSON search API on the same
// host, which this provider reads directly.
//
//   GET https://careers.epam.com/api/jobs/v2/search/careers-i18n
//       ?facets=country=<id>[,<id>…]    # optional; ids from /api/public/location/v1/countries
//       &lang=en,uk,de,…                # posting languages to include (English is always included)
//       &from=<offset>&size=50          # the API serves at most 50 rows per request
//
//   { data: { total, jobs: [{ uid, name, locale, seo: { url }, city: [...], country: [...],
//     vacancy_type, created_at, text, sd_requisition_id, … }], facets: {…} } }
//
// Without a `sortBy` the API orders the rows by posting key, which is unique, so offset pages
// neither repeat nor skip a posting. `text` is the whole job description in plain text and comes
// with the list, so `description` costs no extra request.
//
// The careers site picks the `lang` list per country page, and a language that is not in the
// list hides its postings. This provider always asks for every language EPAM posts in
// (LANGUAGES below), whatever the country.
//
// The site's own country pages (careers.epam.com/en/jobs/germany) use a slug the API does not
// know, and the countries endpoint and the search facets spell some country names differently,
// so the country filter is an ISO 3166-1 alpha-2 code, resolved to EPAM's country id through the
// countries endpoint and kept in ctx.idCache between scans.
//
// Config (portals.yml):
//   - name: EPAM Systems
//     careers_url: https://careers.epam.com/en/jobs/germany
//     provider: epam                 # required: careers.epam.com is a branded domain, never auto-detected
//     epam:
//       countries: [DE]              # optional ISO codes; omit for the whole worldwide board
//     max_pages: 3                   # optional, an explicit sample (50 postings/page); reported as a partial read
//     enabled: true

const ORIGIN = 'https://careers.epam.com';
const SEARCH_URL = `${ORIGIN}/api/jobs/v2/search/careers-i18n`;
const COUNTRIES_URL = `${ORIGIN}/api/public/location/v1/countries?expand=full`;
// Every language EPAM posts in: the locales a posting's own `i18n` block lists. A language
// missing here hides its postings; to check, compare `data.total` for this list with the total
// for a much longer list of language codes.
const LANGUAGES = ['en', 'uk', 'de', 'fr', 'nl', 'es', 'it', 'pt'];
const PAGE_SIZE = 50; // the API returns at most 50 rows, whatever `size` asks for
// No page cap: the walk (providers/_paginate.mjs) ends on the board's own proof — a short
// page, an empty page, or a page of postings already seen. `data.total` never ends it.
const PAGE_DELAY_MS = 200;
const ISO_CODE_RE = /^[A-Z]{2}$/;
const COUNTRY_ID_RE = /^\d+$/;
const UID_RE = /^blt[0-9a-z]+$/;
// `seo.url` is a site path such as /en/vacancy/<slug>-<uid>_en.
const SEO_URL_RE = /^\/([a-z]{2})\/vacancy\/([^/?#]+)$/;

/**
 * The entry's `epam.countries` as upper-case ISO codes. A string is one code. Throws on a value
 * that is not a two-letter code, so a typo fails the entry instead of reading the whole board.
 * @param {unknown} cfg
 * @returns {string[]}
 */
export function parseCountries(cfg) {
  const raw = cfg && typeof cfg === 'object' ? /** @type {any} */ (cfg).countries : undefined;
  if (raw === undefined || raw === null) return [];
  const list = typeof raw === 'string' ? [raw] : raw;
  if (!Array.isArray(list)) throw new Error('epam: epam.countries must be a list of ISO country codes, e.g. [DE]');
  const codes = [];
  for (const item of list) {
    const code = typeof item === 'string' ? item.trim().toUpperCase() : '';
    if (!ISO_CODE_RE.test(code)) throw new Error(`epam: epam.countries has ${JSON.stringify(item)}, expected a two-letter ISO country code such as DE`);
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

/**
 * EPAM's country id for each ISO code, read from the countries endpoint's `results[]`.
 * Throws when the response is not that shape or a code is not in it.
 * @param {any} json
 * @param {string[]} codes
 * @returns {Map<string, string>}
 */
export function countryIds(json, codes) {
  const rows = json && Array.isArray(json.results) ? json.results : null;
  if (!rows) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
    throw new Error(`epam: unexpected countries response — expected results[], got: [${got}]`);
  }
  const ids = new Map();
  for (const row of rows) {
    const code = typeof row?.iso_code === 'string' ? row.iso_code.trim().toUpperCase() : '';
    const id = coerceId(row?.id);
    if (codes.includes(code) && id !== undefined && COUNTRY_ID_RE.test(id) && !ids.has(code)) ids.set(code, id);
  }
  const missing = codes.filter((c) => !ids.has(c));
  if (missing.length) throw new Error(`epam: no EPAM country with ISO code ${missing.join(', ')}`);
  return ids;
}

/**
 * The search URL for one page.
 * @param {string[]} ids EPAM country ids; empty for the whole board
 * @param {number} from
 */
export function buildSearchUrl(ids, from) {
  const p = new URLSearchParams();
  if (ids.length) p.set('facets', `country=${ids.join(',')}`);
  p.set('lang', LANGUAGES.join(','));
  p.set('from', String(from));
  p.set('size', String(PAGE_SIZE));
  p.set('websiteLocale', 'en-us');
  return `${SEARCH_URL}?${p.toString()}`;
}

/** @param {unknown} value @returns {number | undefined} */
function toEpochMs(value) {
  if (typeof value !== 'string' || !value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** @param {unknown} value @returns {string} */
function str(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Normalize one search page. Throws when `data.jobs` is not an array (an API change); an empty
 * array is an empty board. A row with no title, no usable URL or no usable id is skipped.
 * @param {any} json
 * @param {string} [entryName]
 * @returns {import('./_types.js').Job[]}
 */
export function parseSearchPage(json, entryName) {
  const rows = json && json.data && Array.isArray(json.data.jobs) ? json.data.jobs : null;
  if (!rows) {
    const inner = json?.data && typeof json.data === 'object' ? json.data : json;
    const got = inner && typeof inner === 'object' ? Object.keys(inner).join(', ') : typeof inner;
    throw new Error(`epam: unexpected search response — expected data.jobs[], got: [${got}]`);
  }

  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  for (const row of rows) {
    const r = /** @type {any} */ (row);
    const title = str(r?.name);
    const m = SEO_URL_RE.exec(typeof r?.seo?.url === 'string' ? r.seo.url : '');
    if (!title || !m) continue;
    const seg = safeEncodeURIComponent(m[2]);
    if (seg === null) continue;

    const cities = Array.isArray(r.city) ? r.city : [];
    let places = cities
      .map((/** @type {any} */ c) => [str(c?.name), str(c?.country?.name)].filter(Boolean).join(', '))
      .filter(Boolean);
    if (!places.length) {
      const countries = Array.isArray(r.country) ? r.country : [];
      places = countries.map((/** @type {any} */ c) => str(c?.name)).filter(Boolean);
    }
    places = [...new Set(places)];

    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url: `${ORIGIN}/${m[1]}/vacancy/${seg}`,
      company: entryName || 'EPAM Systems',
      location: places.join('; '),
      // `vacancy_type` is Remote, Hybrid or Office; the shared normalizer knows Office as onsite.
      ...workplaceField(str(r.vacancy_type).toLowerCase() === 'office' ? 'onsite' : r.vacancy_type),
    };
    if (places.length) job.locations = places;
    const postedAt = toEpochMs(r.created_at);
    if (postedAt !== undefined) job.postedAt = postedAt;
    const description = str(r.text);
    if (description) job.description = description;
    const requisitionId = coerceId(r.sd_requisition_id);
    if (requisitionId !== undefined) job.requisitionId = requisitionId;
    const language = str(r.locale);
    if (language) job.language = language;
    if (typeof r.uid === 'string' && UID_RE.test(r.uid)) {
      job.listingIdentity = { ats_provider: 'epam', board_slug: 'epam', posting_id: r.uid };
    }
    jobs.push(job);
  }
  return jobs;
}

/**
 * EPAM's country ids for the entry's ISO codes. Each code is cached on its own; the countries
 * list is requested at most once per fetch, and only for a code the cache does not hold.
 * @param {string[]} codes
 * @param {any} ctx
 * @returns {Promise<string[]>}
 */
async function resolveCountryIds(codes, ctx) {
  /** @type {Promise<any> | undefined} */
  let countries;
  const loadCountries = () => {
    countries ??= fetchJsonWithRetry(ctx, COUNTRIES_URL, { redirect: 'error', headers: { accept: 'application/json' } });
    return countries;
  };
  const ids = [];
  for (const code of codes) {
    // countryIds() throws for a code it cannot find, so the lookup never returns undefined.
    ids.push(await cachedLookup(ctx?.idCache, `country:${code}`,
      async () => /** @type {string} */ (countryIds(await loadCountries(), [code]).get(code)),
      { isValid: (v) => typeof v === 'string' && COUNTRY_ID_RE.test(v) }));
  }
  return ids;
}

/** @type {Provider} */
export default {
  id: 'epam',

  // No detect(): careers.epam.com is a branded domain, so the provider is reached only by an
  // explicit `provider: epam` entry (providers/ADDING_A_PROVIDER.md, section 1).

  async fetch(entry, ctx) {
    const codes = parseCountries(entry?.epam);
    const ids = codes.length ? await resolveCountryIds(codes, ctx) : [];

    /** @param {number} page */
    const fetchPage = async (page) => {
      const json = await fetchJsonWithRetry(ctx, buildSearchUrl(ids, page * PAGE_SIZE), {
        redirect: 'error',
        headers: { accept: 'application/json' },
      });
      let items;
      try {
        items = parseSearchPage(json, entry?.name);
      } catch (err) {
        // A reshaped response is a failed page: page 1 throws it as it is, a
        // later page keeps what was read and is reported malformed-page.
        throw Object.assign(/** @type {Error} */ (err), { walkReason: 'malformed-page' });
      }
      const rows = /** @type {any[]} */ (json.data.jobs);
      const total = json.data.total;
      // The source's own row count decides the end (a short page); `total` never ends the walk.
      return {
        rows,
        items,
        next: rows.length < PAGE_SIZE ? null : page + 1,
        ...(Number.isSafeInteger(total) && total >= 0 ? { total } : {}),
      };
    };
    // A failed first page is a broken board, not an empty one, and a probe needs the rejection
    // unwrapped (ProbePageBudgetReached). Past page one in a real scan, keep what was collected
    // and say so.
    const walk = await paginate(ctx, entry, {
      start: 0, fetchPage, idOf: (j) => j.url, delayMs: PAGE_DELAY_MS,
      // The parser's own UID rule decides whether a uid is a key; otherwise the
      // posting's site path, otherwise the walker's row fingerprint. A uid is
      // never coerced with String() (an object uid can throw, an empty one
      // would mask distinct postings).
      rowId: (/** @type {any} */ r) => (typeof r?.uid === 'string' && UID_RE.test(r.uid) ? `uid:${r.uid}` : (typeof r?.seo?.url === 'string' && r.seo.url.trim() ? `seo:${r.seo.url}` : null)),
    });
    const out = walk.items;
    if (walk.error && walk.truncated?.reason === 'fetch-error') console.error(`⚠️  epam: ${entry?.name} truncated at page ${walk.pages + 1} (${out.length} jobs): ${/** @type {any} */ (walk.error)?.message}`);
    reportWalks(out, 'epam', entry?.name, [walk.truncated]);
    return out;
  },
};
