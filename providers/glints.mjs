// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Glints provider — hits the public GraphQL v2-alc endpoint.
//
// Glints (glints.com) covers Singapore, Indonesia, Malaysia, and Vietnam.
// Their internal API is a no-auth GraphQL endpoint at /api/v2-alc/graphql that
// powers the job search page. The schema is reverse-engineered and may change.
//
// This provider is designed for explicit `provider: glints` in portals.yml.
// Auto-detection is not supported — Glints is a job board aggregator, not
// a company ATS.
//
// Portal entry fields (all optional except `provider`):
//   api             — GraphQL endpoint URL (default: https://glints.com/api/v2-alc/graphql)
//   searchKeywords  — Search keywords string (default: '')
//   countryCode     — Two-letter country code (default: "ID" for Indonesia)
//   pageSize        — Results per page (default: 30, at most 100)
//   max_pages       — An explicit, reported sample of that many pages. Without
//                     it the walk ends only on proof the search is done
//                     (providers/_paginate.mjs): hasMore false, a short or
//                     empty page, or a page of ids already seen.
//   graphqlQuery    — Custom GraphQL query string. If not provided, the
//                     built-in default query is used.

import { BROWSER_LIKE_USER_AGENT, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { boundedPositiveInt } from './_config-utils.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const DEFAULT_API = 'https://glints.com/api/v2-alc/graphql';
const DEFAULT_COUNTRY = 'ID';
const DEFAULT_PAGE_SIZE = 30;

const ALLOWED_GLINTS_HOSTS = new Set([
  'glints.com',
  'www.glints.com',
  'glints.id',
]);

// Default GraphQL query — reverse-engineered from glints.com/id search.
// Uses the searchJobsV3 operation which replaced the older opportunities query.
const DEFAULT_GRAPHQL_QUERY = `
query searchJobsV3($data: JobSearchConditionInput!) {
  searchJobsV3(data: $data) {
    jobsInPage {
      id
      title
      company {
        name
        brandName
      }
      city {
        name
      }
      country {
        code
        name
      }
      salaries {
        salaryType
        salaryMode
        maxAmount
        minAmount
        CurrencyCode
      }
      createdAt
    }
    expInfo
    hasMore
  }
}`;

/** @param {string} url */
function assertGlintsUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`glints: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`glints: URL must use HTTPS: ${url}`);
  if (parsed.username || parsed.password) throw new Error(`glints: URL must not include credentials: ${url}`);
  if (parsed.port && parsed.port !== '443') throw new Error(`glints: unexpected port "${parsed.port}" in ${url}`);
  const hostname = parsed.hostname.replace(/\.$/, '').toLowerCase();
  if (!ALLOWED_GLINTS_HOSTS.has(hostname))
    throw new Error(`glints: untrusted hostname "${parsed.hostname}" — must be one of: ${[...ALLOWED_GLINTS_HOSTS].join(', ')}`);
  return url;
}

// NaN-safe Date.parse
function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Derive the job detail base URL from the API hostname.
 * @param {string} apiUrl
 * @returns {string}
 */
function deriveBaseUrl(apiUrl) {
  try {
    const parsed = new URL(apiUrl);
    const hostname = parsed.hostname.replace(/\.$/, '').toLowerCase();
    return `${parsed.protocol}//${hostname}`;
  } catch {
    return 'https://glints.com';
  }
}

/**
 * Parse a single Glints job (searchJobsV3 response) into the canonical Job shape.
 *
 * This parser is exported as a named export for unit tests.
 *
 * @param {any} item — raw GraphQL result item from searchJobsV3
 * @param {string} baseUrl — scheme + hostname for resolving relative URLs
 * @param {string} fallbackCompany — company name fallback from portal entry
 * @returns {{title: string, url: string, company: string, location: string, postedAt: number|undefined}|null}
 */
function trimStr(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeId(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return '';
}

export function parseGlintsItem(item, baseUrl, fallbackCompany) {
  if (!item || typeof item !== 'object') return null;

  const title = trimStr(item.title);
  if (!title) return null;

  // Build job URL from the job ID (strings or integer IDs; drop objects / lone surrogates)
  const rawId = normalizeId(item.id);
  if (!rawId) return null;
  const jobId = safeEncodeURIComponent(rawId);
  if (jobId === null) return null;
  const url = `${baseUrl}/id/opportunities/jobs/${jobId}`;

  // Validate URL hostname
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || (parsed.port && parsed.port !== '443')) return null;
    const hostname = parsed.hostname.replace(/\.$/, '').toLowerCase();
    const allowed = ALLOWED_GLINTS_HOSTS.has(hostname) || hostname.endsWith('.glints.com');
    if (!allowed) return null;
  } catch {
    return null;
  }

  const company = trimStr(item.company?.name) || trimStr(item.company?.brandName) || trimStr(fallbackCompany);
  const location = trimStr(item.city?.name);
  const postedAt = toEpochMs(item.createdAt);

  return { title, url, company, location, ...(postedAt != null ? { postedAt } : {}) };
}

/**
 * Execute a single GraphQL query page.
 * @param {string} apiUrl
 * @param {string} query
 * @param {object} variables
 * @param {import('./_types.js').Context} ctx
 * @returns {Promise<any>}
 */
async function graphqlPage(apiUrl, query, variables, ctx) {
  const body = JSON.stringify({ operationName: 'searchJobsV3', query, variables });
  // Glints firewall blocks non-browser User-Agents, so use a real Chrome UA
  try {
    const res = await ctx.fetchJson(apiUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': BROWSER_LIKE_USER_AGENT,
        'origin': 'https://glints.com',
        'referer': 'https://glints.com/id/opportunities/jobs/explore',
      },
      body,
      redirect: 'error',
    });
    return res;
  } catch (err) {
    // On POST, some servers return non-JSON errors; attempt text fallback
    if (err.status && err.body) {
      let detail = '';
      try {
        const parsed = JSON.parse(err.body);
        detail = parsed.errors?.[0]?.message || err.body.slice(0, 200);
      } catch {
        detail = err.body.slice(0, 200);
      }
      throw new Error(`glints: HTTP ${err.status} — ${detail}`);
    }
    throw err;
  }
}

/** @type {Provider} */
export default {
  id: 'glints',

  detect(_entry) {
    // Glints is a job board aggregator, not a company ATS.
    // Auto-detection is intentionally not supported —
    // use `provider: glints` explicitly in portals.yml.
    return null;
  },

  async fetch(entry, ctx) {
    const apiUrl = entry.api || DEFAULT_API;
    assertGlintsUrl(apiUrl);
    const baseUrl = deriveBaseUrl(apiUrl);

    const query = entry.graphqlQuery || DEFAULT_GRAPHQL_QUERY;
    const keywords = entry.searchKeywords || '';
    const country = entry.countryCode || DEFAULT_COUNTRY;
    const pageSize = boundedPositiveInt(entry.pageSize, DEFAULT_PAGE_SIZE, 100);
    const fallbackCompany = entry.name || '';

    /** @param {number} page */
    const fetchPage = async (page) => {
      // Rate-limit courtesy delay
      if (page > 1) await sleep(300, ctx);
      const variables = {
        data: {
          SearchTerm: keywords,
          CountryCode: country,
          includeExternalJobs: true,
          pageSize: pageSize,
          page: page,
        },
      };

      let json;
      try {
        json = /** @type {any} */ (await graphqlPage(apiUrl, query, variables, ctx));
      } catch (err) {
        if (page > 1) console.error(`glints: page ${page} fetch failed — ${err.message}`);
        throw err;
      }

      const jobsInPage = json?.data?.searchJobsV3?.jobsInPage;
      if (!Array.isArray(jobsInPage)) {
        if (page === 1) throw new Error(`glints: unexpected API response — ${JSON.stringify(json).slice(0, 200)}`);
        console.error(`glints: page ${page} returned an unexpected response — keeping the jobs read so far`);
        throw Object.assign(new Error(`glints: page ${page} returned an unexpected response`), { unrecognised: true });
      }

      const items = [];
      for (const item of jobsInPage) {
        const job = parseGlintsItem(item, baseUrl, fallbackCompany);
        if (job) items.push(job);
      }
      // Progress ids cover every row the API returned, kept or not.
      const ids = jobsInPage.map((/** @type {any} */ item, /** @type {number} */ i) => normalizeId(item?.id) || `row:${page}:${i}`);
      const last = json?.data?.searchJobsV3?.hasMore === false || jobsInPage.length < pageSize;
      return { items, ids, next: last ? null : page + 1 };
    };

    // A later page that fails keeps the pages read; the board is reported partial.
    const walk = await paginate(ctx, entry, { start: 1, fetchPage, idOf: (job) => job.url, onError: 'partial' });
    if (/** @type {any} */ (walk.error)?.unrecognised) {
      // A partly read board says so in the return value, so scan.mjs logs it
      // `partial` instead of `reachable` (lib/board-truncation.mjs).
      return markTruncated(walk.items, 'unrecognised-page', { fetched: walk.items.length });
    }
    return reportWalks(walk.items, 'glints', entry.name, [walk.truncated]);
  },
};
