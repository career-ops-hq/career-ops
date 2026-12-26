// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { markTruncated } from '../lib/board-truncation.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { sleep } from './_http.mjs';

// Rheinmetall provider — single-company (like ibm.mjs / dassault.mjs). The
// public vacancy list at https://www.rheinmetall.com/{lang}/career/vacancies is
// a Nuxt app whose job cards are SERVER-RENDERED into the HTML — plain
// `?page=N` pagination works over bare HTTP (verified: distinct postings per
// page, ~10 unique jobs/page, "of 1348" total at time of writing). No XHR API
// is exposed; the underlying Cornerstone TalentLink tenant
// (rheinmetall.recruitmentplatform.com) has no anonymous REST endpoint either
// (apply-app/fo/srp probes all 404), so parsing the SSR list is the zero-token
// path.
//
// Card markup (one card per posting, three <a> copies of the same link inside):
//   <div class="flex gap-0.5 group">
//     <a href="/en/job/{slug}/{id}" …>…</a>
//     … <div class="text-sm font-bold md:text-xl mb-2">{Title}</div> …
//     … <div class="flex flex-wrap mr-6"> {Company GmbH} | {City} </div> …
//   </div>
// We split on the card wrapper and read each field within one card only —
// pairing fields across card boundaries (the naive regex approach) attributes
// the NEXT card's title to the previous card's id.
//
// The list carries no posting date; postedAt is omitted (consumers treat an
// absent date as "unknown", never as stale).

const MAX_PAGES = 150; // safety cap (~1350 postings at 10/page); tune via entry.max_pages
const MAX_JOBS = 1500; // cap total postings pulled
const PAGE_DELAY_MS = 150; // polite pacing — full walks are >100 sequential requests

/** @param {string} s */
function clean(s) {
  return decodeEntities(s.replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
}

/** Resolve the list URL (entry.api / careers_url) or the /en default. */
export function resolveListUrl(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const rawApi = typeof entry.api === 'string' ? entry.api.trim() : '';
  const rawCareers = typeof entry.careers_url === 'string' ? entry.careers_url.trim() : '';
  const raw = rawApi || rawCareers;
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.port) return null;
    const host = u.hostname.replace(/\.+$/, '').toLowerCase();
    if (host !== 'rheinmetall.com' && !host.endsWith('.rheinmetall.com')) return null;
    // The apex 301s to www and http 301s to https (same registrable domain). Pin
    // both here so the transport's redirect:'error' never refuses a URL detect() accepts.
    u.hostname = host === 'rheinmetall.com' ? 'www.rheinmetall.com' : host;
    u.protocol = 'https:';
    if (/\/career\/vacancies\/?$/.test(u.pathname)) return `${u.origin}${u.pathname.replace(/\/$/, '')}`;
    // Any other rheinmetall.com URL (e.g. the branded career hub) → EN default.
    return `${u.origin}/en/career/vacancies`;
  } catch {
    return null;
  }
}

/**
 * Parse one SSR vacancy page into raw {id, title, url, location} records.
 * @param {string} html @param {string} origin
 */
export function parseVacancies(html, origin) {
  if (typeof html !== 'string') return [];
  const out = [];
  const seen = new Set();
  // Card wrapper split; slice(0) is the page head before the first card.
  const blocks = html.split(/<div class="flex gap-0\.5 group">/).slice(1);
  for (const block of blocks) {
    const link = block.match(/href="(\/[a-z]{2}\/job\/[^"]+\/(\d+))"/);
    if (!link) continue;
    const id = link[2];
    if (seen.has(id)) continue;
    // Title div: the md:text-xl card headline. Fall back to the URL slug when
    // the markup shifts, so a styling change degrades titles instead of
    // dropping postings.
    const titleM = block.match(/md:text-xl[^"]*">([\s\S]*?)<\/div>/);
    let title;
    if (titleM) {
      title = clean(titleM[1]);
    } else {
      // Fallback: reconstruct the title from the URL slug. decodeURIComponent
      // throws URIError on a malformed percent-sequence in the scraped href, so
      // decode defensively — a bad link falls back to its raw slug instead of
      // aborting the whole page's parse loop.
      const slug = link[1].split('/')[3] || '';
      let decoded;
      try { decoded = decodeURIComponent(slug); } catch { decoded = slug; }
      title = clean(decoded.replace(/_/g, ' '));
    }
    if (!title) continue;
    // "{Company GmbH} | {City}" line; the city is what location filters need.
    const orgM = block.match(/class="flex flex-wrap mr-6">([\s\S]*?)<\/div>/);
    const org = orgM ? clean(orgM[1]) : '';
    const city = org.includes('|') ? org.split('|').pop().trim() : '';
    seen.add(id);
    out.push({ id, title, url: origin + link[1], location: city });
  }
  return out;
}

/** Resolve the page cap: positive integer `max_pages`, else default. */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES);
  return MAX_PAGES;
}

/** @type {Provider} */
export default {
  id: 'rheinmetall',

  detect(entry) {
    const url = resolveListUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry, ctx) {
    const listUrl = resolveListUrl(entry);
    if (!listUrl) throw new Error(`rheinmetall: cannot resolve vacancies URL for ${entry?.name}`);
    const origin = new URL(listUrl).origin;
    const company = typeof entry?.name === 'string' ? entry.name : '';

    const probeCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const maxPages = Math.min(resolveMaxPages(entry), probeCap);
    const jobs = [];
    const seen = new Set();
    // The cap is a request-count safety net; reaching it means postings are
    // still unread. A clamped or empty page is the real end of the list.
    let atCap = maxPages > 0;

    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(PAGE_DELAY_MS, ctx);
      const html = await ctx.fetchText(`${listUrl}?page=${page}`, {
        headers: { accept: 'text/html' },
        redirect: 'error',
      });
      const rows = parseVacancies(html, origin);
      if (rows.length === 0) {
        if (page === 1) console.warn(`rheinmetall: page 1 returned no vacancy cards for ${company || '(unnamed)'} — markup may have changed`);
        atCap = false;
        break; // past the last page
      }

      let fresh = 0;
      for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        fresh++;
        jobs.push({ title: row.title, url: row.url, company, location: row.location });
      }
      // No new ids → the server clamped ?page= to the last page (or looped). Stop.
      if (fresh === 0) { atCap = false; break; }
      if (jobs.length >= MAX_JOBS) break;
    }
    const out = jobs.slice(0, MAX_JOBS);
    // A probe (verify-portals passes maxPages) reads one page on purpose.
    if (atCap && !(Number(ctx?.maxPages) > 0)) {
      return markTruncated(out, jobs.length >= MAX_JOBS ? 'job-cap' : 'page-cap', { fetched: out.length });
    }
    return out;
  },
};
