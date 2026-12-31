// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// The Muse provider — RETIRED (#8269, 2026-12-08).
//
// The public JSON jobs API (https://www.themuse.com/api/public/jobs) was
// closed ~2026-11-09, so this provider switched to the server-rendered
// /search HTML (#6887). Re-verified on 2026-12-04 from outside the original
// reporter's egress range: both /search (with either career-ops' default UA
// or a desktop browser UA) and /api/public/jobs answer HTTP 403 with
// Cloudflare's "Just a moment" managed challenge.
//
// career-ops does not solve or route around challenges (CONTRIBUTING,
// Source Indexing Policy rule 6). fetch() now throws an explanation without
// making a request. detect() still matches `provider: themuse` so an old
// entry gets that message instead of silently going unclaimed, and the
// parsing helpers below stay as they were in case the board opens up again
// (linear-tag-strip.test.mjs and url-encoding-surrogate.test.mjs also
// exercise parseSearchPage directly).

import { decodeEntities } from './_html-entities.mjs';
import { stripHtmlComments } from './_html-to-text.mjs';

const SEARCH_BASE = 'https://www.themuse.com/search';
const TRUSTED_HOST = 'www.themuse.com';

// The retirement message thrown by fetch() below — also asserted in
// tests/providers/themuse.test.mjs, so update both together.
const RETIRED_MESSAGE =
  'themuse: www.themuse.com now blocks automated fetches behind a Cloudflare challenge ' +
  '(HTTP 403 on /search and /api/public/jobs, #8269), and career-ops does not solve ' +
  'challenges. Remove `provider: themuse` from portals.yml, or set `enabled: false`, ' +
  'until the board opens up again. See docs/SUPPORTED_JOB_BOARDS.md.';

// A job link is exactly /jobs/{company}/{slug}; anything else is not a
// posting link and the card is dropped, not followed.
const JOB_HREF_RE = /^\/jobs\/[^/?#\s]+\/[^/?#\s]+$/;
// A lone UTF-16 surrogate survives JSON/HTML transport but breaks URL
// handling downstream — a card carrying one in a host-controlled value is
// dropped, never allowed to abort the page (see url-encoding-surrogate).
const LONE_SURROGATE_RE = /[\uD800-\uDFFF]/;

// <article class="sr-tile" ...> — the first card on a page also carries
// sr-tile--selected. The \b after sr-tile keeps this from matching
// sr-tile__title / sr-tile__details class names.
const CARD_OPEN_RE = /<article\b[^>]*class="[^"]*\bsr-tile\b[^"]*"[^>]*>/g;
const JOB_ID_RE = /data-job-id="([^"]+)"/;
const TITLE_LINK_RE = /<h2\b[^>]*class="[^"]*\bsr-tile__title\b[^"]*"[^>]*>\s*<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/;
const PROFILE_LINK_RE = /<a\b[^>]*href="(\/profiles\/[^"]*)"[^>]*>([\s\S]*?)<\/a>/;
const DETAILS_RE = /<div\b[^>]*class="[^"]*\bsr-tile__details\b[^"]*"[^>]*>([\s\S]*?)<\/div>/;
const PARA_RE = /<p>([\s\S]*?)<\/p>/g;
const COUNT_RE = /<h1\b[^>]*class="[^"]*\bsr-count\b[^"]*"[^>]*>([\s\S]*?)<\/h1>/;
const POSTED_ON_RE = /Posted on\s+([A-Za-z]+)\s+(\d{1,2})/;

const MONTH_INDEX = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8,
  september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

/**
 * Plain text of an HTML fragment: React comment markers and tags out,
 * entities decoded, whitespace collapsed. Mirrors builtin.mjs's stripTags.
 * @param {string} s
 */
function cleanText(s) {
  // stripHtmlComments, not /<!--[\s\S]*?-->/: the lazy regex rescans the rest
  // of the text from every `<!--` that has no `-->`.
  return decodeEntities(
    stripHtmlComments(String(s)).replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag)),
  ).replace(/\s+/g, ' ').trim();
}

/**
 * Parse a "Posted on Nov 10" date into epoch ms. The site gives no year:
 * use the current year, and the previous year when that date would be in
 * the future (a "Dec 30" posting seen on Jan 5 is last year's). Returns
 * undefined when the text carries no parseable date. `now` is injectable
 * for tests; the time of day is UTC midnight — the site states no time.
 *
 * @param {string} text
 * @param {number} [now] epoch ms
 * @returns {number|undefined}
 */
export function parsePostedOn(text, now = Date.now()) {
  if (typeof text !== 'string') return undefined;
  const m = POSTED_ON_RE.exec(text);
  if (!m) return undefined;
  const month = MONTH_INDEX[m[1].toLowerCase()];
  const day = Number(m[2]);
  if (month === undefined || day < 1 || day > 31) return undefined;
  const year = new Date(now).getUTCFullYear();
  let ms = Date.UTC(year, month, day);
  if (ms > now) ms = Date.UTC(year - 1, month, day);
  return ms;
}

/**
 * Parse one job card (<article class="sr-tile" ...>) into a Job, or null
 * when the card is malformed (bad/missing link, empty title). A malformed
 * card is dropped, never fatal to the page — the layout-change case (no
 * title link at all) is detected by parseSearchPage before this runs.
 *
 * @param {string} seg card HTML
 * @param {string} locationParam the entry's `location` value, or ''
 * @param {number} [now] epoch ms, injectable for tests
 * @returns {{ title: string, url: string, company: string, location: string, postedAt?: number, externalId?: string } | null}
 */
function parseMuseCard(seg, locationParam, now = Date.now()) {
  const titleMatch = TITLE_LINK_RE.exec(seg);
  if (!titleMatch) return null;
  // Attribute mode: an href may carry &amp; (the site's own links do in
  // query strings); a bare decode would leave it literal.
  const href = decodeEntities(titleMatch[1], { bareNumeric: true }).trim();
  if (!JOB_HREF_RE.test(href) || LONE_SURROGATE_RE.test(href)) return null;
  const title = cleanText(titleMatch[2]);
  if (!title) return null;
  const url = `https://${TRUSTED_HOST}${href}`;

  const profileMatch = PROFILE_LINK_RE.exec(seg);
  const company = profileMatch ? cleanText(profileMatch[2]) : '';

  let location = '';
  let postedAt;
  const detailsMatch = DETAILS_RE.exec(seg);
  if (detailsMatch) {
    const paras = [...detailsMatch[1].matchAll(PARA_RE)].map((m) => m[1]);
    if (paras.length > 0) {
      // "At <company> - <location>": the location is the text after the
      // last " - " (a company name may itself contain one).
      const firstLine = cleanText(paras[0]);
      const dash = firstLine.lastIndexOf(' - ');
      location = dash === -1 ? '' : firstLine.slice(dash + 3).trim();
      // "Remote / Flexible" names no place: for a run scoped by a location
      // parameter, complete it from that parameter (e.g. "Remote / Flexible,
      // Germany") — otherwise the location filter drops these jobs. Without
      // a parameter the raw text stands, as the old API provider's
      // locations[0].name did.
      if (location === 'Remote / Flexible' && locationParam) {
        location = `Remote / Flexible, ${locationParam}`;
      }
    }
    const postedPara = paras.find((p) => /Posted on/.test(p));
    if (postedPara) postedAt = parsePostedOn(cleanText(postedPara), now);
  }

  const job = { title, url, company, location };
  if (postedAt !== undefined) job.postedAt = postedAt;
  const idMatch = JOB_ID_RE.exec(seg);
  if (idMatch && !LONE_SURROGATE_RE.test(idMatch[1])) job.externalId = idMatch[1];
  return job;
}

/**
 * Parse one /search HTML page into its total and job rows. Pure; exported
 * for unit tests. Never throws for a layout problem — it returns
 * `layoutError` instead, so fetch() can throw on page 1 and truncate with
 * a warning on later pages. A count of 0 with no cards is a valid empty
 * result, not a layout error.
 *
 * @param {string} html
 * @param {{ location?: string, now?: number }} [opts]
 * @returns {{ total: number, jobs: Array<{ title: string, url: string, company: string, location: string, postedAt?: number, externalId?: string }>, layoutError: string | null, cardCount: number }}
 */
export function parseSearchPage(html, { location = '', now = Date.now() } = {}) {
  if (typeof html !== 'string') {
    return { total: 0, jobs: [], layoutError: 'themuse: layout change — search page is not HTML text', cardCount: 0 };
  }
  const countMatch = COUNT_RE.exec(html);
  if (!countMatch) {
    return { total: 0, jobs: [], layoutError: 'themuse: layout change — no h1.sr-count on the search page', cardCount: 0 };
  }
  // "122,312 jobs" — strip the thousands separator before reading the number.
  const countDigits = cleanText(countMatch[1]).replace(/,/g, '').match(/\d+/);
  if (!countDigits) {
    return { total: 0, jobs: [], layoutError: 'themuse: layout change — h1.sr-count carries no job count', cardCount: 0 };
  }
  const total = parseInt(countDigits[0], 10);

  const starts = [];
  CARD_OPEN_RE.lastIndex = 0;
  for (const m of html.matchAll(CARD_OPEN_RE)) starts.push(/** @type {number} */ (m.index));
  if (total > 0 && starts.length === 0) {
    return { total, jobs: [], layoutError: `themuse: layout change — ${total} jobs reported but no job cards found`, cardCount: 0 };
  }

  const jobs = [];
  let layoutError = null;
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i];
    const next = starts[i + 1] ?? html.length;
    const close = html.indexOf('</article>', start);
    const end = close === -1 ? next : Math.min(close + '</article>'.length, next);
    const seg = html.slice(start, end);
    // A card with no title link at all is a markup change, not a bad row:
    // stop the page here and report it (page 1 throws, later pages
    // truncate). Cards before it on the page are kept.
    if (!TITLE_LINK_RE.test(seg)) {
      layoutError = 'themuse: layout change — a job card has no title link';
      break;
    }
    const job = parseMuseCard(seg, location, now);
    if (job) jobs.push(job);
  }
  // cardCount is the source-returned card count, counted BEFORE malformed
  // cards are dropped above: fetch() uses it to recognise a short final
  // page (the board ended on its own) as opposed to a full page.
  return { total, jobs, layoutError, cardCount: starts.length };
}

/** @type {Provider} */
export default {
  id: 'themuse',

  detect(entry) {
    return entry?.provider === 'themuse' ? { url: SEARCH_BASE } : null;
  },

  async fetch() {
    // No request on purpose: both /search and /api/public/jobs answer 403
    // with a Cloudflare managed challenge, and career-ops does not solve
    // challenges. Throwing here names the cause instead of making a doomed
    // request on every scan.
    throw new Error(RETIRED_MESSAGE);
  },
};
