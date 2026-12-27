// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

import { visibleText } from './_html-to-text.mjs';
import { fetchTextWithRetry } from './_http.mjs';

// Telesat provider — single-company careers page for the Canadian satellite
// communications operator (www.telesat.com, Lightspeed LEO constellation).
// No third-party ATS is involved, so none of the feed-based providers match.
//
// The board is one server-rendered page, `/careers/jobs/`, whose postings sit
// in `<a href="/careers/jobs/<id>">` anchors carrying a `large` span (title),
// a `small` span (location) and a `medium` span (department). One list request
// per scan, no auth.
//
//   - A page that carries the telesat.com host but no `/careers/jobs/` anchors
//     is a markup change → throw, not an empty board.
//   - A page with zero anchors is a genuinely empty board → [].
//
// Stable posting id: the numeric/id segment in the job URL, surfaced via
// listingIdentity.
//
// Wiring (a single employer, so it goes under tracked_companies:):
//   - name: Telesat
//     careers_url: https://www.telesat.com/careers/jobs/

const LIST_URL = 'https://www.telesat.com/careers/jobs/';
const ALLOWED_HOST = 'www.telesat.com';
const DEFAULT_LOCATION = 'Global / Canada';

/**
 * Reject anything that is not an HTTPS URL on the www.telesat.com host. Job
 * URLs are built from the id segment captured from the listing page, so they
 * are validated before being fetched.
 * @param {string} id
 */
export function assertTelesatId(id) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
    throw new Error(`telesat: unsafe job id: ${JSON.stringify(id)}`);
  }
  return id;
}

/**
 * Build the absolute job URL from a listing page id segment.
 * @param {string} id
 */
export function buildTelesatJobUrl(id) {
  return `https://www.telesat.com/careers/jobs/${assertTelesatId(id)}`;
}

/**
 * Parse the Telesat careers page into postings.
 *
 * Postings are `<a href="/careers/jobs/<id>">` anchors carrying a `large` span
 * (title), a `small` span (location) and a `medium` span (department). A page
 * that carries the host but no anchors is a markup change → throw. Zero
 * anchors reads as an empty board → [].
 *
 * @param {unknown} html
 * @param {string} company
 * @returns {Job[]}
 */
export function parseTelesatListing(html, company) {
  const source = String(html ?? '');
  if (!source.trim()) {
    throw new Error('telesat: empty careers page');
  }
  if (!/telesat/i.test(source)) {
    throw new Error('telesat: page does not look like a Telesat careers page (no telesat marker)');
  }
  if (!/<a[^>]+href=/i.test(source)) {
    throw new Error('telesat: page has no navigable links — not a real listing page');
  }

  const re = /<a[^>]+href=["'](?:\/careers\/jobs\/|https?:\/\/[^"']*telesat\.com\/careers\/jobs\/)([a-zA-Z0-9_-]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const anchors = [...source.matchAll(re)];
  if (anchors.length === 0) {
    return [];
  }

  const jobs = [];
  const seen = new Set();
  for (const [, id, body] of anchors) {
    if (seen.has(id)) continue;
    seen.add(id);

    const titleM = body.match(/<span class=['"]large['"]>([\s\S]*?)<\/span>/i);
    const title = titleM ? visibleText(titleM[1]) : '';
    if (!title) continue;

    const locM = body.match(/<span class=['"]small['"]>([\s\S]*?)<\/span>/i);
    const deptM = body.match(/<span class=['"]medium['"]>([\s\S]*?)<\/span>/i);

    jobs.push({
      title,
      url: buildTelesatJobUrl(id),
      company,
      location: locM ? visibleText(locM[1]) : DEFAULT_LOCATION,
      ...(deptM ? { department: visibleText(deptM[1]) } : {}),
      listingIdentity: { ats_provider: 'telesat', board_slug: 'telesat', posting_id: id },
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'telesat',

  detect(entry) {
    if (entry?.provider === 'telesat') return { url: LIST_URL };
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
    return parseTelesatListing(listing, String(entry?.name ?? ''));
  },
};
