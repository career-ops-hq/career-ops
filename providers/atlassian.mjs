// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { coerceId } from './_ids.mjs';

// Atlassian provider — Atlassian runs a custom careers site (iCIMS-backed) but
// fronts it with a single public, auth-free JSON feed of every open posting:
//   GET https://www.atlassian.com/endpoint/careers/listings
// Each item carries title, category, a messy locations[] array, and two iCIMS
// URLs: portalJobPost.portalUrl, the posting page (".../job"), and applyUrl,
// the application form (".../job?mode=apply"). The posting page is the one the
// row keeps — it is what a liveness check or a JD fetch needs to read — with
// applyUrl as the fallback. One request returns the full board (~290 jobs on
// 2026-09-24), so there is no pagination to handle.
//
// Wire up with `provider: atlassian` in portals.yml (careers_url is only used
// for the human-facing link). detect() also claims any www.atlassian.com
// careers URL so auto-detection works without the explicit field.

const LISTINGS_URL = 'https://www.atlassian.com/endpoint/careers/listings';
const ALLOWED_HOST = 'www.atlassian.com';

/** @param {string} url */
function assertAtlassianUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`atlassian: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`atlassian: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== ALLOWED_HOST)
    throw new Error(`atlassian: untrusted hostname "${parsed.hostname}" — must be ${ALLOWED_HOST}`);
  return url;
}

// Collapse the feed's whitespace-heavy location strings (e.g.
// "San Francisco - United States -   San Francisco, California 94104 United States")
// into a single line, joining multi-location postings with "; " so the
// scanner's substring location filter still matches city/country tokens.
/** @param {any} job */
function formatLocation(job) {
  const locs = Array.isArray(job.locations) ? job.locations : [];
  return locs.map(l => String(l).replace(/\s+/g, ' ').trim()).filter(Boolean).join('; ');
}

// The posting link the row keeps: the iCIMS posting page, else the apply form.
// Only an absolute http(s) URL string qualifies, so a relative path, a non-string
// or a javascript: link from the feed is dropped rather than copied into Job.url.
/** @param {any} job @returns {string|null} */
function postingUrl(job) {
  if (!job || typeof job !== 'object') return null;
  for (const raw of [job.portalJobPost?.portalUrl, job.applyUrl]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    try {
      const u = new URL(raw.trim());
      if ((u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password) return raw.trim();
    } catch {
      // relative or malformed — try the next candidate
    }
  }
  return null;
}

/** @type {Provider} */
export default {
  id: 'atlassian',

  detect(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const url = entry.careers_url;
    if (typeof url !== 'string') return null;
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && host === ALLOWED_HOST && /careers/i.test(parsed.pathname)) {
        return { url: LISTINGS_URL };
      }
    } catch {
      // not a URL — fall through
    }
    return null;
  },

  async fetch(entry, ctx) {
    assertAtlassianUrl(LISTINGS_URL);
    // redirect:'error' blocks SSRF via server-side redirects; with the host
    // assertion above the final host is guaranteed to stay www.atlassian.com.
    const json = /** @type {any} */ (await ctx.fetchJson(LISTINGS_URL, { redirect: 'error' }));
    // The feed is a bare array. Anything else means Atlassian changed the
    // endpoint's shape, and returning [] would read as "no open roles" forever —
    // name what arrived instead (the parseIbmResponse precedent in ibm.mjs).
    if (!Array.isArray(json)) {
      const keys = json && typeof json === 'object' ? Object.keys(json).slice(0, 8).join(', ') : typeof json;
      throw new Error(`atlassian: ${LISTINGS_URL} did not return an array of listings — got ${keys}`);
    }
    const jobs = json;
    /** @type {import('./_types.js').Job[]} */
    const out = [];
    for (const j of jobs) {
      // Null, primitive and malformed rows are skipped, never the board.
      if (!j || typeof j !== 'object') continue;
      const title = typeof j.title === 'string' ? j.title.trim() : '';
      const url = postingUrl(j);
      if (!title || !url) continue;
      const externalId = coerceId(j.id);
      out.push({
        title,
        url,
        company: entry?.name || 'Atlassian',
        location: formatLocation(j),
        // No postedAt. The feed's only date is portalJobPost.updatedDate, which
        // is when the posting was last EDITED — Job.postedAt is the publication
        // date (schema.org datePosted), and scan.mjs's max-age filter treats it
        // as one, so an old role edited yesterday would read as new. The value is
        // also a zone-less "2026-09-11 01:00 AM", which Date.parse reads in local
        // time (a 16h spread between UTC and Asia/Tokyo). An absent date means
        // "unknown", never "stale" — same call as successfactors.mjs.
        ...(externalId ? { externalId } : {}),
      });
    }
    return out;
  },
};
