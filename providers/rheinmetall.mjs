// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { decodeEntities } from './_html-entities.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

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

//
// The ?page=N walk ends only on proof the list is done (providers/_paginate.mjs):
// a page with no cards (past the last page) or a page of already-seen ids (the
// server clamps past-the-end pages to the last one). There is no page or job
// count: an entry `max_pages`/`max_jobs` is an explicit, reported sample.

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

const CARD_LINK_RE = /href="(\/[a-z]{2}\/job\/[^"]+\/(\d+))"/;

/**
 * Every vacancy card on a page, as raw markup, kept or not: the walk judges
 * progress on these, so a page of cards the parser drops is still progress.
 * @param {string} html
 * @returns {string[]}
 */
export function cardBlocks(html) {
  // Card wrapper split; slice(0) is the page head before the first card.
  return typeof html === 'string' ? html.split(/<div class="flex gap-0\.5 group">/).slice(1) : [];
}

/** A card's posting id, from its job link. @param {string} block */
export function cardId(block) {
  return typeof block === 'string' ? (block.match(CARD_LINK_RE)?.[2] ?? null) : null;
}

/**
 * Parse one SSR vacancy page into raw {id, title, url, location} records.
 * @param {string} html @param {string} origin
 */
export function parseVacancies(html, origin) {
  if (typeof html !== 'string') return [];
  const out = [];
  const seen = new Set();
  for (const block of cardBlocks(html)) {
    const link = block.match(CARD_LINK_RE);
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

    /** @param {number} page @param {number} index */
    const fetchPage = async (page, index) => {
      const html = await ctx.fetchText(`${listUrl}?page=${page}`, {
        headers: { accept: 'text/html' },
        redirect: 'error',
      });
      const rows = parseVacancies(html, origin);
      if (rows.length === 0 && index === 0) console.warn(`rheinmetall: page 1 returned no vacancy cards for ${company || '(unnamed)'} — markup may have changed`);
      // The list prints no "last page" marker: the walk goes on until a page
      // is empty or brings no fresh ids.
      return {
        rows: cardBlocks(html),
        items: rows.map((row) => ({ id: row.id, title: row.title, url: row.url, company, location: row.location })),
        next: page + 1,
      };
    };
    const walk = await paginate(ctx, entry, { start: 1, fetchPage, idOf: (job) => job.id, rowId: cardId, delayMs: PAGE_DELAY_MS });
    const jobs = walk.items.map(({ id: _id, ...job }) => job);
    return reportWalks(jobs, 'rheinmetall', company || undefined, [walk.truncated]);
  },
};
