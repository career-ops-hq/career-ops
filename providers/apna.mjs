// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').PortalEntry} PortalEntry */
/**
 * Apna provider — India's mass-employment job board (jobs board).
 *
 * Source type: server-rendered HTML (zero-auth); no JSON API.
 * Verified live 2026-12:
 *   - Listing: https://apna.co/jobs (+ `?page=N` for N >= 2), fully
 *     server-rendered; each page carries ~25-30 job cards.
 *   - Pagination: distinct cards per page (verified pages 1-5: 25 new each).
 *     A page past the end returns no cards (empty tail).
 *   - Each card `<a data-testid="job-card">` carries: job title (first heading),
 *     company (first span), location (second span), salary text (span with ₹),
 *     work model ("Work from Office" / "Work from Home" / "Hybrid"),
 *     employment type ("Full Time" / "Part Time" / "Internship"), and
 *     experience ("Min. N years").
 *   - Detail pages embed a schema.org JobPosting JSON-LD under
 *     `<script id="jdp-job-schema" type="application/ld+json">` — title, full
 *     description, hiringOrganization, jobLocation, baseSalary (unitText MONTH),
 *     datePosted, validThrough, employmentType, skills, experienceRequirements.
 *     Not fetched on the default single-pass path (zero-token scanner rules).
 *
 * The default scan walks pages until the empty tail, satisfying the
 * complete-inventory rule for this source. `max_pages` on the entry is the
 * independent hard ceiling.
 *
 * Wire in via a `job_boards:` entry with `provider: apna`.
 */

import { coerceId } from './_ids.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchTextWithRetry, sleep } from './_http.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const ORIGIN = 'https://apna.co';
const TRUSTED_HOST = 'apna.co';

// Observed pages all render 25 cards; the board runs to roughly page 20.
const DEFAULT_MAX_PAGES = 20;
const MAX_PAGES_CAP = 50;

// Polite pacing; matches the board's interactive browsing tempo.
const PAGE_DELAY_MS = 800;

// List-page salary text is monthly (₹50,000 - ₹1,49,999 on the card matches
// the detail JSON-LD baseSalary with unitText MONTH). Annualize x12 so the
// normalized row speaks the Job.salary contract (period: 'year').
const MONTHS_PER_YEAR = 12;

/** @param {string} url */
function assertApnaUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`apna: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`apna: URL must use HTTPS: ${url}`);
  }
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(`apna: untrusted hostname "${parsed.hostname}" — must be ${TRUSTED_HOST}`);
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
  return page <= 1 ? `${ORIGIN}/jobs` : `${ORIGIN}/jobs?page=${page}`;
}

/** Map the card's work-model span to the normalized workplace type.
 * @param {string} span
 */
function workplaceFromSpan(span) {
  const s = span.toLowerCase().trim();
  if (s === 'work from home') return 'remote';
  if (s === 'work from office') return 'onsite';
  if (s === 'hybrid') return 'hybrid';
  return undefined;
}

/** Map the card's employment-type span to the normalized employment type.
 * Matches only a standalone type span, never a broader string — a company
 * named "Contract Staffing Ltd" must not turn a full-time job into a contract.
 * @param {string} span
 */
function employmentFromSpan(span) {
  const s = span.toLowerCase().replace(/\s+/g, ' ').trim();
  if (s === 'full time') return 'full_time';
  if (s === 'part time') return 'part_time';
  if (s === 'internship') return 'internship';
  if (s === 'contract') return 'contract';
  if (s === 'temporary') return 'temporary';
  return undefined;
}

/**
 * Parse a salary string like "₹50,000 - ₹1,49,999" (monthly, per the board's
 * own convention) into the Job.salary shape, annualized. Only the supported
 * comma-grouped integer notation is matched as a whole; any other notation
 * returns undefined rather than a wrong range.
 *
 * @param {string} text
 * @returns {{min: number, max: number, currency: string, period: string} | undefined}
 */
export function parseSalaryText(text) {
  const raw = String(text ?? '').replace(/[₹\u20b9]/g, '').trim();
  if (!raw) return undefined;
  const m = raw.match(/^(\d[\d,]*)\s*-\s*(\d[\d,]*)$/);
  if (!m) return undefined;
  const minRaw = Number(m[1].replace(/,/g, ''));
  const maxRaw = Number(m[2].replace(/,/g, ''));
  if (!Number.isFinite(minRaw) || !Number.isFinite(maxRaw) || minRaw < 0 || maxRaw < 0) return undefined;
  const min = minRaw * MONTHS_PER_YEAR;
  const max = maxRaw * MONTHS_PER_YEAR;
  return {
    min: Math.min(min, max),
    max: Math.max(min, max),
    currency: 'INR',
    period: 'year',
  };
}

/**
 * Parse one job-card HTML fragment into a normalized Job row. Exported for the
 * unit test to feed fixtures. Returns null when the card has no job detail
 * href, no title, or no company name after normalization.
 *
 * @param {string} card
 * @param {string} pageUrl
 * @returns {null | {id: string, title: string,
 *   company: string, location: string, locations?: string[], salary?: object,
 *   workplaceType?: 'remote' | 'hybrid' | 'onsite', employmentType?: string,
 *   url: string}}
 */
export function parseCard(card, pageUrl) {
  const href = card.match(/href="(\/job\/[^"]+)"/)?.[1];
  if (!href) return null;

  const title = decodeEntities(
    (card.match(/<h[1-6][^>]*>\s*(.*?)\s*<\/h[1-6]>/s)?.[1] ?? '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' '),
  ).trim();
  if (!title) return null;

  const spans = [];
  const spanRe = /<span[^>]*>([\s\S]*?)<\/span>/g;
  let sm;
  while ((sm = spanRe.exec(card)) !== null) {
    const t = decodeEntities(sm[1].replace(/<[^>]+>/g, '').trim());
    spans.push(t); // keep positions; whitespace-only company must still block the row
  }
  const company = spans[0] ?? '';
  if (!company) return null; // a job row without an employer is not usable

  const location = spans[1] ?? '';
  const salaryText = spans.find((s) => s.includes('₹'));
  const salary = parseSalaryText(salaryText ?? '');
  // Work model and employment type come from their own dedicated spans; the
  // company span (spans[0]) is excluded so a name like "Contract Staffing Ltd"
  // cannot be mistaken for an employment type.
  const detailSpans = spans.slice(1);
  const workplaceType = workplaceFromSpan(
    detailSpans.find((s) => /^work from (office|home)$/i.test(s.trim()) || /^hybrid$/i.test(s.trim())) ?? '',
  );
  const employmentType = employmentFromSpan(
    detailSpans.find((s) => /^(full|part)\s*time$|^internship$|^contract$|^temporary$/i.test(s.replace(/\s+/g, ' ').trim())) ?? '',
  );

  const id = href.match(/(\d{6,})$/)?.[1] ?? '';

  return {
    id: coerceId(id) ?? '',
    title,
    company,
    location,
    locations: location ? [location] : undefined,
    ...(salary ? { salary } : {}),
    ...(workplaceType ? { workplaceType } : {}),
    ...(employmentType ? { employmentType } : {}),
    url: assertApnaUrl(`${ORIGIN}${href}`),
  };
}

/**
 * Extract the schema.org JobPosting JSON-LD from a detail page (the
 * `#jdp-job-schema` script). Exported so the unit test can feed a saved
 * fixture. Returns null when the page has no JobPosting block.
 *
 * @param {string} html
 * @returns {null | { title?: string, description?: string, company?: string,
 *   location?: string, salary?: object, url?: string }}
 */
export function parseJobPostingLd(html) {
  const re = /<script[^>]*id="jdp-job-schema"[^>]*>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    let data;
    try {
      data = JSON.parse(m[1]);
    } catch {
      continue;
    }
    if (data && typeof data === 'object' && data['@type'] === 'JobPosting') {
      const address = data.jobLocation?.address ?? {};
      const baseSalary = data.baseSalary?.value ?? {};
      const min = Number(baseSalary.minValue);
      const max = Number(baseSalary.maxValue);
      const salary =
        Number.isFinite(min) && Number.isFinite(max) && min >= 0 && max >= 0
          ? {
              min: Math.min(min, max) * MONTHS_PER_YEAR,
              max: Math.max(min, max) * MONTHS_PER_YEAR,
              currency: typeof data.baseSalary?.currency === 'string' ? data.baseSalary.currency : 'INR',
              period: 'year',
            }
          : undefined;
      return {
        title: typeof data.title === 'string' ? data.title.trim() : undefined,
        description: typeof data.description === 'string' ? htmlToText(data.description).trim() : undefined,
        company: typeof data.hiringOrganization?.name === 'string' ? data.hiringOrganization.name.trim() : undefined,
        location: address.streetAddress ? String(address.streetAddress).trim() : address.addressLocality ? String(address.addressLocality).trim() : undefined,
        ...(salary ? { salary } : {}),
        url: typeof data.url === 'string' ? data.url.trim() : undefined,
      };
    }
  }
  return null;
}

/**
 * Parse a `/jobs` listing HTML page into Job[] rows. Returns { rows, rawCount }
 * where rawCount is the number of job-card wrappers in the source page — the
 * stop condition for pagination should use rawCount, not the number of
 * successfully normalized rows (malformed cards must not end the walk early).
 *
 * @param {string} html
 * @param {string} pageUrl
 * @returns {{rows: Array<NonNullable<ReturnType<typeof parseCard>>>, rawCount: number}}
 */
export function parseListingHtml(html, pageUrl) {
  const cards = html.split(/data-testid="job-card"/).slice(1);
  // If the response has posting-shaped detail links but no recognizable card
  // wrapper, that is markup drift we should surface, not read as empty.
  if (cards.length === 0 && /href="\/job\//.test(html)) {
    throw new Error(`apna: job-shaped links but no card wrappers at ${pageUrl} — markup changed`);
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
  id: 'apna',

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
    // apna.co.evil.example must not match.
    const host = parsed.hostname.toLowerCase();
    if (host !== TRUSTED_HOST && !host.endsWith(`.${TRUSTED_HOST}`)) return null;
    return { url: listingUrl(1) };
  },

  async fetch(entry, ctx) {
    const entryMax = resolveMaxPages(entry);
    // A positive integer ctx.maxPages (probe budget) also caps the walk;
    // fractional or non-integer values are ignored (they would skip the
    // truncation marker on the final partial page).
    const ctxMax = typeof ctx?.maxPages === 'number' && Number.isInteger(ctx.maxPages) && ctx.maxPages > 0
      ? ctx.maxPages
      : Infinity;
    const pages = Math.min(entryMax, ctxMax);
    const jobs = [];
    let stoppedAtEmpty = false;
    let stoppedAtRepeat = false;
    let stoppedAtBudget = false;
    const seenUrls = new Set();

    for (let page = 1; page <= pages; page++) {
      const url = listingUrl(page);
      const html = await fetchTextWithRetry(ctx, url, { redirect: 'error' });
      const { rows, rawCount } = parseListingHtml(html, url);
      if (rawCount === 0) {
        stoppedAtEmpty = true; // natural end of the board
        break;
      }
      // A page with zero normalized rows is not proof of repetition — every
      // card may simply have failed normalization. Keep walking so valid jobs
      // on later pages are still reached. Repetition is proven only when parsed
      // rows exist and every one was already seen.
      if (rows.length > 0) {
        const fresh = rows.filter((r) => !seenUrls.has(r.url));
        if (fresh.length === 0) {
          stoppedAtRepeat = true;
          break;
        }
        for (const r of fresh) seenUrls.add(r.url);
        jobs.push(...fresh);
      }
      if (page === pages) {
        stoppedAtBudget = true; // the walk used its whole page budget
      } else {
        await sleep(PAGE_DELAY_MS, ctx);
      }
    }

    // Truncation is real when a page budget ended the walk with more board
    // available — whether the entry's max_pages or the context probe budget.
    // Natural stops (empty tail, repeated page) stay unmarked.
    if (!stoppedAtEmpty && !stoppedAtRepeat && stoppedAtBudget) {
      const budgetName = pages === entryMax ? 'max_pages' : 'ctx.maxPages (probe budget)';
      console.warn(
        `⚠️  apna: ${entry?.name ?? ''} truncated at ${budgetName}=${pages} (${jobs.length} jobs) — raise max_pages to walk further`,
      );
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }

    return /** @type {import('./_types.js').Job[]} */ (jobs);
  },
};
