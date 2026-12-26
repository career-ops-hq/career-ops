// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

import { visibleText } from './_html-to-text.mjs';
import { fetchTextWithRetry } from './_http.mjs';

// Aerospacelab provider — single-company careers site for the Belgian
// satellite-communications startup (www.aerospacelab.com). No third-party ATS
// is involved, so none of the feed-based providers match.
//
// The board is one server-rendered page, `/jobs`, whose postings sit in
// `<a href="/jobs/detail/…">` anchors: an `x_wd_jobs_title` heading and an
// `x_wd_ff_cd` location span. One list request per scan, no auth.
//
//   - A page that carries the Aerospacelab host but no `/jobs/detail/` anchors
//     is a genuinely empty board → [].
//   - A page with `/jobs/detail/` anchors that parse to no postings is a
//     markup change → throw.
//
// The list carries no description or date, so `description` and `postedAt`
// are omitted.
//
// Wiring (a single employer, so it goes under tracked_companies:):
//   - name: Aerospacelab
//     careers_url: https://www.aerospacelab.com/jobs

const LIST_URL = 'https://www.aerospacelab.com/jobs';
const ALLOWED_HOST = 'www.aerospacelab.com';
const DEFAULT_LOCATION = 'Mont-Saint-Guibert, Belgium';

/**
 * Reject anything that is not an HTTPS URL on the Aerospacelab host. Detail
 * URLs come out of the listing page, i.e. from remote content, so they are
 * validated before being fetched (see assertGreenhouseUrl for the pattern).
 * @param {string} url
 */
export function assertAerospacelabUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`aerospacelab: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`aerospacelab: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== ALLOWED_HOST) {
    throw new Error(`aerospacelab: untrusted hostname "${parsed.hostname}" — must be ${ALLOWED_HOST}`);
  }
  return url;
}

/**
 * Parse the Aerospacelab listing page into postings.
 *
 * Postings are `<a href="/jobs/detail/…">` anchors carrying an
 * `x_wd_jobs_title` heading and an `x_wd_ff_cd` location span. A page that
 * carries the host but no detail anchors is a genuinely empty board → [].
 * A page with detail anchors that parse to no postings is a markup change → throw.
 *
 * @param {unknown} html
 * @param {string} company
 * @returns {Job[]}
 */
export function parseAerospacelabListing(html, company) {
  const source = String(html ?? '');
  if (!source.trim()) {
    throw new Error('aerospacelab: empty careers page');
  }
  if (!/aerospacelab/i.test(source)) {
    throw new Error('aerospacelab: page does not look like an Aerospacelab careers page (no aerospacelab marker)');
  }
  if (!/<a[^>]+href=/i.test(source)) {
    throw new Error('aerospacelab: page has no navigable links — not a real listing page');
  }

  const re = /<a[^>]+href="([^"]*\/jobs\/detail\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const anchors = [...source.matchAll(re)];
  if (anchors.length === 0) {
    // No detail anchors at all: a genuinely empty board. The host marker above
    // already confirmed it is an Aerospacelab page, so zero anchors reads as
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
    const titleM = body.match(/<h[1-6][^>]*class="[^"]*x_wd_jobs_title[^"]*"[^>]*>([\s\S]*?)<\/h[1-6]>/i);
    const locM = body.match(/class="[^"]*x_wd_ff_cd[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    const title = titleM ? visibleText(titleM[1]) : '';
    if (!title) continue;
    seen.add(url);
    const location = locM ? visibleText(locM[1]) : DEFAULT_LOCATION;
    jobs.push({
      title,
      url,
      company,
      location,
    });
  }
  if (jobs.length === 0) {
    throw new Error('aerospacelab: /jobs/detail/ links present but no posting parsed — markup change');
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'aerospacelab',

  detect(entry) {
    if (entry?.provider === 'aerospacelab') return { url: LIST_URL };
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
    return parseAerospacelabListing(listing, String(entry?.name ?? ''));
  },
};
