// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { sleep } from './_http.mjs';
import { flattenJsonLd, isJobPosting } from './_json-ld.mjs';
import { workplaceField } from './_workplace-type.mjs';

const SITE_ORIGIN = 'https://atarashift.com';
const TRUSTED_HOST = 'atarashift.com';
const DEFAULT_BOARD_URL = `${SITE_ORIGIN}/jobs`;
const DEFAULT_MAX_PAGES = 100;
const MAX_PAGES_CAP = 300;
const DEFAULT_DETAIL_LIMIT = 80;
const PAGE_DELAY_MS = 180;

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
  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  if (host !== TRUSTED_HOST) {
    throw new Error(`atarashift: untrusted hostname "${parsed.hostname}" — must be ${TRUSTED_HOST}`);
  }
  return parsed;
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
 *   salary: string;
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
    const title = decodeEntities(h3Match[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!title) continue;

    const afterH3 = bodyHtml.slice(h3Match.index + h3Match[0].length);
    const segments = afterH3
      .replace(/<[^>]+>/g, '\n')
      .split(/\r?\n/)
      .map((s) => decodeEntities(s).replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    const company = segments[0] || '';
    if (!company) continue;

    const fullText = segments.join(' | ');
    const dateMatch = fullText.match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
    const postedAt = dateMatch ? parseSlashDate(dateMatch[1]) : undefined;

    const salMatch = fullText.match(/¥\s*[\d.]+\s*[MK]\s*-\s*¥\s*[\d.]+\s*[MK]/i);
    const salary = salMatch ? salMatch[0].replace(/\s+/g, ' ').trim() : '';

    let location = 'Japan';
    if (dateMatch) {
      const dateIdx = segments.findIndex((s) => s === dateMatch[1]);
      if (dateIdx >= 0 && segments[dateIdx + 1] && !/^¥/.test(segments[dateIdx + 1])) {
        location = segments[dateIdx + 1];
      }
    }

    let workplaceType = '';
    if (/\bRemote\b/i.test(fullText)) workplaceType = 'remote';
    else if (/\bHybrid\b/i.test(fullText)) workplaceType = 'hybrid';
    else if (/\bOn-?site\b/i.test(fullText)) workplaceType = 'onsite';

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
      salary,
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
 * Build paginated URL with ?page=N.
 * @param {string} baseUrl
 * @param {number} page
 * @returns {string}
 */
function buildPageUrl(baseUrl, page) {
  const u = assertAtarashiftUrl(baseUrl);
  u.searchParams.set('page', String(page));
  return u.toString();
}

/** @type {Provider} */
export default {
  id: 'atarashift',

  detect(entry) {
    if (entry?.provider === 'atarashift') {
      return { url: entry.careers_url || DEFAULT_BOARD_URL };
    }
    const raw = String(entry?.careers_url || entry?.api || '');
    if (/^https?:\/\/(?:www\.)?atarashift\.com(?:\/|$)/i.test(raw)) {
      return { url: raw };
    }
    return null;
  },

  async fetch(entry, ctx) {
    const baseUrl = entry?.careers_url || DEFAULT_BOARD_URL;
    assertAtarashiftUrl(baseUrl);

    const maxPages = resolveMaxPages(entry, ctx);
    const seen = new Set();
    const collected = [];

    for (let page = 1; page <= maxPages; page++) {
      const pageUrl = buildPageUrl(baseUrl, page);
      const html = await ctx.fetchText(pageUrl, { redirect: 'error' });
      const cards = parseAtarashiftCards(html);
      if (cards.length === 0) break;

      let addedOnPage = 0;
      for (const c of cards) {
        if (seen.has(c.url)) continue;
        seen.add(c.url);
        collected.push(c);
        addedOnPage++;
      }
      if (addedOnPage === 0) break;
      if (page < maxPages) {
        await (ctx.sleep ? ctx.sleep(PAGE_DELAY_MS) : sleep(PAGE_DELAY_MS));
      }
    }

    const detailLimit = Number.isInteger(entry?.detail_limit) && entry.detail_limit > 0
      ? entry.detail_limit
      : DEFAULT_DETAIL_LIMIT;
    const skipDetails = Boolean(ctx?.maxPages && ctx.maxPages <= 2);

    let detailFetched = 0;
    /** @type {Job[]} */
    const jobs = [];

    for (const c of collected) {
      let description = '';
      let postedAt = c.postedAt;
      let company = c.company;
      let location = c.location;

      const wanted = typeof ctx?.titleWanted === 'function' ? ctx.titleWanted(c.title) : true;
      if (!skipDetails && wanted && detailFetched < detailLimit) {
        detailFetched++;
        try {
          const detailHtml = await ctx.fetchText(c.url, { redirect: 'error' });
          const ld = parseAtarashiftJsonLd(detailHtml);
          if (ld) {
            if (ld.description) {
              description = htmlToText(decodeEntities(String(ld.description)));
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
          await (ctx.sleep ? ctx.sleep(100) : sleep(100));
        } catch {
          // Keep list-level metadata if detail page fetch fails
        }
      }

      /** @type {Job} */
      const job = {
        title: c.title,
        url: c.url,
        company,
        location,
        ...(postedAt ? { postedAt } : {}),
        ...(description ? { description } : {}),
        ...(c.visaText ? { visaText: c.visaText } : {}),
        ...workplaceField(c.workplaceType),
      };
      jobs.push(job);
    }

    return jobs;
  },
};
