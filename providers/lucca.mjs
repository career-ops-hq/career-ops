// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Lucca Talent job-board provider (Lucca, https://www.luccasoftware.com; the
// public career pages live at `jobs.world.luccasoftware.com/<slug>`). Target
// list: `tracked_companies:`, one entry per employer.
//
//   - name: Example Lucca Co
//     careers_url: https://jobs.world.luccasoftware.com/exampleco
//
// The board is one server-rendered page (no pagination, no JSON API): one
// `<li class="jobBoard-offers-item">` per posting, holding the title link
// (`/<slug>/<posting-slug>`), the publication date as a long English date
// ("Wednesday, November 25, 2026") and three tags: place, contract type and
// work model. The tags are told apart by their palette class, which is
// stable per kind on the boards checked on 2026-12-09: `palette-glacier` is
// the place, `palette-orchid` the work model. A card with no place tag has an
// empty `location`; no place is ever guessed.
//
// A page that is not a Lucca job board (no `jobBoard` body class) throws; a
// board page with no offers is an empty board; offer links that cannot be
// parsed throw (a markup change must not read as an empty board).

import { fetchTextWithRetry } from './_http.mjs';
import { visibleText } from './_html-to-text.mjs';
import { employmentTypeField } from './_employment-type.mjs';

const HOST = 'jobs.world.luccasoftware.com';
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,99}$/i;

const OFFER_OPEN_RE = /<li\b[^>]*\bclass="[^"]*\bjobBoard-offers-item\b[^"]*"[^>]*>/gi;
const LINK_RE = /<a\b[^>]*\bclass="[^"]*\bjobBoard-offers-item-link\b[^"]*"[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/i;
const TIME_RE = /<div\b[^>]*\bclass="[^"]*\bjobBoard-offers-item-time\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i;
const TAG_RE = /<span\b[^>]*\bclass="tag ([\w -]*)"[^>]*>([\s\S]*?)<\/span>/gi;
const BOARD_RE = /<body\b[^>]*\bclass="[^"]*\bjobBoard\b/i;
const ANY_OFFER_LINK_RE = /\bjobBoard-offers-item-link\b/;

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/**
 * The board slug of an entry, or null. Only the exact vendor host is accepted;
 * the slug is the first path segment of `api` / `careers_url`.
 * @param {any} entry
 * @returns {string | null}
 */
function resolveSlug(entry) {
  for (const raw of [entry?.api, entry?.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let u;
    try {
      u = new URL(raw.trim());
    } catch {
      continue;
    }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) continue;
    if (u.hostname.toLowerCase().replace(/\.$/, '') !== HOST) continue;
    const slug = u.pathname.split('/').filter(Boolean)[0];
    if (slug && SLUG_RE.test(slug)) return slug;
  }
  return null;
}

/** "Wednesday, November 25, 2026" -> epoch ms; undefined for any other shape. @param {string} text */
export function parseLongDate(text) {
  const m = /([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})/.exec(text);
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return undefined;
  const ms = Date.UTC(Number(m[3]), month, Number(m[2]));
  return Number.isNaN(ms) ? undefined : ms;
}

/** @param {string} text @returns {'remote' | 'hybrid' | 'onsite' | undefined} */
function workModel(text) {
  const t = text.toLowerCase();
  if (/hybrid|partial/.test(t)) return 'hybrid';
  if (/on-?site/.test(t)) return 'onsite';
  if (/remote/.test(t)) return 'remote';
  return undefined;
}

/**
 * The contract-type tag ("Fixed-term", "Internship | 6 months") as an employmentType. "Permanent
 * contract" says nothing about hours and the shared helper would read "contract" as a contractor,
 * so it leaves the field absent.
 * @param {string} tag
 */
function contractTypeField(tag) {
  const label = tag.split('|')[0].trim();
  return /^permanent(\s+contract)?$/i.test(label) ? {} : employmentTypeField(label);
}

/**
 * Parse a Lucca job-board page. Exported for unit tests.
 * @param {string} html
 * @param {string} slug
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseLuccaBoard(html, slug, company) {
  const source = String(html ?? '');
  if (!BOARD_RE.test(source)) throw new Error('lucca: response is not a Lucca job board page (no jobBoard body class)');
  const prefix = `/${slug.toLowerCase()}/`;
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  const seen = new Set();
  // Forward-only card scan: each card runs from its opening tag to the next `</li>` and the
  // scan resumes after it, so repeated openers without closers cannot be rescanned per opener.
  // Closers are found case-insensitively in `source` itself (never in a lower-cased copy, whose
  // length can differ: "İ" lower-cases to two code units), so every offset stays valid.
  const closeRe = /<\/li>/gi;
  OFFER_OPEN_RE.lastIndex = 0;
  let open;
  while ((open = OFFER_OPEN_RE.exec(source)) !== null) {
    const cardStart = open.index + open[0].length;
    closeRe.lastIndex = cardStart;
    const closer = closeRe.exec(source);
    if (!closer) throw new Error('lucca: a job offer card has no closing </li> — the board markup changed');
    const cardEnd = closer.index;
    OFFER_OPEN_RE.lastIndex = cardEnd + 5;
    const m = [null, source.slice(cardStart, cardEnd)];
    const link = LINK_RE.exec(m[1]);
    if (!link) continue;
    const href = visibleText(link[1]);
    const title = visibleText(link[2]);
    if (!title || !href.toLowerCase().startsWith(prefix) || /[?#\s]/.test(href) || href.length === prefix.length) continue;
    const url = `https://${HOST}${href}`;
    if (seen.has(url)) continue;
    seen.add(url);

    let location = '';
    /** @type {'remote' | 'hybrid' | 'onsite' | undefined} */
    let workplaceType;
    let contract = '';
    TAG_RE.lastIndex = 0;
    let t;
    while ((t = TAG_RE.exec(m[1])) !== null) {
      const text = visibleText(t[2]);
      if (/\bpalette-glacier\b/.test(t[1])) location = location || text;
      else if (/\bpalette-orchid\b/.test(t[1])) workplaceType = workplaceType ?? workModel(text);
      else if (/\bpalette-lime\b/.test(t[1])) contract = contract || text;
    }
    const when = TIME_RE.exec(m[1]);
    const postedAt = when ? parseLongDate(visibleText(when[1])) : undefined;
    jobs.push({
      title,
      url,
      company,
      location,
      ...(workplaceType ? { workplaceType } : {}),
      ...contractTypeField(contract),
      ...(postedAt !== undefined ? { postedAt } : {}),
    });
  }
  if (jobs.length === 0 && ANY_OFFER_LINK_RE.test(source)) {
    throw new Error('lucca: the page has job offers but none could be parsed — the board markup changed');
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'lucca',

  detect(entry) {
    const slug = resolveSlug(entry);
    return slug ? { url: `https://${HOST}/${slug}` } : null;
  },

  async fetch(entry, ctx) {
    const slug = resolveSlug(entry);
    if (!slug) throw new Error(`lucca: expected an https://${HOST}/<slug> careers_url for ${entry?.name ?? 'entry'}`);
    const html = await fetchTextWithRetry(ctx, `https://${HOST}/${encodeURIComponent(slug)}`, { redirect: 'error' });
    return parseLuccaBoard(html, slug, String(entry?.name ?? ''));
  },
};
