// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Workstream provider (→ tracked_companies:). A Workstream career site lives at
// `https://www.workstream.us/j/<8 hex>/<company-slug>`; its server-rendered
// list is
//
//   GET https://www.workstream.us/j/<hex>/<slug>/positions?page=N
//
// Each posting is a `position-card` with a title link
// (`/j/<hex>/<slug>/<place>/<title>-<8 hex>`) and a `position-address` line;
// the page defines `var totalPages = N`. The list carries only a teaser, so no
// `description` is set. The bare `/j/<hex>` and `/j/<hex>/positions` URLs a
// user is likely to have answer a 301 to `/j/<hex>/<slug>`; the provider reads
// that `Location` with `redirect: 'manual'` (never following it) when the
// entry has no slug. The posting id is only in the link, so no
// `listingIdentity` is returned.
//
// Detection: `https://www.workstream.us/j/<8 hex>[/<slug>]`. Host is a fixed
// literal.
//
// Pagination ends only on the board's own proof (providers/_paginate.mjs): an
// empty page or a page of postings already seen. The page's `totalPages` is a
// reported count, never proof of the end: a board that understates it is
// still read to its end. There is no page cap; a `max_pages` / `max_jobs` on the entry is an
// explicit sample, reported as a partial read.

import { decodeEntities } from './_html-entities.mjs';
import { fetchTextWithRetry } from './_http.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const ORIGIN = 'https://www.workstream.us';
const INTER_PAGE_DELAY_MS = 500;
const HEX_RE = /^[0-9a-f]{8}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

/** @param {any} entry @returns {{ hex: string, slug: string | null } | null} */
function resolveBoard(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const raw = typeof entry.api === 'string' && entry.api.trim() ? entry.api : entry.careers_url;
  if (typeof raw !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
  if (host !== 'www.workstream.us' && host !== 'workstream.us') return null;
  const m = parsed.pathname.match(/^\/j\/([0-9a-f]{8})(?:\/([a-z0-9-]+))?(?:\/|$)/i);
  if (!m) return null;
  const hex = m[1].toLowerCase();
  const slug = m[2] ? m[2].toLowerCase() : null;
  if (slug === 'positions' || slug === 'locations') return { hex, slug: null };
  return { hex, slug };
}

/** Read the company slug from the 301 `/j/<hex>/positions` answers, without following it. */
async function discoverSlug(hex, ctx) {
  try {
    // Retried like every other request (a transient 503 must not read as a missing board); the
    // helper does not retry a 301, so the Location inspection below still sees it.
    await fetchTextWithRetry(ctx, `${ORIGIN}/j/${hex}/positions`, { redirect: 'manual' });
  } catch (err) {
    const loc = /** @type {any} */ (err)?.location;
    if ([301, 302, 307, 308].includes(/** @type {any} */ (err)?.status) && typeof loc === 'string') {
      try {
        const u = new URL(loc, ORIGIN);
        const m = u.pathname.match(new RegExp(`^/j/${hex}/([a-z0-9-]+)/?$`, 'i'));
        if (u.hostname === 'www.workstream.us' && m && SLUG_RE.test(m[1].toLowerCase())) return m[1].toLowerCase();
      } catch { /* fall through */ }
    }
    throw err;
  }
  throw new Error(`workstream: ${hex} did not name its company slug; use https://www.workstream.us/j/${hex}/<company-slug>`);
}

/** @param {string} s */
function clean(s) {
  return decodeEntities(String(s).replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
}

/**
 * Parse one /positions page. Exported for unit tests.
 * @param {string} html
 * @param {string} hex
 * @param {string} slug
 * @param {string} company
 */
export function parseWorkstreamPage(html, hex, slug, company) {
  const page = typeof html === 'string' ? html : '';
  const pagesMatch = page.match(/var totalPages = (\d+)/);
  const cardStarts = [...page.matchAll(/<div class="position-card\b/g)].map((m) => m.index);
  if (!pagesMatch && !cardStarts.length) {
    throw new Error(`workstream: unexpected page for ${company} — no position cards and no totalPages (markup changed, or not a career site)`);
  }
  const linkRe = new RegExp(`^https://www\\.workstream\\.us/j/${hex}/${slug}/[^/?#"]+/[^/?#"]+-[0-9a-f]{8}$`);
  const jobs = [];
  const seen = new Set();
  // One row per card the page served, kept or dropped, so a page of dropped
  // cards still counts as progress for the pagination walk. A card with no
  // link is identified by its whole markup (never a truncated prefix).
  /** @type {Array<{ href: string | null, card: string }>} */
  const rows = [];
  cardStarts.forEach((start, i) => {
    const card = page.slice(start, i + 1 < cardStarts.length ? cardStarts[i + 1] : page.length);
    const a = card.match(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([^<]+)<\/a>/i);
    rows.push({ href: a ? decodeEntities(a[1]) : null, card: a ? '' : card });
    if (!a) return;
    let url = '';
    try {
      const u = new URL(decodeEntities(a[1]));
      url = `https://${u.hostname}${u.pathname}`;
    } catch { /* drop */ }
    const title = clean(a[2]);
    if (!linkRe.test(url) || !title || seen.has(url)) return;
    seen.add(url);
    const location = clean(card.match(/class="position-address[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? '');
    jobs.push({ title, url, company, location });
  });
  if (!jobs.length && /href="[^"]*\/j\/[0-9a-f]{8}\/[^"]*-[0-9a-f]{8}(?:\?[^"]*)?"/i.test(page)) {
    throw new Error(`workstream: ${company} lists posting links but none could be parsed — the card markup changed`);
  }
  return { jobs, rows, rawCount: cardStarts.length, totalPages: pagesMatch ? Number(pagesMatch[1]) : 1 };
}

/** @type {Provider} */
export default {
  id: 'workstream',

  detect(entry) {
    const board = resolveBoard(entry);
    return board ? { url: `${ORIGIN}/j/${board.hex}${board.slug ? `/${board.slug}` : ''}` } : null;
  },

  async fetch(entry, ctx) {
    const board = resolveBoard(entry);
    if (!board || !HEX_RE.test(board.hex)) throw new Error(`workstream: cannot derive the board for ${entry?.name} — use https://www.workstream.us/j/<id>/<company-slug>`);
    const slug = board.slug ?? await discoverSlug(board.hex, ctx);
    const company = entry.name || slug;
    /** @param {number} page */
    const fetchPage = async (page) => {
      const html = await fetchTextWithRetry(ctx, `${ORIGIN}/j/${board.hex}/${slug}/positions${page > 1 ? `?page=${page}` : ''}`, { redirect: 'error' });
      let parsed;
      try {
        parsed = parseWorkstreamPage(html, board.hex, slug, company);
      } catch (err) {
        throw Object.assign(/** @type {Error} */ (err), { workstreamMarkup: true });
      }
      // totalPages is not an end: the walk goes on until an empty page or a
      // page of postings already read.
      return { rows: parsed.rows, items: parsed.jobs, next: page + 1 };
    };
    // A probe gets a failure back at once, unwrapped; a scan keeps the pages it read.
    const walk = await paginate(ctx, entry, {
      start: 1, fetchPage, idOf: (j) => j.url, rowId: (r) => r?.href, delayMs: INTER_PAGE_DELAY_MS,
    });
    // A page that is not a Workstream list (markup changed) fails the scan on any
    // page, as it always did; only a failed request is a partial read.
    if (/** @type {any} */ (walk.error)?.workstreamMarkup) throw walk.error;
    const jobs = walk.items;
    if (walk.error) console.warn(`workstream: ${company}: page ${walk.pages + 1} failed (${/** @type {any} */ (walk.error)?.message}); keeping ${jobs.length} postings`);
    reportWalks(jobs, 'workstream', company, [walk.truncated]);
    return jobs;
  },
};
