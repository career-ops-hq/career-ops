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
 *     skills, and an "about job" teaser. The teaser is NOT the description,
 *     and is not used as one.
 *   - Detail pages embed a schema.org JobPosting JSON-LD (title + full
 *     description) — see parseJobPostingLd; not fetched on the default
 *     single-pass path.
 *
 * The default scan runs to the documented end of the board (the fetch loop
 * stops at the first empty page), satisfying the complete-inventory rule for
 * this source. `max_pages` on the entry is the independent hard ceiling.
 *
 * Wire in via a `job_boards:` entry with `provider: internshala`.
 */

import { coerceId } from './_ids.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchTextWithRetry, sleep } from './_http.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const ORIGIN = 'https://internshala.com';
const TRUSTED_HOST = 'internshala.com';
const INVENTORY_ROUTE = '/internships_ajax/'; // separate source, out of scope

// The full inventory is ~139 pages. The loop stops at the first empty page, so
// a default at the cap walks to the true end of the board without extra
// requests beyond it. max_pages on an entry still lowers (or can't raise above
// this) the ceiling.
const DEFAULT_MAX_PAGES = 200;
const MAX_PAGES_CAP = 200; // hard ceiling even for an explicit max_pages
// Pacing honors the site's robots.txt Crawl-delay (1s and 5s entries, observed
// 2026-11-26); 1s keeps a default scan polite.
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
 * Whether one configured URL is this provider's board: exact internshala.com
 * host (or a real subdomain), and not the separate internships source.
 * @param {unknown} raw
 * @returns {boolean}
 */
function isInternshalaBoardUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return false;
  }
  // URL-pattern detection only claims HTTPS candidates; http:/ftp: must fall
  // through (the fetch path always uses the fixed HTTPS origin).
  if (parsed.protocol !== 'https:') return false;
  // Exact host, or a real subdomain. A hostname-suffix spoof like
  // internshala.com.evil.example must not match.
  const host = parsed.hostname.toLowerCase();
  if (host !== TRUSTED_HOST && !host.endsWith(`.${TRUSTED_HOST}`)) return false;
  // The internships board is a separate source (out of scope) — do not claim
  // it. /jobs and /jobs_ajax/ are this provider's routes.
  const path = parsed.pathname;
  if (path.includes(INVENTORY_ROUTE) || path.startsWith('/internships')) return false;
  return true;
}

/**
 * Build the optional category/keyword + city filter path segment, mirroring
 * the URLs the board's own search form generates (verified live 2026-11):
 *   - keyword/category:  `/jobs_ajax/<slug>-jobs/`
 *   - location only:      `/jobs_ajax/jobs-in-<city>/`
 *   - both:               `/jobs_ajax/<slug>-jobs-in-<city>/`
 * Empty when neither is configured (full board). Each segment is URL-encoded.
 * @param {PortalEntry & { searchKeywords?: string, searchLocation?: string }} [entry]
 */
export function filterPath(entry) {
  const kw = String(entry?.searchKeywords ?? '').trim().replace(/\s+/g, '-').toLowerCase();
  const loc = String(entry?.searchLocation ?? '').trim().replace(/\s+/g, '-').toLowerCase();
  if (!kw && !loc) return '';
  const base = kw ? `${encodeURIComponent(kw)}-jobs` : 'jobs';
  return loc ? `/${base}-in-${encodeURIComponent(loc)}` : `/${base}`;
}

/** @param {number} page @param {PortalEntry & { searchKeywords?: string, searchLocation?: string }} [entry] */
function filteredListingUrl(page, entry) {
  const f = filterPath(entry);
  if (!f) return listingUrl(page);
  return page <= 1 ? `${ORIGIN}/jobs_ajax${f}/` : `${ORIGIN}/jobs_ajax${f}/page-${page}/`;
}

/**
 * Parse a salary string like "₹ 2,40,000 - 3,60,000" (with an optional
 * "/year" "/month" interval) into the Job.salary shape, annualized. Only the
 * supported comma-grouped integer notation is matched as a whole; any other
 * notation (e.g. decimals like "₹ 2.4 - 3.6 LPA") returns undefined rather than
 * a wrong range.
 *
 * @param {string} text
 * @returns {{min: number, max: number, currency: string, period: string} | undefined}
 */
export function parseSalaryText(text) {
  const raw = String(text ?? '').replace(/[₹\u20b9]/g, '').trim();
  if (!raw) return undefined;
  const m = raw.match(/^(\d[\d,]*)\s*-\s*(\d[\d,]*)\s*(?:\/(year|month|hour))?$/i);
  if (!m) return undefined;
  const minRaw = Number(m[1].replace(/,/g, ''));
  const maxRaw = Number(m[2].replace(/,/g, ''));
  if (!Number.isFinite(minRaw) || !Number.isFinite(maxRaw) || minRaw < 0 || maxRaw < 0) return undefined;
  const multiplier = INTERVAL_MULTIPLIERS[/** @type {keyof typeof INTERVAL_MULTIPLIERS} */ (
    (m[3] ?? 'year').toLowerCase()
  )];
  if (!multiplier) return undefined;
  const min = minRaw * multiplier;
  const max = maxRaw * multiplier;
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
 * detail href, no title, or no employer name after normalization. The card's
 * "about job" teaser is not a description and is not used as one.
 *
 * @param {string} card
 * @param {string} pageUrl
 * @returns {null | {id: string, listingIdentity?: {ats_provider: string, board_slug: string, posting_id: string}, title: string,
 *   company: string, location: string, locations: string[], salary?: object,
 *   url: string}}
 */
export function parseCard(card, pageUrl) {
  const href = card.match(/href="(\/job\/detail\/[^"]+)"/)?.[1];
  if (!href) return null;

  const title = decodeEntities(
    (card.match(/class="job-internship-name">\s*<a[^>]*>(.*?)<\/a>/s)?.[1] ?? '')
      .replace(/<([^>]*)(>?)/g, (tag, body, close) => (close && body ? ' ' : tag)).replace(/\s+/g, ' '),
  ).trim();
  if (!title) return null;

  const company = decodeEntities(
    (card.match(/class="company-name">\s*(.*?)\s*<\/p>/s)?.[1] ?? '')
      .replace(/<([^>]*)(>?)/g, (tag, body, close) => (close && body ? '' : tag)).replace(/\s+/g, ' '),
  ).trim();
  if (!company) return null; // a job row without an employer is not usable

  const locationBlock = card.match(/class="row-1-item\s+locations">(.*?)<\/p>/s)?.[1] ?? '';
  const locations = [];
  const locRe = /<a[^>]*>([\s\S]*?)<\/a>/g;
  let lm;
  while ((lm = locRe.exec(locationBlock)) !== null) {
    const t = decodeEntities(lm[1].replace(/<([^>]*)(>?)/g, (tag, body, close) => (close && body ? '' : tag)).trim());
    if (t) locations.push(t);
  }
  const location = locations[0] ?? '';

  const salaryText = card.match(/class="row-1-item">\s*<i class="ic-16-money">[\s\S]*?<span class="desktop">\s*(.*?)\s*<\/span>/s)?.[1];
  const salary = parseSalaryText(salaryText ?? '');

  const id = href.match(/(\d{6,})$/)?.[1] ?? '';
  const internshipId = card.match(/internshipId="(\d+)"/)?.[1];
  const listingIdentity = internshipId
    ? { ats_provider: 'internshala', board_slug: 'jobs', posting_id: internshipId }
    : undefined;

  const row = {
    id: coerceId(id) ?? '',
    title,
    company,
    location,
    locations,
    ...(salary ? { salary } : {}),
    ...(listingIdentity ? { listingIdentity } : {}),
    url: assertInternshalaUrl(`${ORIGIN}${href}`),
  };
  return row;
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
 * Parse one `/jobs_ajax/` JSON payload into Job[] rows. Returns { rows,
 * rawCount } where rawCount is the number of card wrappers in the source
 * page — the stop condition for pagination should use rawCount, not the
 * number of successfully normalized rows (malformed cards must not end the
 * walk early).
 *
 * @param {string} json
 * @param {string} pageUrl
 * @returns {{rows: Array<NonNullable<ReturnType<typeof parseCard>>>, rawCount: number}}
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
  // If the response has posting-shaped detail links but no recognizable card
  // wrapper, that is a markup drift we should surface, not read as empty.
  if (cards.length === 0 && /href="\/job\/detail\//.test(html)) {
    throw new Error(`internshala: posting-shaped links but no card wrappers at ${pageUrl} — markup changed`);
  }
  const rows = [];
  for (const card of cards) {
    const row = parseCard(card, pageUrl);
    if (row) rows.push(row);
  }
  return { rows, rawCount: cards.length };
}

/**
 * @type {Provider}
 */
export default {
  id: 'internshala',

  detect(entry) {
    /** @type {PortalEntry} */
    const e = entry;
    // Validate each candidate URL on its own: an unusable careers_url (foreign
    // host, malformed, or the out-of-scope internships board) must not hide a
    // valid api, and a valid careers_url keeps precedence.
    if (isInternshalaBoardUrl(e?.careers_url)) return { url: listingUrl(1) };
    if (isInternshalaBoardUrl(e?.api)) return { url: listingUrl(1) };
    return null;
  },

  async fetch(entry, ctx) {
    const entryMax = resolveMaxPages(entry);
    // A positive ctx.maxPages (probe budget) also caps the walk.
    const ctxMax = typeof ctx?.maxPages === 'number' && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const pages = Math.min(entryMax, ctxMax);
    const jobs = [];
    let stoppedAtEmpty = false;

    for (let page = 1; page <= pages; page++) {
      const url = filteredListingUrl(page, entry);
      const json = await fetchTextWithRetry(ctx, url, { redirect: 'error' });
      const { rows, rawCount } = parseJobsPayload(json, url);
      if (rawCount === 0) {
        stoppedAtEmpty = true; // natural end of the board
        break;
      }
      jobs.push(...rows);
      if (page < pages) await sleep(PAGE_DELAY_MS, ctx);
    }

    // Truncation is only real when the page ceiling stopped us with more board
    // available; a scan that reached the empty tail is complete.
    if (!stoppedAtEmpty && pages === entryMax && pages >= MAX_PAGES_CAP) {
      console.warn(
        `⚠️  internshala: ${entry?.name ?? ''} truncated at max_pages=${pages} (${jobs.length} jobs) — raise max_pages or narrow with searchKeywords/searchLocation`,
      );
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }

    return /** @type {import('./_types.js').Job[]} */ (jobs);
  },
};
