// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// joinup.ch provider — Swiss startup job platform.
//
// https://joinup.ch/jobs server-renders the newest page of postings into the
// React Server Components payload (`self.__next_f.push([1, "..."])` script
// chunks) as a dehydrated query: `"pages":[[ {job}, {job}, ... ]]`. Each job:
//   { id, title, locationLabel, workMode, jobType, publishedAt, company,
//     startupSlug, ... }
// Public posting URL: https://joinup.ch/jobs/{id}
//
// The old /browse/jobs page (Typesense results in __NEXT_DATA__) now answers
// 404. Results come newest-first, so the SSR page reliably holds the latest
// postings, which is what a periodic scan needs. Older roles are mostly also
// tracked through the employer's own ATS.
//
// Only that first page is read, so a full page is reported as partial
// (`truncated.reason = 'first-page-only'`) and scan.mjs does not log the board
// as completely read.
//
// Auto-detects from a careers_url whose host is joinup.ch.

import { markTruncated } from '../lib/board-truncation.mjs';

// Postings the server renders on the first page.
const FIRST_PAGE_SIZE = 20;

// `publishedAt` is an ISO string; numeric epochs are handled too. Non-positive
// values are treated as missing rather than dating the posting to 1970.
function toEpochMs(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    // Values below 1e12 are Unix seconds; at or above, already ms.
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) || ms <= 0 ? null : ms;
}

const BROWSE_URL = 'https://joinup.ch/jobs';

// The RSC payload is a list of script chunks, each holding one JSON string
// literal. Unescape them and join, since a job object can straddle two chunks.
/** @param {string} html */
function flightPayload(html) {
  let out = '';
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try { out += JSON.parse(m[1]); } catch (err) {
      // A dropped chunk could hide a job or corrupt the list, so fail closed.
      throw new Error(`joinup: a payload chunk is not a valid string literal (structure changed?) — ${/** @type {Error} */ (err).message}`);
    }
  }
  return out;
}

// Slice the balanced [...] that starts at `start`, honouring JSON strings.
/** @param {string} text @param {number} start */
function balancedArray(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '[') depth++;
    else if (c === ']' && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

/**
 * Read the first page of jobs out of the /jobs HTML. Throws when the payload
 * or the jobs list is missing or unparseable: that is a scraper break, not an
 * empty board.
 * @param {string} html
 * @returns {any[]}
 */
export function parseJoinupJobs(html) {
  const flight = flightPayload(String(html ?? ''));
  const marker = '"pages":[[';
  const at = flight.indexOf(marker);
  if (at === -1) throw new Error('joinup: jobs page carries no "pages" list in its payload (structure changed?)');
  const raw = balancedArray(flight, at + marker.length - 1);
  if (raw === null) throw new Error('joinup: jobs list in the page payload is cut off (structure changed?)');
  let jobs;
  try { jobs = JSON.parse(raw); } catch (err) {
    throw new Error(`joinup: failed to parse the jobs list — ${/** @type {Error} */ (err).message}`);
  }
  return Array.isArray(jobs) ? jobs : [];
}

/** @type {Provider} */
export default {
  id: 'joinup',

  detect(entry) {
    let host;
    try { host = new URL(entry.careers_url || '').hostname; } catch { return null; }
    return /(^|\.)joinup\.ch$/i.test(host) ? { url: BROWSE_URL } : null;
  },

  async fetch(entry, ctx) {
    // redirect:'error' — BROWSE_URL is pinned to joinup.ch (https); a 3xx must
    // not be followed to a private/metadata IP (matches every other provider).
    const html = await ctx.fetchText(BROWSE_URL, { redirect: 'error' });
    let hits;
    try {
      hits = parseJoinupJobs(html);
    } catch (err) {
      const label = entry?.name ? `joinup: ${entry.name}: ` : 'joinup: ';
      throw new Error(/** @type {Error} */ (err).message.replace(/^joinup: /, () => label));
    }
    const jobs = hits
      .filter(h => h && typeof h.id === 'string' && /^[0-9a-f-]{36}$/i.test(h.id) && typeof h.title === 'string' && h.title.trim())
      .map(h => ({
        title: h.title.trim(),
        url: `https://joinup.ch/jobs/${h.id}`,
        company: (typeof h.company === 'string' && h.company.trim()) || entry.name || '',
        location: typeof h.locationLabel === 'string' ? h.locationLabel : '',
        postedAt: toEpochMs(h.publishedAt) ?? undefined,
      }));
    // A full first page is the only sign there may be more.
    if (hits.length >= FIRST_PAGE_SIZE) markTruncated(jobs, 'first-page-only', { fetched: hits.length });
    return jobs;
  },
};
