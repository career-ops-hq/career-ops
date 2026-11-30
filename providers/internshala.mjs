// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').PortalEntry} PortalEntry */
/**
 * Internshala provider — India's largest internship/job board (jobs board).
 *
 * Source type: public JSON endpoint (zero-auth), server-rendered card HTML.
 * Verified live 2026-11:
 *   - Endpoint: https://internshala.com/jobs_ajax/page-N  (N >= 1)
 *     returns JSON { internship_list_html, next_page_number, ... } where
 *     internship_list_html is a fragment of fully server-rendered job cards.
 *   - Pagination: page-1 has 50 cards, page-2..~139 have ~40 each, and a
 *     page past the end returns an empty list (observed page-140 empty).
 *     Overlap between consecutive pages is minimal (2/50).
 *   - Each card carries: job title, company, location(s), salary text
 *     (₹ min - max, with optional /year /month interval), experience,
 *     skills, and an "about job" description snippet.
 *   - Detail pages embed a schema.org JobPosting JSON-LD (title + full
 *     description) — see parseJobPostingLd; not fetched on the default
 *     single-pass path.
 *
 * Wire in via a `job_boards:` entry with `provider: internshala`.
 */

import { coerceId } from './_ids.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { sleep } from './_http.mjs';

const ORIGIN = 'https://internshala.com';
const TRUSTED_HOST = 'internshala.com';

const DEFAULT_MAX_PAGES = 5; // 5 pages ≈ 210 jobs; raise via max_pages
const MAX_PAGES_CAP = 200; // hard ceiling even for an explicit max_pages
// Pacing honors the site's robots.txt Crawl-delay (1s and 5s entries, observed
// 2026-11-26); 1s keeps a default 5-page scan polite without over-pausing.
const PAGE_DELAY_MS = 1000;

// Annualization multipliers for the salary text's interval suffix. The text
// is "₹ 2,40,000 - 3,60,000" (already annual) or explicit "/month" "/year".
const INTERVAL_MULTIPLIERS = /** @type {const} */ ({
  year: 1,
  monthly: 12,
  month: 12,
  hourly: 8 * 5 * 52,
  hour: 8 * 5 * 52,
});

/** @param {string} url */
function assertInternshalaUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`internshala: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`internshala: URL must use HTTPS: ${url}`);
  }
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(`internshala: untrusted hostname "${parsed.hostname}" — must be ${TRUSTED_HOST}`);
  }
  return url;
}

/** Resolve the page cap: a positive integer `max_pages` on the entry, capped.
 * @param {PortalEntry} [entry]
 */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (typeof v === 'number' && Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/** @param {number} page 1-based */
function listingUrl(page) {
  return `${ORIGIN}/jobs_ajax/page-${page}`;
}

/**
 * Build the optional category/keyword + city filter path segment, mirroring
 * the URLs the board's own search form generates (verified live 2026-11):
 *   - keyword/category:  `/jobs_ajax/<slug>-jobs/`
 *   - location only:      `/jobs_ajax/jobs-in-<city>/`
 *   - both:               `/jobs_ajax/<slug>-jobs-in-<city>/`
 * Empty when neither is configured (full board).
 * @param {PortalEntry & { searchKeywords?: string, searchLocation?: string }} [entry]
 */
export function filterPath(entry) {
  const kw = String(entry?.searchKeywords ?? '').trim().replace(/\s+/g, '-').toLowerCase();
  const loc = String(entry?.searchLocation ?? '').trim().replace(/\s+/g, '-').toLowerCase();
  if (!kw && !loc) return '';
  const base = kw ? `${kw}-jobs` : 'jobs';
  return loc ? `/${base}-in-${loc}` : `/${base}`;
}

/** @param {number} page @param {PortalEntry & { searchKeywords?: string, searchLocation?: string }} [entry] */
function filteredListingUrl(page, entry) {
  const f = filterPath(entry);
  if (!f) return listingUrl(page);
  return page <= 1 ? `${ORIGIN}/jobs_ajax${f}/` : `${ORIGIN}/jobs_ajax${f}/page-${page}/`;
}

/**
 * Parse a salary string like "₹ 2,40,000 - 3,60,000" (with an optional
 * "/year" "/month" interval) into the Job.salary shape, annualized. Returns
 * undefined when no usable pair of numbers is present.
 *
 * @param {string} text
 * @returns {{min: number, max: number, currency: string, period: string} | undefined}
 */
export function parseSalaryText(text) {
  const raw = String(text ?? '').replace(/[₹\u20b9]/g, '').trim();
  if (!raw) return undefined;
  const nums = [...raw.matchAll(/(\d[\d,]*)/g)].map((m) => Number(m[1].replace(/,/g, '')));
  const real = nums.filter((n) => Number.isFinite(n) && n >= 0);
  if (real.length < 2) return undefined;
  const intervalMatch = raw.match(/\/(year|month|hour)/i);
  const key = /** @type {keyof typeof INTERVAL_MULTIPLIERS} */ (
    (intervalMatch?.[1] ?? 'year').toLowerCase()
  );
  const multiplier = INTERVAL_MULTIPLIERS[key];
  if (!multiplier) return undefined;
  const min = real[0] * multiplier;
  const max = real[1] * multiplier;
  return {
    min: Math.min(min, max),
    max: Math.max(min, max),
    currency: 'INR',
    period: 'year',
  };
}

/**
 * Parse one job card HTML fragment into a normalized Job row. Exported for
 * the unit test to feed fixtures. Returns null when the card has no job
 * detail href or no title.
 *
 * @param {string} card
 * @param {string} pageUrl
 * @returns {null | {id: string, title: string, company: string, location: string,
 *   locations: string[], salary?: object, url: string, description: string}}
 */
export function parseCard(card, pageUrl) {
  const href = card.match(/href="(\/job\/detail\/[^"]+)"/)?.[1];
  if (!href) return null;

  const title = (card.match(/class="job-internship-name">\s*<a[^>]*>(.*?)<\/a>/s)?.[1] ?? '')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!title) return null;

  const company = (card.match(/class="company-name">\s*(.*?)\s*<\/p>/s)?.[1] ?? '').trim();
  const locationBlock = card.match(/class="row-1-item\s+locations">(.*?)<\/p>/s)?.[1] ?? '';
  const locations = [];
  const locRe = /<a[^>]*>([\s\S]*?)<\/a>/g;
  let lm;
  while ((lm = locRe.exec(locationBlock)) !== null) {
    const t = lm[1].replace(/<[^>]+>/g, '').trim();
    if (t) locations.push(t);
  }

  const salaryText = card.match(/class="row-1-item">\s*<i class="ic-16-money">[\s\S]*?<span class="desktop">\s*(.*?)\s*<\/span>/s)?.[1];
  const salary = parseSalaryText(salaryText ?? '');

  const description = (card.match(/class="about_job">[\s\S]*?class="text">\s*(.*?)\s*<\/div>/s)?.[1] ?? '')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

  const id = href.match(/(\d{6,})$/)?.[1] ?? '';
  return {
    id: coerceId(id) ?? '',
    title,
    company: company || '',
    location: locations[0] ?? '',
    locations,
    ...(salary ? { salary } : {}),
    url: assertInternshalaUrl(`${ORIGIN}${href}`),
    description,
  };
}

/**
 * Extract the schema.org JobPosting JSON-LD from a detail page. Exported so
 * the unit test can feed a saved fixture. Returns null when the page has no
 * JobPosting block.
 *
 * @param {string} html
 * @returns {null | { title?: string, description?: string }}
 */
export function parseJobPostingLd(html) {
  const re = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    let data;
    try {
      data = JSON.parse(m[1]);
    } catch {
      continue;
    }
    if (data && typeof data === 'object' && data['@type'] === 'JobPosting') {
      return {
        title: data.title?.trim(),
        description: typeof data.description === 'string' ? htmlToText(data.description).trim() : undefined,
      };
    }
  }
  return null;
}

/**
 * Parse one `/jobs_ajax/` JSON payload into Job[] rows.
 *
 * @param {string} json
 * @param {string} pageUrl
 */
export function parseJobsPayload(json, pageUrl) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error(`internshala: non-JSON payload at ${pageUrl}`);
  }
  const html = data?.internship_list_html;
  if (typeof html !== 'string') {
    throw new Error(`internshala: unexpected payload at ${pageUrl} — missing internship_list_html`);
  }
  const cards = html.split(/<div class="container-fluid individual_internship/).slice(1);
  const rows = [];
  for (const card of cards) {
    const row = parseCard(card, pageUrl);
    if (row) rows.push(row);
  }
  return rows;
}

/**
 * @type {Provider}
 */
export default {
  id: 'internshala',

  detect(entry) {
    /** @type {PortalEntry} */
    const e = entry;
    const probe = e?.careers_url || e?.api || '';
    if (!probe) return null;
    let parsed;
    try {
      parsed = new URL(probe);
    } catch {
      return null;
    }
    // Exact host, or a real subdomain. A hostname-suffix spoof like
    // internshala.com.evil.example must not match.
    const host = parsed.hostname.toLowerCase();
    if (host === TRUSTED_HOST || host.endsWith(`.${TRUSTED_HOST}`)) {
      return { url: listingUrl(1) };
    }
    return null;
  },

  async fetch(entry, ctx) {
    const pages = resolveMaxPages(entry);
    const jobs = [];

    for (let page = 1; page <= pages; page++) {
      const url = filteredListingUrl(page, entry);
      const json = await ctx.fetchText(url, { redirect: 'error' });
      const rows = parseJobsPayload(json, url);
      if (rows.length === 0) break; // page past the last — stop
      jobs.push(...rows);
      if (page < pages) await sleep(PAGE_DELAY_MS, ctx);
    }

    return jobs;
  },
};
