// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

import { visibleText } from './_html-to-text.mjs';
import { fetchTextWithRetry } from './_http.mjs';

// Sybilla Technologies provider — single-company careers page for the Polish
// autonomous robotic observatories / space surveillance & tracking startup
// (sybillatechnologies.com). No third-party ATS is involved, so none of the
// feed-based providers match.
//
// The board is one server-rendered page, `/career/`, whose postings sit in
// `<a href="https://sybillatechnologies.com/career/<slug>/">` anchors. The
// anchor text is the title (must be at least 3 chars). One list request per
// scan, no auth.
//
//   - A page that carries the sybillatechnologies.com host but no `/career/`
//     anchors is a markup change → throw, not an empty board.
//   - A page with zero anchors is a genuinely empty board → [].
//
// Stable posting id: the URL slug, surfaced via listingIdentity.
//
// Wiring (a single employer, so it goes under tracked_companies:):
//   - name: Sybilla Technologies
//     careers_url: https://sybillatechnologies.com/career/

const LIST_URL = 'https://sybillatechnologies.com/career/';
const ALLOWED_HOST = 'sybillatechnologies.com';

/**
 * Reject anything that is not an HTTPS URL on the sybillatechnologies.com host.
 * Detail URLs come out of the listing page, i.e. from remote content, so they
 * are validated before being fetched.
 * @param {string} url
 */
export function assertSybillaUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`sybilla: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`sybilla: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== ALLOWED_HOST) {
    throw new Error(`sybilla: untrusted hostname "${parsed.hostname}" — must be ${ALLOWED_HOST}`);
  }
  return url;
}

/**
 * Parse the Sybilla careers page into postings.
 *
 * Postings are `<a href="https://sybillatechnologies.com/career/<slug>/">`
 * anchors whose text is the title (minimum 3 chars). A page that carries the
 * host but no anchors is a markup change → throw. Zero anchors reads as an
 * empty board → [].
 *
 * @param {unknown} html
 * @param {string} company
 * @returns {Job[]}
 */
export function parseSybillaListing(html, company) {
  const source = String(html ?? '');
  if (!source.trim()) {
    throw new Error('sybilla: empty careers page');
  }
  if (!/sybilla/i.test(source)) {
    throw new Error('sybilla: page does not look like a Sybilla careers page (no sybilla marker)');
  }
  if (!/<a[^>]+href=/i.test(source)) {
    throw new Error('sybilla: page has no navigable links — not a real listing page');
  }

  const re = /<a[^>]+href="(https:\/\/sybillatechnologies\.com\/career\/([^"\/]+)\/)"[^>]*>([\s\S]*?)<\/a>/gi;
  const anchors = [...source.matchAll(re)];
  if (anchors.length === 0) {
    return [];
  }

  const jobs = [];
  const seen = new Set();
  for (const [, jobUrl, slug, body] of anchors) {
    if (seen.has(jobUrl)) continue;
    seen.add(jobUrl);

    const title = visibleText(body);
    if (!title || title.length < 3) continue;

    jobs.push({
      title,
      url: jobUrl,
      company,
      location: 'Bydgoszcz, Poland (Remote / Hybrid)',
      listingIdentity: { ats_provider: 'sybilla', board_slug: 'sybilla', posting_id: slug },
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'sybilla',

  detect(entry) {
    if (entry?.provider === 'sybilla') return { url: LIST_URL };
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
    return parseSybillaListing(listing, String(entry?.name ?? ''));
  },
};
