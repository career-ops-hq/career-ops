// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { decodeEntities } from './_html-entities.mjs';
import { replaceScriptStyleBlocks } from './_html-to-text.mjs';
import { sleep } from './_http.mjs';
import { countryName } from './_country.mjs';

// Agentic Engineering Jobs provider — queries the site's public, documented
// REST API instead of scraping HTML. The previous scraper parsed
// `data-impression-slug` card containers out of the server-rendered listing;
// the site markup changed and the containers no longer exist, breaking the
// scraper outright (#2143). The API is the stable integration point going
// forward — no auth, CORS-enabled, and it's what the site itself recommends
// for programmatic access (OpenAPI spec at /api/v1/openapi.json).
//
//   GET {API_BASE}/jobs?page={n}   — 1-based, PAGE_SIZE per page
//   → { data: [{ title, companyName, slug, location, countries: string[],
//                description (HTML), postedAt (ISO), salaryMin/Max/Currency,
//                geoRegion, … }], meta: { total, page, per_page } }
//
// Detail URL the site itself builds: {SITE_ORIGIN}/jobs/{slug}.
// `location` is already a human-readable string ("Remote (EU)", "Bangalore,
// India") for the overwhelming majority of postings — used as-is for
// scan.mjs's location_filter. The rare posting without one falls back to the
// ISO `countries` array, decoded to country names.
//
// RETIRED (#7887): agentic-engineering-jobs.com has had no deployment since
// 2026-11-22. Every path, the API and openapi.json included, answers Vercel's
// DEPLOYMENT_NOT_FOUND 404. fetch() now throws an explanation without making a
// request. detect() still matches `provider: agentic-jobs` so an old entry gets
// that message, and the parsing helpers below stay as they were in case the
// site comes back.

const SITE_ORIGIN = 'https://agentic-engineering-jobs.com';
const API_BASE = `${SITE_ORIGIN}/api/v1`;
const RETIRED_MESSAGE =
  'agentic-jobs: agentic-engineering-jobs.com no longer serves a site (every path returns ' +
  'Vercel DEPLOYMENT_NOT_FOUND, 404, #7887). Remove `provider: agentic-jobs` from portals.yml, ' +
  'or set `enabled: false`, until the site is back. See docs/SUPPORTED_JOB_BOARDS.md.';
const TRUSTED_HOST = 'agentic-engineering-jobs.com';

/** @param {string} url */
function assertAgenticUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`agentic-jobs: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`agentic-jobs: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(`agentic-jobs: untrusted hostname "${parsed.hostname}" — must be ${TRUSTED_HOST}`);
  }
  return url;
}

// countryName lives in _country.mjs (shared with gem.mjs); re-exported here
// because this provider's tests import it from this module.
export { countryName };

/**
 * Strip tags (dropping script/style content entirely) and decode entities,
 * collapsing whitespace. Descriptions arrive as HTML; content_filter/
 * visa_filter match keywords by substring, so plain text avoids a tag
 * fragment accidentally breaking up (or noisily padding) a match.
 * @param {string} html
 */
export function stripHtml(html) {
  if (typeof html !== 'string' || !html) return '';
  const noMedia = replaceScriptStyleBlocks(html, ' ');
  return decodeEntities(noMedia.replace(/<([^>]*)(>?)/g, (tag, body, close) => (close && body ? ' ' : tag))).replace(/\s+/g, ' ').trim();
}

/**
 * Derive a human-readable location string. Exported for tests.
 * @param {any} j
 */
export function normalizeAgenticLocation(j) {
  if (typeof j?.location === 'string' && j.location.trim()) return j.location.trim();
  const countries = Array.isArray(j?.countries) ? j.countries : [];
  const names = [...new Set(countries.map(countryName).filter(Boolean))];
  if (names.length) return names.join(' / ');
  return typeof j?.geoRegion === 'string' ? j.geoRegion.trim() : '';
}

/**
 * Extract {min, max, currency} from the API's flat salaryMin/salaryMax/
 * salaryCurrency fields, omitting a bound the API left null (never coerced
 * to 0 — a 0 min/max would read as real comp data downstream). Returns null
 * when neither bound is present. Exported for tests.
 * @param {any} j
 */
export function normalizeAgenticSalary(j) {
  const hasMin = typeof j?.salaryMin === 'number' && Number.isFinite(j.salaryMin);
  const hasMax = typeof j?.salaryMax === 'number' && Number.isFinite(j.salaryMax);
  if (!hasMin && !hasMax) return null;
  /** @type {{min?: number, max?: number, currency?: string}} */
  const salary = {};
  if (hasMin) salary.min = j.salaryMin;
  if (hasMax) salary.max = j.salaryMax;
  const currency = typeof j?.salaryCurrency === 'string' ? j.salaryCurrency.trim().toUpperCase() : '';
  if (currency) salary.currency = currency;
  return salary;
}

/**
 * Normalize one API job record into the shared Job shape, or null when a
 * required field is missing/unsafe. Exported for tests.
 * @param {any} j
 */
export function normalizeAgenticJob(j) {
  if (!j || typeof j !== 'object') return null;
  const title = typeof j.title === 'string' ? j.title.trim() : '';
  const company = typeof j.companyName === 'string' ? j.companyName.trim() : '';
  const slug = typeof j.slug === 'string' ? j.slug.trim() : '';
  // Slug feeds straight into a URL path — keep it to safe path characters.
  if (!title || !company || !slug || !/^[A-Za-z0-9_-]+$/.test(slug)) return null;

  /** @type {{title: string, url: string, company: string, location: string, description?: string, postedAt?: number, salary?: {min?: number, max?: number, currency?: string}}} */
  const job = {
    title,
    url: `${SITE_ORIGIN}/jobs/${slug}`,
    company,
    location: normalizeAgenticLocation(j),
  };

  const description = stripHtml(j.description);
  if (description) job.description = description;

  const posted = typeof j.postedAt === 'string' ? Date.parse(j.postedAt) : NaN;
  if (Number.isFinite(posted)) job.postedAt = posted;

  const salary = normalizeAgenticSalary(j);
  if (salary) job.salary = salary;

  return job;
}

/** @type {Provider} */
export default {
  id: 'agentic-jobs',

  detect(entry) {
    return entry?.provider === 'agentic-jobs' ? { url: SITE_ORIGIN } : null;
  },

  async fetch() {
    // No request on purpose: the host has no deployment, so a call can only
    // come back as a bare 404 that says nothing about the cause.
    throw new Error(RETIRED_MESSAGE);
  },
};
