// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { coerceId } from './_ids.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

// ClearCompany (ClearCo) provider — a single-company ATS adapter
// (→ tracked_companies:). A ClearCompany tenant embeds its job list on its
// own branded careers page with a script tag:
//
//   <script src="https://careers-content.clearcompany.com/js/v1/career-site.js?siteId=<GUID>">
//
// and that widget reads a public, no-auth JSON API keyed on the same siteId:
//
//   GET https://careers-api.clearcompany.com/v1/<siteId>?pageIndex=N&pageSize=M
//   → { results: [{ id, userDefinedId, positionTitle, description, postedDate,
//        openDate, location, locations: [{ city, subdivision, country, isRemote }],
//        brandName, applyLink, ... }],
//       currentPageIndex, totalCount, currentPageCount }
//
// `pageIndex` is 0-based (the widget's own comment says so); a page past the
// end answers `results: []`. The widget sends its configured `pageSize` (10
// by default); whether the server honours or clamps a larger one could not be
// checked live, since the tenant had too few postings to tell. So a short page
// is never read as the end of the board, and neither is `totalCount` (a
// reported total is not proof: providers/_paginate.mjs). The walk ends only
// when the board proves it: an empty page, or a page of rows already seen
// (what a server ignoring pageIndex returns). There is no page cap.
//
// The branded careers page is the only "job page" a tenant has, and its URL is
// not in the payload, so there is nothing to build a posting URL from except
// `applyLink`: an absolute `https://jobs.clearcompany.com/careers/jobs/<id>/apply`
// page that serves the posting and its application form. That is the canonical
// `Job.url`. The widget treats an `applyLink` containing `@` as an
// email-to-apply posting (the link is then a bare address); such a row has no
// URL to dedup on and is dropped, as is any non-https link.
//
// Detection: the siteId is the tenant key, so detect() claims the two URLs that
// carry it — the API URL itself, or the embed-script URL a user finds in the
// careers page source. A branded careers page is never claimed (shape 1 in
// ADDING_A_PROVIDER.md). The fetched URL is rebuilt from a fixed literal host
// plus a GUID-validated siteId, so no input host or path reaches the request.

const API_HOST = 'careers-api.clearcompany.com';
const EMBED_HOST = 'careers-content.clearcompany.com';
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PAGE_SIZE = 100;
const PAGE_DELAY_MS = 200;

/**
 * Extract the siteId from an API URL (`careers-api.clearcompany.com/v1/<siteId>`)
 * or an embed-script URL (`careers-content.clearcompany.com/...?siteId=<siteId>`).
 * @param {unknown} raw
 * @returns {string | null} lower-cased siteId, or null
 */
export function extractSiteId(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  let candidate = null;
  if (host === API_HOST) {
    const m = u.pathname.match(/^\/v1\/([^/]+)\/?$/);
    candidate = m ? m[1] : null;
  } else if (host === EMBED_HOST) {
    // The widget lowercases its own script URL before reading params, so the
    // key is matched case-insensitively too.
    for (const [k, v] of u.searchParams) {
      if (k.toLowerCase() === 'siteid') { candidate = v; break; }
    }
  }
  return candidate && GUID_RE.test(candidate) ? candidate.toLowerCase() : null;
}

/**
 * @param {import('./_types.js').PortalEntry} entry
 * @returns {string | null} the API base URL for the entry's tenant
 */
export function resolveApiUrl(entry) {
  const siteId = extractSiteId(entry?.api) || extractSiteId(entry?.careers_url);
  return siteId ? `https://${API_HOST}/v1/${siteId}` : null;
}


/** @param {unknown} value @returns {number | undefined} */
function toEpochMs(value) {
  if (typeof value !== 'string' || !value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** @param {unknown} raw @returns {string | null} */
function httpsUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/** @param {any} row @returns {string} */
export function jobLocation(row) {
  if (typeof row?.location === 'string' && row.location.trim()) return row.location.trim();
  const first = Array.isArray(row?.locations) ? row.locations[0] : null;
  if (!first || typeof first !== 'object') return '';
  const parts = [first.city, first.subdivisionFullName || first.subdivision, first.country]
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean);
  const place = parts.join(', ');
  if (first.isRemote === true) return place ? `Remote (${place})` : 'Remote';
  return place;
}

/**
 * Map one API page to { rawCount, rawIds, total, jobs }. Throws when the envelope is
 * not the documented `{ results: [] }` shape; drops a single malformed row.
 * @param {any} json
 * @param {string} company
 */
export function parseClearCompanyPage(json, company) {
  const rows = json && Array.isArray(json.results) ? json.results : null;
  if (!rows) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
    throw new Error(`clearcompany: unexpected response — expected results[], got: [${got}]`);
  }
  const total = typeof json.totalCount === 'number' && Number.isFinite(json.totalCount) ? json.totalCount : null;
  const jobs = [];
  // Identity of every raw row, malformed rows included, so a repeat of a page
  // can be told apart from a page whose rows were all dropped.
  const rawIds = rows.map((r, n) => {
    const key = r && typeof r === 'object' ? r.id ?? r.applyLink ?? null : null;
    return key !== null && key !== undefined && key !== '' ? `id:${key}` : `#${n}:${JSON.stringify(r)?.slice(0, 200)}`;
  });
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const title = typeof row.positionTitle === 'string' ? row.positionTitle.replace(/\s+/g, ' ').trim() : '';
    const url = httpsUrl(row.applyLink);
    if (!title || !url) continue;
    /** @type {import('./_types.js').Job} */
    const job = { title, url, company, location: jobLocation(row) };
    const postedAt = toEpochMs(row.postedDate) ?? toEpochMs(row.openDate);
    if (postedAt !== undefined) job.postedAt = postedAt;
    const requisitionId = coerceId(row.userDefinedId);
    if (requisitionId !== undefined) job.requisitionId = requisitionId;
    const description = htmlToText(row.description);
    if (description) job.description = description;
    jobs.push(job);
  }
  return { rawCount: rows.length, rawIds, total, jobs };
}

/** @type {Provider} */
export default {
  id: 'clearcompany',

  detect(entry) {
    const url = resolveApiUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry, ctx) {
    const apiUrl = resolveApiUrl(entry);
    if (!apiUrl) {
      throw new Error(`clearcompany: cannot derive the siteId for ${entry?.name} — set careers_url or api to https://${API_HOST}/v1/<siteId>`);
    }
    const probing = Number.isInteger(Number(ctx?.maxPages)) && Number(ctx?.maxPages) > 0;
    // First page, or any page during a probe: a failure propagates unwrapped,
    // so a dead tenant reads as broken and ProbePageBudgetReached survives. A
    // later page that fails (or answers 200 with a broken envelope: parsed
    // inside fetchPage) keeps the pages already read, reported 'fetch-error'.
    const walk = await paginate(ctx, entry, {
      start: 0,
      idOf: (job) => job.url,
      onError: probing ? 'throw' : 'partial',
      fetchPage: async (page) => {
        if (page > 0) await sleep(PAGE_DELAY_MS, ctx);
        const parsed = parseClearCompanyPage(await fetchJsonWithRetry(ctx, `${apiUrl}?pageIndex=${page}&pageSize=${PAGE_SIZE}`, { redirect: 'error' }), entry.name);
        // A short page is not an end (the server may clamp pageSize below
        // ours); the empty page after the last one is.
        return { items: parsed.jobs, ids: parsed.rawIds, next: page + 1, ...(parsed.total !== null ? { total: parsed.total } : {}) };
      },
    });
    if (walk.error) {
      console.error(`⚠️  clearcompany: ${entry.name} truncated at page ${walk.pages + 1} (${walk.items.length}${walk.total !== null ? ` of ${walk.total}` : ''} jobs): ${/** @type {any} */ (walk.error)?.message}`);
    }
    return reportWalks(walk.items, 'clearcompany', entry.name, [walk.truncated]);
  },
};
