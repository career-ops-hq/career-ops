// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

import { visibleText } from './_html-to-text.mjs';
import { fetchTextWithRetry } from './_http.mjs';

// THEVA provider — single-company careers page for the German high-temperature
// superconductor / fusion magnet tape startup (www.theva.de, Ismaning /
// Munich). No third-party ATS is involved, so none of the feed-based providers
// match.
//
// Target list: tracked_companies (one entry per employer; reference
// providers/ibm.mjs and providers/dassault.mjs).
//
// The board is one server-rendered page, `/karriere/`, whose postings are links
// to PDF uploads under `https://www.theva.de/wp-content/uploads/...pdf`. The
// link text is the title. Privacy / imprint PDFs are excluded. One list request
// per scan, no auth.
//
//   - A page that carries the theva.de host but no PDF upload links is a markup
//     change → throw, not an empty board.
//   - A page with zero PDF links (after filtering) reads as an empty board → [].
//
// Description is not available from the listing (the postings are PDFs), so
// `description` is omitted. THEVA does not expose stable posting ids, so no
// listingIdentity is set.
//
// Wiring (a single employer, so it goes under tracked_companies:):
//   - name: THEVA
//     careers_url: https://www.theva.de/karriere/

const LIST_URL = 'https://www.theva.de/karriere/';
const ALLOWED_HOST = 'www.theva.de';
const DEFAULT_LOCATION = 'Ismaning / Munich, Germany';
const DEPARTMENT = 'High-Temperature Superconductors (HTS)';

/** Privacy / imprint PDFs are not job postings. */
const NON_JOB = /datenschutz|privacy|impressum/i;

/**
 * Reject anything that is not an HTTPS PDF URL on the www.theva.de host.
 * PDF URLs come out of the listing page, i.e. from remote content, so they
 * are validated before being fetched.
 * @param {string} url
 */
export function assertThevaUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`theva: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`theva: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== ALLOWED_HOST) {
    throw new Error(`theva: untrusted hostname "${parsed.hostname}" — must be ${ALLOWED_HOST}`);
  }
  if (!/\.pdf(?:\?|$)/i.test(parsed.pathname)) {
    throw new Error(`theva: URL is not a PDF: ${url}`);
  }
  return url;
}

/**
 * Parse the THEVA careers page into postings.
 *
 * Postings are `<a href="https://www.theva.de/wp-content/uploads/...pdf">`
 * links whose text is the title. Privacy/imprint PDFs are excluded. A page
 * that carries the host but no PDF links is a markup change → throw. Zero
 * links reads as an empty board → [].
 *
 * @param {unknown} html
 * @param {string} company
 * @returns {Job[]}
 */
export function parseThevaListing(html, company) {
  const source = String(html ?? '');
  if (!source.trim()) {
    throw new Error('theva: empty careers page');
  }
  if (!/theva/i.test(source)) {
    throw new Error('theva: page does not look like a THEVA careers page (no theva marker)');
  }
  if (!/<a[^>]+href=/i.test(source)) {
    throw new Error('theva: page has no navigable links — not a real listing page');
  }

  const re = /<a[^>]+href=["'](https:\/\/www\.theva\.de\/wp-content\/uploads\/[^"']+\.pdf)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const links = [...source.matchAll(re)];
  if (links.length === 0) {
    return [];
  }

  const jobs = [];
  const seen = new Set();
  for (const [, pdfUrl, titleRaw] of links) {
    const title = visibleText(titleRaw);
    if (!title || seen.has(pdfUrl)) continue;
    if (NON_JOB.test(title) || NON_JOB.test(pdfUrl)) continue;
    let pdfUrlValid;
    try {
      pdfUrlValid = assertThevaUrl(pdfUrl);
    } catch {
      continue;
    }
    seen.add(pdfUrlValid);

    jobs.push({
      title,
      url: pdfUrlValid,
      company,
      location: DEFAULT_LOCATION,
      department: DEPARTMENT,
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'theva',

  detect(entry) {
    if (entry?.provider === 'theva') return { url: LIST_URL };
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
    return parseThevaListing(listing, String(entry?.name ?? ''));
  },
};
