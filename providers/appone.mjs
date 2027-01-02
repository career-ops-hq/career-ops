// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// AppOne provider (jobs.appone.com career portals).
// Target list: `tracked_companies:` — one entry per employer board at
// `https://jobs.appone.com/<board>`. A single-company ATS adapter.
//
// The portal page is an Angular app; it fills itself from one public JSON
// request, which returns the whole board in a single response (no paging):
//
//   GET https://jobs.appone.com/api/portal/v1/companyjobposts/<board>
//   → { companyName, jobPosts: [{ jobPostId, jobTitle, jobType, location,
//       datePosted, workplaceType, jobPostUrl }] }
//
// Posting URLs are rebuilt as `https://apply.appone.com/job/<jobPostId>` (the
// shape the payload's own `jobPostUrl` has) rather than trusting a URL string
// from the response. No detail pages are fetched.

import { coerceId } from './_ids.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { workplaceField } from './_workplace-type.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { fetchJsonWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const BOARD_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
// First path segments on jobs.appone.com that are not an employer board.
const RESERVED = new Set(['api', 'assets', 'job', 'jobs', 'portal', 'company-images']);

/**
 * Board slug from an entry's `api` / `careers_url`. Only the host is trusted
 * (`jobs.appone.com`, exactly); the first path segment is the board.
 * @param {any} entry
 * @returns {string | null}
 */
function resolveBoard(entry) {
  for (const raw of [entry?.api, entry?.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed;
    try { parsed = new URL(raw.trim()); } catch { continue; }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    if (parsed.hostname.toLowerCase() !== 'jobs.appone.com') continue;
    const seg = parsed.pathname.split('/').filter(Boolean)[0];
    if (seg && BOARD_RE.test(seg) && !RESERVED.has(seg.toLowerCase())) return seg;
  }
  return null;
}

/** @param {unknown} value */
function toEpochMs(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Normalize a companyjobposts response. Exported for unit tests.
 * `jobPosts: []` is an empty board; any other envelope throws; a malformed row
 * is dropped.
 * @param {any} json
 * @param {string} board
 * @param {string} companyName
 */
export function parseAppOneResponse(json, board, companyName) {
  const rows = json && typeof json === 'object' && Array.isArray(json.jobPosts) ? json.jobPosts : null;
  if (!rows) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
    throw new Error(`appone: unexpected response for ${companyName} — expected jobPosts[], got: [${got}]`);
  }
  const jobs = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const rawId = typeof row.jobPostId === 'string' ? row.jobPostId : undefined;
    const id = coerceId(row.jobPostId);
    const title = typeof row.jobTitle === 'string' ? decodeEntities(row.jobTitle).replace(/\s+/g, ' ').trim() : '';
    const seg = id ? safeEncodeURIComponent(id) : null;
    if (!title || !id || seg === null || seen.has(id)) continue;
    seen.add(id);
    const postedAt = toEpochMs(row.datePosted);
    const location = typeof row.location === 'string' ? decodeEntities(row.location).replace(/\s+/g, ' ').trim() : '';
    jobs.push({
      title,
      url: `https://apply.appone.com/job/${seg}`,
      company: companyName,
      location,
      ...(postedAt !== undefined ? { postedAt } : {}),
      ...employmentTypeField(row.jobType),
      ...workplaceField(row.workplaceType),
      ...(rawId === id && !/\p{Cc}/u.test(id) ? { listingIdentity: { ats_provider: 'appone', board_slug: board, posting_id: id } } : {}),
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'appone',

  detect(entry) {
    const board = resolveBoard(entry);
    return board ? { url: `https://jobs.appone.com/${board}` } : null;
  },

  async fetch(entry, ctx) {
    const board = resolveBoard(entry);
    if (!board) throw new Error(`appone: cannot derive a jobs.appone.com/<board> slug for ${entry?.name}`);
    const apiUrl = `https://jobs.appone.com/api/portal/v1/companyjobposts/${board}`; // board is restricted to [A-Za-z0-9_-] by resolveBoard
    const json = await fetchJsonWithRetry(ctx, apiUrl, { redirect: 'error' });
    return parseAppOneResponse(json, board, String(entry?.name || ''));
  },
};
