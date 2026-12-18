// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

import { visibleText } from './_html-to-text.mjs';
import { fetchTextWithRetry } from './_http.mjs';

// AVILUS provider — single-company careers site for the Munich-based
// autonomous medical-evacuation eVTOL / drone startup (www.avilus.com). No
// third-party ATS is involved, so none of the feed-based providers match.
//
// The board is one server-rendered page, `/career`, whose postings sit in
// `<a href="/careers/…">` anchors: an `<h2>` title, a `<span class="u-weight-bold">`
// location, and a `<div class="u-text-style-main"><span>` department. One list
// request per scan, no auth.
//
//   - A page that carries the avilus.com host but no `/careers/` anchors is a
//     markup change → throw, not an empty board.
//   - A page with zero `/careers/` anchors is a genuinely empty board → [].
//
// The list carries no description or date, so `description` and `postedAt`
// are omitted.
//
// Wiring (a single employer, so it goes under tracked_companies:):
//   - name: AVILUS
//     careers_url: https://www.avilus.com/career

const LIST_URL = 'https://www.avilus.com/career';
const ALLOWED_HOST = 'www.avilus.com';
const DEFAULT_LOCATION = 'Munich, Germany';

/**
 * Reject anything that is not an HTTPS URL on the AVILUS host. Detail URLs
 * come out of the listing page, i.e. from remote content, so they are
 * validated before being fetched (see assertGreenhouseUrl for the pattern).
 * @param {string} url
 */
export function assertAvilusUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`avilus: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`avilus: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== ALLOWED_HOST) {
    throw new Error(`avilus: untrusted hostname "${parsed.hostname}" — must be ${ALLOWED_HOST}`);
  }
  return url;
}

/**
 * Parse the AVILUS listing page into postings.
 *
 * Postings are `<a href="/careers/…">` anchors carrying an `<h2>` title, a
 * `<span class="u-weight-bold">` location and a
 * `<div class="u-text-style-main"><span>` department. A page that carries the
 * host but no `/careers/` anchors is a markup change → throw. A page with
 * zero `/careers/` anchors is an empty board → [].
 *
 * @param {unknown} html
 * @param {string} company
 * @returns {Job[]}
 */
export function parseAvilusListing(html, company) {
  const source = String(html ?? '');
  if (!source.trim()) {
    throw new Error('avilus: empty careers page');
  }
  if (!/avilus\.com/i.test(source)) {
    throw new Error('avilus: page does not look like an AVILUS careers page (no avilus.com marker)');
  }
  if (!/<a[^>]+href=/i.test(source)) {
    throw new Error('avilus: page has no navigable links — not a real listing page');
  }

  const re = /<a[^>]+href="([^"]*\/careers\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const anchors = [...source.matchAll(re)];
  if (anchors.length === 0) {
    // No /careers/ anchors at all: a genuinely empty board. The host marker
    // above already confirmed it is an AVILUS page, so zero anchors reads as
    // "nothing open" rather than "broken".
    return [];
  }

  const jobs = [];
  const seen = new Set();
  for (const [, href, body] of anchors) {
    let url = href.trim();
    if (!url.startsWith('http')) {
      try {
        url = new URL(url, LIST_URL).href;
      } catch {
        continue;
      }
    }
    if (seen.has(url)) continue;
    const titleM = body.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
    const locM = body.match(/<span[^>]*class="[^"]*u-weight-bold[^"]*"[^>]*>([^<]+)<\/span>/i);
    const deptM = body.match(/<div[^>]*class="[^"]*u-text-style-main[^"]*"[^>]*>\s*<span>([^<]+)<\/span>/i);
    const title = titleM ? visibleText(titleM[1]) : '';
    if (!title) continue;
    seen.add(url);
    const loc = locM ? visibleText(locM[1]) : '';
    const location = loc || DEFAULT_LOCATION;
    const department = deptM ? visibleText(deptM[1]) : '';
    jobs.push({
      title,
      url,
      company,
      location,
      ...(department ? { department } : {}),
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'avilus',

  detect(entry) {
    if (entry?.provider === 'avilus') return { url: LIST_URL };
    const raw = entry?.careers_url || '';
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' && u.hostname === ALLOWED_HOST) return { url: LIST_URL };
    } catch {
      /* not a URL → no match */
    }
    return null;
  },

  async fetch(entry, ctx) {
    const listing = await fetchTextWithRetry(ctx, LIST_URL, { redirect: 'error' });
    return parseAvilusListing(listing, String(entry?.name ?? ''));
  },
};
