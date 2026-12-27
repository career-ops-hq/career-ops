// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

import { visibleText } from './_html-to-text.mjs';
import { fetchTextWithRetry } from './_http.mjs';

// GomSpace provider — single-company open-positions page for the Danish /
// Luxembourg nanosatellite & cubesat manufacturer (gomspace.com). No
// third-party ATS is involved, so none of the feed-based providers match.
//
// The board is one server-rendered page, `/open-positions/`, whose postings
// sit in `<a href="https://gomspace.hr-on.com/show-job/...">` anchors (the
// HR-On ATS). The anchor text is the title with a `SEE ` prefix that is
// stripped. Location is inferred from the title keywords (Aalborg / Luxembourg
// / Denmark-Luxembourg). One list request per scan, no auth.
//
//   - A page that carries the gomspace.com host but no `gomspace.hr-on.com`
//     anchors is a markup change → throw, not an empty board.
//   - A page with zero anchors is a genuinely empty board → [].
//
// Description is not available from the listing, so `description` is omitted.
// The hr-on.com job URLs are stable identifiers, surfaced via listingIdentity.
//
// Wiring (a single employer, so it goes under tracked_companies:):
//   - name: GomSpace
//     careers_url: https://gomspace.com/open-positions/

const LIST_URL = 'https://gomspace.com/open-positions/';
const ALLOWED_LISTING_HOST = 'gomspace.com';
const ALLOWED_DETAIL_HOST = 'gomspace.hr-on.com';
const DEFAULT_LOCATION = 'Aalborg, Denmark / Luxembourg / Europe';
const DEPARTMENT = 'Nanosatellite Systems';

/**
 * Reject anything that is not an HTTPS URL on an allowed host. Listing URLs
 * come from the config (gomspace.com); detail URLs come out of the listing
 * page (gomspace.hr-on.com), i.e. from remote content, so both are validated
 * before being fetched.
 * @param {string} url
 * @param {'listing' | 'detail'} kind
 */
export function assertGomspaceUrl(url, kind = 'listing') {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`gomspace: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`gomspace: URL must use HTTPS: ${url}`);
  const allowed = kind === 'detail' ? ALLOWED_DETAIL_HOST : ALLOWED_LISTING_HOST;
  if (parsed.hostname !== allowed) {
    throw new Error(`gomspace: untrusted hostname "${parsed.hostname}" — must be ${allowed}`);
  }
  return url;
}

/**
 * Derive the posting id from a hr-on.com show-job URL: the last path segment
 * (the job slug/id), which is stable across crawls.
 * @param {string} url
 */
export function gomspacePostingId(url) {
  try {
    const p = new URL(url);
    const seg = p.pathname.replace(/\/+$/, '').split('/').pop() || '';
    return seg || url;
  } catch {
    return url;
  }
}

/**
 * Infer location from the title keywords, falling back to the multi-site
 * default.
 * @param {string} title
 */
export function gomspaceLocation(title) {
  const t = title.toLowerCase();
  if (/aalborg/i.test(t)) return 'Aalborg, Denmark';
  if (/luxembourg/i.test(t)) return 'Luxembourg';
  if (/\(dk\/lu\)/i.test(t)) return 'Denmark / Luxembourg';
  return DEFAULT_LOCATION;
}

/**
 * Parse the GomSpace open-positions page into postings.
 *
 * Postings are `<a href="https://gomspace.hr-on.com/show-job/...">` anchors
 * whose text is the title with a `SEE ` prefix stripped. A page that carries
 * the gomspace.com host but no detail anchors is a markup change → throw.
 * Zero anchors reads as an empty board → [].
 *
 * @param {unknown} html
 * @param {string} company
 * @returns {Job[]}
 */
export function parseGomspaceListing(html, company) {
  const source = String(html ?? '');
  if (!source.trim()) {
    throw new Error('gomspace: empty open-positions page');
  }
  if (!/gomspace/i.test(source)) {
    throw new Error('gomspace: page does not look like a GomSpace page (no gomspace marker)');
  }
  if (!/<a[^>]+href=/i.test(source)) {
    throw new Error('gomspace: page has no navigable links — not a real listing page');
  }

  const re = /<a[^>]+href=["'](https:\/\/gomspace\.hr-on\.com\/show-job\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const anchors = [...source.matchAll(re)];
  if (anchors.length === 0) {
    // Posting-shaped links exist but none matched our regex (unquoted href,
    // relative link, etc.): markup change → throw, not an empty board.
    if (/hr-on\.com\/show-job\//i.test(source)) {
      throw new Error('gomspace: hr-on posting links present but none parsed — markup change');
    }
    return [];
  }

  const jobs = [];
  const seen = new Set();
  for (const [, jobUrl, body] of anchors) {
    let url = jobUrl.replace(/&#038;/g, '&');
    // Drop any query string so unstable tracking params don't leak into the
    // stored job URL or the listingIdentity posting id.
    url = url.split('?')[0];
    assertGomspaceUrl(url, 'detail');
    const title = visibleText(body).replace(/^SEE\s+/i, '');
    if (!title) continue;
    if (seen.has(url)) continue;
    seen.add(url);

    jobs.push({
      title,
      url,
      company,
      location: gomspaceLocation(title),
      department: DEPARTMENT,
      listingIdentity: { ats_provider: 'gomspace', board_slug: 'gomspace', posting_id: gomspacePostingId(url) },
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'gomspace',

  detect(entry) {
    if (entry?.provider === 'gomspace') return { url: LIST_URL };
    const raw = entry?.careers_url || '';
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' && u.hostname === ALLOWED_LISTING_HOST) return { url: LIST_URL };
    } catch {
      /* not a URL → no match */
    }
    return null;
  },

  async fetch(entry, ctx) {
    const listing = await fetchTextWithRetry(ctx, LIST_URL, { redirect: 'error' });
    return parseGomspaceListing(listing, String(entry?.name ?? ''));
  },
};
