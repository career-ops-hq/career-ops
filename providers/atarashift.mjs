// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

import { markTruncated } from '../lib/board-truncation.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchTextWithRetry, sleep } from './_http.mjs';
import { flattenJsonLd, isJobPosting } from './_json-ld.mjs';
import { normalizeWorkplaceType, workplaceField } from './_workplace-type.mjs';

const SITE_ORIGIN = 'https://atarashift.com';
const TRUSTED_HOST = 'atarashift.com';
const DEFAULT_BOARD_URL = `${SITE_ORIGIN}/jobs`;
const DEFAULT_MAX_PAGES = 100;
const MAX_PAGES_CAP = 300;
const DEFAULT_DETAIL_LIMIT = 80;
const PAGE_DELAY_MS = 180;
const JOB_LINK_RE = /<a[^>]+href="\/jobs\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"/i;

/**
 * Enforce HTTPS and host pinned to atarashift.com to prevent SSRF.
 * @param {string} url
 * @returns {URL}
 */
function assertAtarashiftUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`atarashift: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`atarashift: URL must use HTTPS: ${url}`);
  }
  if (parsed.port !== '') {
    throw new Error(`atarashift: non-default port "${parsed.port}" is not allowed: ${url}`);
  }
  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  if (host !== TRUSTED_HOST) {
    throw new Error(`atarashift: untrusted hostname "${parsed.hostname}" — must be ${TRUSTED_HOST}`);
  }
  return parsed;
}

/**
 * Return the first of entry.careers_url and entry.api that passes the
 * atarashift HTTPS/host check, or null when neither does. A foreign, plain-http,
 * malformed or non-default-port value in one field must not hide the other.
 * @param {any} entry
 * @returns {string | null}
 */
function firstTrustedUrl(entry) {
  for (const candidate of [entry?.careers_url, entry?.api]) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue;
    try {
      assertAtarashiftUrl(candidate);
      return candidate;
    } catch {
      // Not an atarashift.com HTTPS URL — try the next field.
    }
  }
  return null;
}

/**
 * Resolve page cap from ctx.maxPages or entry.max_pages.
 * @param {any} entry
 * @param {any} ctx
 * @returns {number}
 */
function resolveMaxPages(entry, ctx) {
  const raw = ctx?.maxPages ?? entry?.max_pages;
  if (Number.isInteger(raw) && raw > 0) return Math.min(raw, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/**
 * Convert DD/MM/YYYY date string from listing card to epoch milliseconds.
 * @param {string} ddmmyyyy
 * @returns {number | undefined}
 */
function parseSlashDate(ddmmyyyy) {
  const m = String(ddmmyyyy ?? '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return undefined;
  const ts = Date.parse(`${m[3]}-${m[2]}-${m[1]}T00:00:00Z`);
  return Number.isNaN(ts) ? undefined : ts;
}

/**
 * Parse job cards from AtaraShift listing HTML.
 * Exported for unit tests.
 * @param {string} html
 * @returns {Array<{
 *   url: string;
 *   externalId: string;
 *   title: string;
 *   company: string;
 *   location: string;
 *   postedAt?: number;
 *   workplaceType: string;
 *   visaText: string;
 * }>}
 */
export function parseAtarashiftCards(html) {
  const cards = [];
  const cardRe = /<a[^>]+href="(\/jobs\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = cardRe.exec(String(html ?? ''))) !== null) {
    const [, relPath, uuid, bodyHtml] = match;
    const url = `${SITE_ORIGIN}${relPath}`;
    const h3Match = bodyHtml.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    if (!h3Match) continue;
    const titleText = h3Match[1].replace(/<([^>]*)(>?)/g, (tag, body, close) => (close && body ? ' ' : tag));
    const title = decodeEntities(titleText).replace(/\s+/g, ' ').trim();
    if (!title) continue;

    const afterH3 = bodyHtml.slice(h3Match.index + h3Match[0].length);
    const segments = afterH3
      .replace(/<([^>]*)(>?)/g, (tag, body, close) => (close && body ? '\n' : tag))
      .split(/\r?\n/)
      .map((s) => decodeEntities(s).replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    const company = segments[0] || '';
    if (!company) continue;

    const fullText = segments.join(' | ');
    const dateMatch = fullText.match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
    const postedAt = dateMatch ? parseSlashDate(dateMatch[1]) : undefined;

    let location = 'Japan';
    if (dateMatch) {
      const dateIdx = segments.findIndex((s) => s === dateMatch[1]);
      if (dateIdx >= 0 && segments[dateIdx + 1] && !/^¥/.test(segments[dateIdx + 1])) {
        location = segments[dateIdx + 1];
      }
    }

    // Read workplaceType only from dedicated badge segments (never company/location text)
    let workplaceType = '';
    for (const seg of segments.slice(1)) {
      const normalized = normalizeWorkplaceType(seg);
      if (normalized) {
        workplaceType = normalized;
        break;
      }
    }

    const visaParts = [];
    const enM = fullText.match(/EN:\s*([^|]+)/i);
    const jpM = fullText.match(/JP:\s*([^|]+)/i);
    const visaM = fullText.match(/Visa:\s*([^|]+)/i);
    if (enM) visaParts.push(`EN: ${enM[1].trim()}`);
    if (jpM) visaParts.push(`JP: ${jpM[1].trim()}`);
    if (visaM) visaParts.push(`Visa: ${visaM[1].trim()}`);

    cards.push({
      url,
      externalId: uuid,
      title,
      company,
      location,
      postedAt,
      workplaceType,
      visaText: visaParts.join(' | '),
    });
  }
  return cards;
}

/**
 * Extract schema.org JobPosting JSON-LD from an AtaraShift job detail page.
 * Exported for unit tests.
 * @param {string} html
 * @returns {any | null}
 */
export function parseAtarashiftJsonLd(html) {
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(String(html ?? ''))) !== null) {
    try {
      const parsed = JSON.parse(m[1]);
      for (const node of flattenJsonLd(parsed)) {
        if (isJobPosting(node)) return node;
      }
    } catch {
      // Ignore malformed JSON-LD block
    }
  }
  return null;
}

/**
 * Extract employer source URLs for external (non-internal) listings embedded in
 * AtaraShift's listing HTML payload.
 * Exported for unit tests.
 * @param {string} html
 * @returns {Map<string, string>} uuid -> validated employer URL
 */
export function extractAtarashiftSourceUrls(html) {
  /** @type {Map<string, string>} */
  const map = new Map();
  const normalized = String(html ?? '').replace(/\\"/g, '"');
  const entryRe = /"id":"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/gi;
  let match;
  while ((match = entryRe.exec(normalized)) !== null) {
    const uuid = match[1].toLowerCase();
    // Bounded slice avoids scanning across unrelated records in the flight payload.
    const nextIdx = normalized.indexOf('"created_at"', match.index);
    const end = nextIdx > match.index ? nextIdx : Math.min(normalized.length, match.index + 8000);
    const chunk = normalized.slice(match.index, end);
    const extMatch = chunk.match(/"is_internal":false\s*,\s*"source_url":"(https:\/\/[^"]+)"/);
    if (!extMatch) continue;
    try {
      const parsed = new URL(extMatch[1]);
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
        map.set(uuid, parsed.toString());
      }
    } catch {
      // Ignore malformed source_url
    }
  }
  return map;
}

/**
 * Build paginated URL with ?page=N.
 * @param {string} baseUrl
 * @param {number} page
 * @returns {string}
 */
function buildPageUrl(baseUrl, page) {
  const u = assertAtarashiftUrl(baseUrl);
  if (u.pathname === '' || u.pathname === '/') {
    u.pathname = '/jobs';
  }
  u.searchParams.set('page', String(page));
  return u.toString();
}

/** @type {Provider} */
export default {
  id: 'atarashift',

  detect(entry) {
    const trusted = firstTrustedUrl(entry);
    if (trusted) return { url: trusted };
    if (entry?.provider === 'atarashift') {
      return { url: entry.careers_url || entry.api || DEFAULT_BOARD_URL };
    }
    return null;
  },

  async fetch(entry, ctx) {
    const baseUrl = firstTrustedUrl(entry) || entry?.careers_url || entry?.api || DEFAULT_BOARD_URL;
    assertAtarashiftUrl(baseUrl);

    const maxPages = resolveMaxPages(entry, ctx);
    const seen = new Set();
    const collected = [];
    let stoppedByCap = false;

    for (let page = 1; page <= maxPages; page++) {
      const pageUrl = buildPageUrl(baseUrl, page);
      const html = await fetchTextWithRetry(ctx, pageUrl, { redirect: 'error' });
      const cards = parseAtarashiftCards(html);
      const sourceUrls = extractAtarashiftSourceUrls(html);
      if (cards.length === 0) {
        if (page === 1 && JOB_LINK_RE.test(String(html ?? ''))) {
          throw new Error('atarashift: posting links present on page 1 but 0 cards parsed (markup may have changed)');
        }
        break;
      }

      let addedOnPage = 0;
      for (const c of cards) {
        if (seen.has(c.url)) continue;
        seen.add(c.url);
        const sourceUrl = sourceUrls.get(c.externalId.toLowerCase());
        collected.push({ ...c, jobUrl: sourceUrl || c.url });
        addedOnPage++;
      }
      if (addedOnPage === 0) break;

      if (page === maxPages) {
        stoppedByCap = true;
        break;
      }
      await (ctx.sleep ? ctx.sleep(PAGE_DELAY_MS) : sleep(PAGE_DELAY_MS));
    }

    const fetchDetailsEnabled = entry?.atarashift?.fetchDetails === true;
    const isProbe = ctx?.maxPages != null && ctx.maxPages <= 2;
    const rawDetailLimit = entry?.atarashift?.detailLimit ?? entry?.detail_limit;
    const detailLimit = Number.isInteger(rawDetailLimit) && rawDetailLimit >= 0
      ? rawDetailLimit
      : DEFAULT_DETAIL_LIMIT;

    let detailFetched = 0;
    /** @type {Job[]} */
    const jobs = [];

    for (const c of collected) {
      let description = '';
      let postedAt = c.postedAt;
      let company = c.company;
      let location = c.location;

      const wanted = typeof ctx?.titleWanted === 'function' ? ctx.titleWanted(c.title) : true;
      if (fetchDetailsEnabled && !isProbe && wanted && detailFetched < detailLimit) {
        detailFetched++;
        try {
          const detailHtml = await fetchTextWithRetry(ctx, c.url, { redirect: 'error' });
          const ld = parseAtarashiftJsonLd(detailHtml);
          if (ld) {
            if (ld.description) {
              description = htmlToText(decodeEntities(String(ld.description)), { cap: Infinity });
            }
            if (ld.datePosted) {
              const ts = Date.parse(String(ld.datePosted));
              if (!Number.isNaN(ts)) postedAt = ts;
            }
            if (ld.hiringOrganization?.name) {
              company = decodeEntities(String(ld.hiringOrganization.name)).trim() || company;
            }
            const region = ld.jobLocation?.address?.addressRegion;
            const country = ld.jobLocation?.address?.addressCountry;
            if (region || country) {
              location = [region, country].filter(Boolean).join(', ');
            }
          }
        } catch {
          // Keep list-level metadata if detail page fetch fails after retries
        } finally {
          await (ctx.sleep ? ctx.sleep(100) : sleep(100));
        }
      }

      /** @type {Job} */
      const job = {
        title: c.title,
        url: c.jobUrl,
        company,
        location,
        ...(postedAt !== undefined ? { postedAt } : {}),
        ...(description ? { description } : {}),
        ...(c.visaText ? { visaText: c.visaText } : {}),
        ...workplaceField(c.workplaceType),
      };
      jobs.push(job);
    }

    if (stoppedByCap) {
      console.warn(`[atarashift] Reached page cap (${maxPages}); results may be incomplete.`);
      markTruncated(jobs, 'page-cap');
    }

    return jobs;
  },
};
