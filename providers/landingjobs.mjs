// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Landing.jobs provider — board-wide aggregator feed (tech, Europe-focused):
// https://landing.jobs/api/v1/jobs
// Response shape: a JSON ARRAY of
//   { id, title, url, locations: [{ city, country_code }], remote, published_at,
//     created_at, type, tags, gross_salary_low, gross_salary_high, currency_code, ... }
//
// NOTE: the v1 feed carries no company-name field — the employer slug only
// appears in the posting URL path (`https://landing.jobs/at/<slug>/<job>`), so
// `company` is derived best-effort from that slug (humanized) and falls back to
// the portal entry name. The feed is paged: a request returns at most 50
// postings and `?offset=N` skips the first N (`page`, `limit` and `per_page`
// are ignored), so fetch() walks the offsets until a page comes back empty or short.
//
// Wire in via a `job_boards:` entry with `provider: landingjobs`.

import { sleep, fetchJsonWithRetry } from './_http.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';
import { workplaceField } from './_workplace-type.mjs';

const FEED_URL = 'https://landing.jobs/api/v1/jobs';
const TRUSTED_HOST = 'landing.jobs';
const DEFAULT_MAX_PAGES = 10;
const MAX_PAGES_CAP = 50;
const INTER_PAGE_DELAY_MS = 200;
const PAGE_SIZE = 50; // postings per request; a shorter page is the last one

/** @param {string} url */
function assertLandingUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`landingjobs: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`landingjobs: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(`landingjobs: untrusted hostname "${parsed.hostname}" — must be ${TRUSTED_HOST}`);
  }
  return url;
}

// NaN-safe Date.parse.
function toEpochMs(value) {
  if (typeof value !== 'string' || !value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Map a Landing.jobs posting's gross salary fields to the Job.salary shape
 * ({ min, max, currency }), or undefined when the posting carries no usable
 * range. Follows leverSalary() in lever.mjs and parseCompensation() in
 * ashby.mjs: only a real number counts, a one-sided range fills the missing
 * bound from the other, and bounds are ordered.
 *
 * No annualization table here, unlike Lever and Ashby: the v1 feed exposes no
 * interval field, and `gross_salary_low` / `gross_salary_high` are gross
 * annual figures, so there is nothing to convert and nothing to guess.
 *
 * Exported for tests.
 *
 * @param {any} j - one posting from the v1 jobs list
 * @returns {{min: number, max: number, currency: string} | undefined}
 */
export function landingSalary(j) {
  if (!j || typeof j !== 'object') return undefined;
  /** @param {unknown} v */
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const lowValue = num(j.gross_salary_low);
  const highValue = num(j.gross_salary_high);
  if (lowValue === undefined && highValue === undefined) return undefined;
  const resolvedMin = /** @type {number} */ (lowValue ?? highValue);
  const resolvedMax = /** @type {number} */ (highValue ?? lowValue);
  const currency = typeof j.currency_code === 'string' ? j.currency_code.trim().toUpperCase() : '';
  return {
    min: Math.min(resolvedMin, resolvedMax),
    max: Math.max(resolvedMin, resolvedMax),
    currency,
  };
}

/**
 * Derive a best-effort company name from a Landing.jobs posting URL.
 * Posting URLs are `https://landing.jobs/at/<slug>/<job>`; the `<slug>` is
 * humanized (hyphens/underscores → spaces, title-cased). Returns '' when the
 * URL is not the expected `/at/<slug>/…` shape. Exported for unit tests.
 * @param {string} url
 */
export function companyFromUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return '';
  }
  const segs = parsed.pathname.split('/').filter(Boolean);
  if (segs[0] !== 'at' || !segs[1]) return '';
  return segs[1]
    .replace(/[-_]+/g, ' ')
    .trim()
    .replace(/\b\w/g, c => c.toUpperCase());
}

/**
 * Normalize a single Landing.jobs job. Exported for unit tests.
 *
 * Field mapping → the normalized Job shape:
 *   - title:    `title`, trimmed (postings without one are dropped).
 *   - url:      `url` — host-locked to `landing.jobs` (an off-host or non-https
 *               URL drops the posting). It is the dedup key and is display-only.
 *   - company:  derived from the URL slug (see companyFromUrl), falling back to
 *               the portal entry name, then "Landing.jobs".
 *   - location: first `locations[]` entry as "city, country_code"; "Remote" is
 *               appended when `remote` is true.
 *   - workplaceType: 'remote' when `remote` is true (omitted otherwise).
 *   - postedAt: `published_at` (else `created_at`) ISO date → epoch ms.
 *   - salary:   `{ min, max, currency }` from `gross_salary_low` / `gross_salary_high`
 *               and `currency_code` (omitted when absent/invalid).
 *
 * @param {any} j
 * @param {string} [fallbackCompany]
 * @returns {{ title: string, url: string, company: string, location: string, workplaceType?: 'remote' | 'hybrid' | 'onsite', postedAt?: number, salary?: { min: number, max: number, currency: string } } | null}
 */
export function normalizeLandingJob(j, fallbackCompany) {
  if (!j || typeof j !== 'object') return null;

  const title = typeof j.title === 'string' ? j.title.trim() : '';
  if (!title) return null;

  let url = '';
  const rawUrl = typeof j.url === 'string' ? j.url.trim() : '';
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:' && parsed.hostname === TRUSTED_HOST) url = parsed.href;
    } catch {
      // malformed URL → leave url = '' → dropped below
    }
  }
  if (!url) return null;

  const company =
    companyFromUrl(url) ||
    (typeof fallbackCompany === 'string' && fallbackCompany.trim() ? fallbackCompany.trim() : 'Landing.jobs');

  const first = Array.isArray(j.locations) && j.locations[0] && typeof j.locations[0] === 'object' ? j.locations[0] : {};
  const city = typeof first.city === 'string' ? first.city.trim() : '';
  const country = typeof first.country_code === 'string' ? first.country_code.trim() : '';
  const base = [city, country].filter(Boolean).join(', ');
  const location = [base, j.remote === true ? 'Remote' : ''].filter(Boolean).join(', ');

  /** @type {{ title: string, url: string, company: string, location: string, workplaceType?: 'remote' | 'hybrid' | 'onsite', postedAt?: number, salary?: { min: number, max: number, currency: string } }} */
  const job = { title, url, company, location, ...workplaceField(j.remote === true ? 'remote' : undefined) };
  const postedAt = toEpochMs(j.published_at) ?? toEpochMs(j.created_at);
  if (postedAt !== undefined) job.postedAt = postedAt;
  // The feed publishes a gross annual range on roughly a quarter of postings.
  // Without it salary_filter has nothing to compare (a posting with no salary
  // always passes) and the compensation column stays empty for a board that
  // did publish the figures.
  const salary = landingSalary(j);
  if (salary !== undefined) job.salary = salary;
  return job;
}

/** @type {Provider} */
export default {
  id: 'landingjobs',

  async fetch(entry, ctx) {
    assertLandingUrl(FEED_URL);
    const maxPages = Number.isInteger(entry?.max_pages) && entry.max_pages > 0
      ? Math.min(entry.max_pages, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
    const probeCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const pageLimit = Math.min(maxPages, probeCap);
    const fallbackCompany = entry?.name;
    const seen = new Set();
    const jobs = [];
    let offset = 0;
    for (let page = 0; page < pageLimit; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const url = offset === 0 ? FEED_URL : `${FEED_URL}?offset=${offset}`;
      // redirect:'error' prevents SSRF via server-side redirects
      const json = await fetchJsonWithRetry(ctx, url, { redirect: 'error' });
      if (!Array.isArray(json)) {
        throw new Error(
          `landingjobs: unexpected API response — expected a JSON array, got ${json === null ? 'null' : typeof json}`,
        );
      }
      if (json.length === 0) return jobs;
      for (const raw of json) {
        // an id seen on an earlier page means the offsets overlapped
        const key = raw && typeof raw === 'object' ? (raw.id ?? raw.url) : undefined;
        if (key !== undefined) {
          if (seen.has(key)) continue;
          seen.add(key);
        }
        const job = normalizeLandingJob(raw, fallbackCompany);
        if (job) jobs.push(job);
      }
      // a short page is the real end of the feed, so nothing was cut off
      if (json.length < PAGE_SIZE) return jobs;
      offset += json.length;
    }
    if (probeCap === Infinity) {
      console.error(`⚠️  landingjobs: ${entry?.name || 'Landing.jobs'} truncated at max_pages=${maxPages} (${jobs.length} jobs)`);
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    return jobs;
  },
};
