// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Himalayas provider - remote jobs API.
//
// Two modes, both free and zero-auth on https://himalayas.app:
//   1. Unfiltered board feed (default): GET https://himalayas.app/jobs/api?limit=20
//      Walks opaque `nextCursor` tokens so scan.mjs's title_filter / location_filter
//      can gate consistently with other zero-token board providers.
//   2. Filtered search (when any search filter key is configured on the entry):
//      GET https://himalayas.app/jobs/api/search
//      Supports Himalayas' documented server-side filters (`q`, `country`,
//      `worldwide`, `exclude_worldwide`, `seniority`, `employment_type`,
//      `company`, `timezone`, `sort`) and walks 1-based `page` parameters until
//      an empty page, deduplicating on normalized job URL.
//
// Both walks end only on proof the board is done (providers/_paginate.mjs): no
// next cursor, an empty page, or a page of postings already seen. No page cap:
// an entry `max_pages` is an explicit sample, reported as a partial read.
//
// Wire in via a `job_boards:` entry with `provider: himalayas`.

import { hasControlChar } from './_config-utils.mjs';
import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { normalizeEmploymentType } from './_employment-type.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const FEED_URL = 'https://himalayas.app/jobs/api?limit=20';
const SEARCH_URL = 'https://himalayas.app/jobs/api/search';
const TRUSTED_HOST = 'himalayas.app';
const INTER_PAGE_DELAY_MS = 200;
const MAX_FILTER_LENGTH = 200;
const VALID_SORTS = new Set([
  'relevant',
  'recent',
  'salaryAsc',
  'salaryDesc',
  'nameAToZ',
  'nameZToA',
  'jobs',
]);

/**
 * Validate a single-line string filter value.
 * @param {unknown} raw
 * @param {string} key
 * @param {string} where
 * @returns {string|undefined}
 */
function parseStringFilter(raw, key, where) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text || text.length > MAX_FILTER_LENGTH || hasControlChar(text)) {
    throw new Error(`himalayas: ${key} in ${where} must be one line of 1-${MAX_FILTER_LENGTH} characters`);
  }
  return text;
}

/**
 * Validate a comma-separated string or string[] filter value (e.g. seniority, employment_type, company).
 * @param {unknown} raw
 * @param {string} key
 * @param {string} where
 * @returns {string|undefined}
 */
function parseListFilter(raw, key, where) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (Array.isArray(raw)) {
    if (raw.length === 0) return undefined;
    const parts = [];
    for (const item of raw) {
      const text = typeof item === 'string' ? item.trim() : '';
      if (!text || hasControlChar(text)) {
        throw new Error(`himalayas: ${key} in ${where} must be a non-empty string or array of strings`);
      }
      parts.push(text);
    }
    const joined = parts.join(',');
    if (joined.length > MAX_FILTER_LENGTH) {
      throw new Error(`himalayas: ${key} in ${where} exceeds ${MAX_FILTER_LENGTH} characters`);
    }
    return joined;
  }
  return parseStringFilter(raw, key, where);
}

/**
 * Validate an optional boolean filter value.
 * @param {unknown} raw
 * @param {string} key
 * @param {string} where
 * @returns {boolean|undefined}
 */
function parseBooleanFilter(raw, key, where) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'boolean') return raw;
  throw new Error(`himalayas: ${key} in ${where} must be a boolean`);
}

/**
 * Extract and validate optional `/jobs/api/search` filter keys from a `job_boards:` entry.
 * Exported for unit tests. Throws on malformed config before any network request.
 *
 * @param {any} entry
 * @returns {{ q?: string, country?: string, worldwide?: boolean, exclude_worldwide?: boolean, seniority?: string, employment_type?: string, company?: string, timezone?: string, sort?: string }}
 */
export function himalayasFilters(entry) {
  /** @type {{ q?: string, country?: string, worldwide?: boolean, exclude_worldwide?: boolean, seniority?: string, employment_type?: string, company?: string, timezone?: string, sort?: string }} */
  const filters = {};
  const where = `entry "${entry?.name ?? '?'}"`;

  const q = parseStringFilter(entry?.q, 'q', where);
  if (q !== undefined) filters.q = q;

  const country = parseStringFilter(entry?.country, 'country', where);
  if (country !== undefined) filters.country = country;

  const worldwide = parseBooleanFilter(entry?.worldwide, 'worldwide', where);
  if (worldwide !== undefined) filters.worldwide = worldwide;

  const excludeWorldwide = parseBooleanFilter(entry?.exclude_worldwide, 'exclude_worldwide', where);
  if (excludeWorldwide !== undefined) filters.exclude_worldwide = excludeWorldwide;

  const seniority = parseListFilter(entry?.seniority, 'seniority', where);
  if (seniority !== undefined) filters.seniority = seniority;

  const employmentType = parseListFilter(entry?.employment_type, 'employment_type', where);
  if (employmentType !== undefined) filters.employment_type = employmentType;

  const company = parseListFilter(entry?.company, 'company', where);
  if (company !== undefined) filters.company = company;

  if (entry?.timezone !== undefined && entry?.timezone !== null && entry?.timezone !== '') {
    const rawTz = typeof entry.timezone === 'number' && Number.isFinite(entry.timezone)
      ? String(entry.timezone)
      : entry.timezone;
    const timezone = parseStringFilter(rawTz, 'timezone', where);
    if (timezone !== undefined) filters.timezone = timezone;
  }

  if (entry?.sort !== undefined && entry?.sort !== null && entry?.sort !== '') {
    const sort = parseStringFilter(entry.sort, 'sort', where);
    if (!sort || !VALID_SORTS.has(sort)) {
      throw new Error(`himalayas: sort ${JSON.stringify(entry.sort)} in ${where} must be one of: ${[...VALID_SORTS].join(', ')}`);
    }
    filters.sort = sort;
  }

  return filters;
}

/**
 * Build one `/jobs/api/search` page URL for validated filters. Exported for unit tests.
 *
 * @param {ReturnType<typeof himalayasFilters>} filters
 * @param {number} [page]
 * @returns {string}
 */
export function buildHimalayasSearchUrl(filters, page = 1) {
  const url = new URL(SEARCH_URL);
  if (filters.q !== undefined) url.searchParams.set('q', filters.q);
  if (filters.country !== undefined) url.searchParams.set('country', filters.country);
  if (filters.worldwide !== undefined) url.searchParams.set('worldwide', String(filters.worldwide));
  if (filters.exclude_worldwide !== undefined) url.searchParams.set('exclude_worldwide', String(filters.exclude_worldwide));
  if (filters.seniority !== undefined) url.searchParams.set('seniority', filters.seniority);
  if (filters.employment_type !== undefined) url.searchParams.set('employment_type', filters.employment_type);
  if (filters.company !== undefined) url.searchParams.set('company', filters.company);
  if (filters.timezone !== undefined) url.searchParams.set('timezone', filters.timezone);
  if (filters.sort !== undefined) url.searchParams.set('sort', filters.sort);
  if (page > 1) url.searchParams.set('page', String(page));
  return assertHimalayasUrl(url.href);
}

/**
 * Surface Himalayas' HTTP 400 JSON `errors` string so a bad filter in portals.yml
 * reads as an actionable config error rather than a bare "HTTP 400".
 * @param {any} err
 * @returns {string|null}
 */
function himalayasRejection(err) {
  if (err?.status !== 400 || typeof err.body !== 'string') return null;
  let detail;
  try {
    detail = JSON.parse(err.body)?.errors;
  } catch {
    return null;
  }
  if (typeof detail !== 'string') return null;
  const clean = [...detail].filter(c => c >= ' ' && c !== '\u007f').join('').trim().slice(0, 300);
  return clean ? `Himalayas rejected the request (HTTP 400): ${clean}` : null;
}

/** @param {string} url */
function assertHimalayasUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`himalayas: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`himalayas: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(`himalayas: untrusted hostname "${parsed.hostname}" - must be ${TRUSTED_HOST}`);
  }
  return url;
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function cleanHimalayasUrl(value) {
  const raw = cleanText(value);
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    const trusted = host === TRUSTED_HOST || host.endsWith(`.${TRUSTED_HOST}`);
    return parsed.protocol === 'https:' && trusted ? parsed.href : '';
  } catch {
    return '';
  }
}

function locationText(value) {
  if (!Array.isArray(value)) return '';
  // Explicit [] means no country restriction; timezone restrictions are separate.
  if (value.length === 0) return 'Remote (worldwide)';
  return value
    .filter(v => typeof v === 'string' && v.trim())
    .map(v => v.trim())
    .join(', ');
}

// Himalayas pubDate is currently epoch seconds. Accept milliseconds and
// parseable date strings too so the parser survives small API shape changes.
function toEpochMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

/** @type {Provider} */
export default {
  id: 'himalayas',

  detect(entry) {
    if (entry?.provider !== 'himalayas') return null;
    try {
      const filters = himalayasFilters(entry);
      if (Object.keys(filters).length > 0) {
        return { url: buildHimalayasSearchUrl(filters, 1) };
      }
    } catch {
      // Never throws: malformed filter falls back here and is reported by fetch().
    }
    return { url: FEED_URL };
  },

  /**
   * Fetches and normalizes postings from the Himalayas public API:
   * `/jobs/api/search` (1-based `page`) when any search filter is set on the entry,
   * otherwise the board-wide `/jobs/api?limit=20` cursor feed.
   * @param {{ provider?: string, name?: string, q?: string, country?: string, worldwide?: boolean, exclude_worldwide?: boolean, seniority?: string|string[], employment_type?: string|string[], company?: string|string[], timezone?: string|number, sort?: string }} entry - The job_boards entry being processed.
   * @param {import('./_types.js').Context} ctx - HTTP context.
   * @returns {Promise<Array<{title: string, url: string, company: string, location: string, postedAt?: number}>>}
   */
  async fetch(entry, ctx) {
    const filters = himalayasFilters(entry);
    const probing = Number.isInteger(ctx.maxPages) && ctx.maxPages > 0;
    // No retry while probing: a probe-budget rejection has no status, so
    // the retry helper would read it as a transport error and spend the
    // probe's remaining requests on it. A normal scan keeps the default policy.
    const retryOpts = probing ? { retries: 0 } : {};
    const name = entry.name || 'Himalayas';
    /** @param {any} json */
    const assertShape = (json) => {
      if (!json || !Array.isArray(json.jobs)) {
        throw new Error(`himalayas: unexpected API response - expected { jobs: [...] }, got keys: [${json ? Object.keys(json).join(', ') : 'null'}]`);
      }
    };
    // Progress counts every row the API returned, kept or not, keyed by the
    // posting's own guid (unique per job; an applicationLink can be shared by
    // several jobs that apply off-site). A row without one is fingerprinted.
    /** @param {any} row */
    const rowId = (row) => cleanText(row?.guid) || cleanText(row?.applicationLink) || null;

    if (Object.keys(filters).length > 0) {
      /** @param {number} page */
      const fetchPage = async (page) => {
        const searchUrl = buildHimalayasSearchUrl(filters, page);
        let json;
        try {
          json = await fetchJsonWithRetry(ctx, searchUrl, { redirect: 'error' }, retryOpts);
        } catch (err) {
          if (probing) throw err;
          const rejection = himalayasRejection(err);
          if (rejection) throw new Error(`himalayas: ${name}: ${rejection}`, { cause: err });
          throw err;
        }
        assertShape(json);
        // Himalayas totalCount is a cached estimate and pages can hold fewer
        // than 20 jobs before the end, so only an empty page proves exhaustion.
        return { rows: json.jobs, items: parseHimalayasResponse(json), next: page + 1 };
      };
      const walk = await paginate(ctx, entry, { start: 1, fetchPage, idOf: (job) => job.url, rowId, delayMs: INTER_PAGE_DELAY_MS });
      return reportWalks(walk.items, 'himalayas', name, [walk.truncated]);
    }

    const cursors = new Set();
    /** @param {string | null} cursor */
    const request = async (cursor) => {
      const url = new URL(FEED_URL);
      // A cursor is an opaque token, never a URL to follow. Encoding it as a
      // query value keeps every request on the same pinned endpoint.
      if (cursor !== null) url.searchParams.set('cursor', cursor);
      const feedUrl = assertHimalayasUrl(url.href);
      const json = await fetchJsonWithRetry(ctx, feedUrl, { redirect: 'error' }, retryOpts);
      assertShape(json);
      const next = json.nextCursor;
      if (next !== undefined && next !== null && next !== '') {
        if (typeof next !== 'string') throw new Error('himalayas: nextCursor must be a string');
        if (cursors.has(next)) throw new Error('himalayas: repeated cursor in API response');
        cursors.add(next);
        return { json, next };
      }
      return { json, next: null };
    };
    /** @param {string | null} cursor */
    const fetchPage = async (cursor) => {
      // The browse feed ends only when a response omits nextCursor: an empty
      // `jobs` that still carries one is not the end. Follow it within this
      // page (the repeated-cursor guard bounds the chain), so the walk's
      // empty-page rule only ever sees an empty page the feed really ended on.
      let { json, next } = await request(cursor);
      while (json.jobs.length === 0 && next !== null) {
        await sleep(INTER_PAGE_DELAY_MS, ctx);
        ({ json, next } = await request(next));
      }
      return { rows: json.jobs, items: parseHimalayasResponse(json), next };
    };
    const walk = await paginate(ctx, entry, { start: /** @type {string | null} */ (null), fetchPage, idOf: (job) => job.url, rowId, delayMs: INTER_PAGE_DELAY_MS });
    return reportWalks(walk.items, 'himalayas', name, [walk.truncated]);
  },
};

/**
 * Parse Himalayas' public jobs API response. Exported for unit tests.
 *
 * Shape: `{ jobs: [...] }`, where each job currently carries `title`,
 * `companyName`, `locationRestrictions`, `applicationLink`, `guid`,
 * `pubDate`, `companySlug` and `employmentType`. `applicationLink` is
 * preferred over `guid` and used as the dedup key after HTTPS + host
 * validation. `employmentType` is normalized (_employment-type.mjs) and set
 * only when it names a known type.
 *
 * @param {unknown} json - raw parsed API response
 * @returns {Array<{title: string, url: string, company: string, location: string, isRemote: true, postedAt?: number, employmentType?: string}>}
 */
export function parseHimalayasResponse(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.jobs)) return [];

  const jobs = [];
  for (const item of json.jobs) {
    if (!item || typeof item !== 'object') continue;

    const title = cleanText(item.title);
    if (!title) continue;

    const url = cleanHimalayasUrl(item.applicationLink) || cleanHimalayasUrl(item.guid);
    if (!url) continue;

    /** @type {{title: string, url: string, company: string, location: string, isRemote: true, postedAt?: number, employmentType?: import('./_employment-type.mjs').EmploymentType}} */
    const job = {
      title,
      url,
      company: cleanText(item.companyName),
      location: locationText(item.locationRestrictions),
      // Himalayas lists only remote jobs, and locationRestrictions names the
      // countries a candidate may live in ("United States", "Spain"), with no
      // Remote word. Without isRemote, workplace_policy reads it as an office.
      isRemote: true,
      postedAt: toEpochMs(item.pubDate),
    };
    // "Full Time" | "Part Time" | "Contractor" | "Temporary" | "Intern" |
    // "Volunteer" | "Other", per the API docs. The last two name no type
    // _employment-type.mjs knows, so they leave the field off.
    const employmentType = normalizeEmploymentType(item.employmentType);
    if (employmentType) job.employmentType = employmentType;
    jobs.push(job);
  }

  return jobs;
}
