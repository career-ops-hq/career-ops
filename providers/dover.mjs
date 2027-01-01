// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Dover provider — single-company ATS adapter (→ tracked_companies:).
// Auto-detects a Dover-hosted careers page in either public URL form,
//   https://app.dover.com/<Company>/careers/<board-uuid>
//   https://app.dover.com/jobs/<slug>   (also https://jobs.dover.com/<slug>)
// and reads the public zero-auth list endpoint the page itself calls:
//   GET https://app.dover.com/api/v1/careers-page/<board-uuid>/jobs?limit=300&offset=<n>
// The `/jobs/<slug>` form carries no board id, so fetch() first resolves the
// slug with one extra request,
//   GET https://app.dover.com/api/v1/careers-page-slug/<slug>   → { id, slug, name, ... }
// (`id` is the board uuid; an unknown slug is a 404, which surfaces as an error
// rather than an empty board). detect() stays synchronous and request-free.
// Response: Django REST Framework pagination, `{ count, next, previous, results }`,
// each result `{ id, title, locations: [{ location_type, location_option:
// { display_name, location_type, city, state, country }, name, is_primary }],
// workplace_type, is_published, is_sample }`. No posting date and no
// description in the list payload.
//
// The posting URL is the apply page Dover's own careers page links to,
// `https://app.dover.com/apply/<Company>/<job-id>`, with <Company> taken from
// the careers_url path so the URL matches the link a user copies off the page.
// A `/jobs/<slug>` URL has no company segment, so it uses the company `name`
// the slug lookup returns (the apply page loads by job id alone; the segment is
// cosmetic), falling back to the slug.
//
// Location: Dover tags a worldwide-remote role with a REGION option whose
// display_name is "International" and whose country is "US". Read naively
// (city/state/country), that reads as a US role; at least one aggregator
// re-listing turned it into "International Falls, MN, USA". This provider
// renders it the way Dover's page does, "Remote (International)".

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { normalizeWorkplaceType, workplaceField } from './_workplace-type.mjs';

const HOST = 'app.dover.com';
// The public host of the same slug boards (https://jobs.dover.com/<slug>). Only the
// slug is read from it; every request still goes to HOST (its robots.txt disallows /api/).
const SLUG_HOST = 'jobs.dover.com';
// First path segments on jobs.dover.com that are site routes, not board slugs.
const SLUG_HOST_RESERVED = new Set(['api', 'apply', 'jobs', 'static', 'login', 'signup', 'settings', 'admin', 'feed', 'oauth', 'hooks', 'mcp']);
const API_BASE = `https://${HOST}/api/v1/careers-page`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Observed slugs look like `acme` or `acme-0ef01d90`: alphanumeric edges with
// hyphens/underscores inside, never a dot, slash or percent-escape. Checked
// before the slug is interpolated into an API path.
const SLUG_RE = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,98}[A-Za-z0-9])?$/;

// The page size Dover's own careers page requests.
const PAGE_SIZE = 300;

// Page ceiling, independent of what `count` / `next` report. 5 * 300 = 1,500
// postings is already far beyond any Dover customer seen (startups, 1-10 roles).
const DEFAULT_MAX_PAGES = 5;
const MAX_PAGES_CAP = 20;

const INTER_PAGE_DELAY_MS = 200;
const RETRY_POLICY = { retries: 2 };

const STOP_REASON = {
  COMPLETE: 'complete',
  CAP: 'cap',
  FETCH_ERROR: 'fetch-error',
};

/**
 * Resolve the board a careers_url names. Three forms:
 *   - `https://app.dover.com/<Company>/careers/<board-uuid>` →
 *     `{ company, board, slug: null }`
 *   - `https://app.dover.com/jobs/<slug>` → `{ company: <slug>, board: null, slug }`;
 *     the board uuid is resolved from the slug at fetch time.
 *   - `https://jobs.dover.com/<slug>` → the same slug form.
 * Returns null for any other host, a non-https URL, or any other path.
 * @param {import('./_types.js').PortalEntry} entry
 * @returns {{ company: string, board: string, slug: null } | { company: string, board: null, slug: string } | null}
 */
export function resolveBoard(entry) {
  const raw = typeof entry?.careers_url === 'string' ? entry.careers_url : '';
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  const host = parsed.hostname.replace(/\.+$/, '').toLowerCase();
  if (parsed.protocol !== 'https:' || (host !== HOST && host !== SLUG_HOST) || parsed.username || parsed.password || parsed.port) return null;
  const [company, marker, board] = parsed.pathname.split('/').filter(Boolean);
  if (host === SLUG_HOST) {
    if (!company || !SLUG_RE.test(company) || SLUG_HOST_RESERVED.has(company.toLowerCase())) return null;
    return { company, board: null, slug: company };
  }
  // The <Company>/careers/<uuid> route is checked first: a company literally
  // named "jobs" gives /jobs/careers/<uuid>, which must not be read as the
  // /jobs/<slug> form with slug "careers" (that would discard the board id).
  if (company && marker === 'careers' && board && UUID_RE.test(board)) {
    let decoded;
    try {
      decoded = decodeURIComponent(company);
    } catch {
      decoded = company;
    }
    if (decoded === '.' || decoded === '..') decoded = 'company';
    return { company: decoded, board: board.toLowerCase(), slug: null };
  }
  if (company === 'jobs' && marker && SLUG_RE.test(marker)) {
    return { company: marker, board: null, slug: marker };
  }
  return null;
}

/** @param {string} slug */
function slugUrlFor(slug) {
  // slug is config-derived and already restricted to SLUG_RE.
  return `https://${HOST}/api/v1/careers-page-slug/${encodeURIComponent(slug)}`;
}

/** @param {string} board @param {number} page */
function apiUrlFor(board, page) {
  // board is config-derived and already restricted to UUID_RE.
  const url = new URL(`${API_BASE}/${encodeURIComponent(board)}/jobs`);
  url.searchParams.set('limit', String(PAGE_SIZE));
  url.searchParams.set('offset', String(page * PAGE_SIZE));
  return url.href;
}

/** Resolve the page cap: a positive integer `max_pages` on the entry, capped. */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/**
 * Render one Dover location the way Dover's careers page does:
 * REMOTE → "Remote (<place>)", HYBRID → "<place> (Hybrid)", otherwise "<place>".
 * @param {any} loc
 */
function formatLocation(loc) {
  if (!loc || typeof loc !== 'object') return '';
  const option = loc.location_option && typeof loc.location_option === 'object' ? loc.location_option : {};
  const place = [option.display_name, loc.name].find((v) => typeof v === 'string' && v.trim())?.trim() || '';
  const type = typeof loc.location_type === 'string' ? loc.location_type.toUpperCase() : '';
  if (type === 'REMOTE') return place ? `Remote (${place})` : 'Remote';
  if (type === 'HYBRID') return place ? `${place} (Hybrid)` : 'Hybrid';
  return place;
}

/** Map Dover's workplace_type (REMOTE / IN_OFFICE / HYBRID, or a label) to the shared workplaceType values. */
function workplaceFromDoverType(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const key = value.trim().toUpperCase();
  if (key === 'REMOTE') return 'remote';
  if (key === 'HYBRID') return 'hybrid';
  if (key === 'IN_OFFICE' || key === 'ONSITE' || key === 'ON_SITE') return 'onsite';
  return normalizeWorkplaceType(value);
}

/**
 * Parse one page of the careers-page jobs endpoint. Exported for unit tests.
 *
 * Field mapping → the normalized Job shape:
 *   - title:    `title`, trimmed (postings without one are dropped).
 *   - url:      `https://app.dover.com/apply/<Company>/<id>` — <Company> from
 *               the careers_url, <id> host-controlled and surrogate-safe encoded.
 *   - company:  the portal entry name.
 *   - location: every location rendered by formatLocation, primary first,
 *               joined with " · "; "Remote" when there are none and
 *               workplace_type is REMOTE.
 * Unpublished (`is_published: false`) and sample (`is_sample: true`) rows are
 * dropped.
 *
 * @param {any} json
 * @param {{ companyName: string, companySegment: string }} opts
 * @returns {{ jobs: Array<{title: string, url: string, company: string, location: string, workplaceType?: 'remote' | 'hybrid' | 'onsite'}>, rawCount: number, hasNext: boolean }}
 */
export function parseDoverPage(json, { companyName, companySegment }) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.results)) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
    throw new Error(`dover: unexpected response — expected results[], got: [${got}]`);
  }
  const rawCount = json.results.length;
  const jobs = [];
  for (const j of json.results) {
    if (!j || typeof j !== 'object') continue;
    if (j.is_published === false || j.is_sample === true) continue;
    const title = typeof j.title === 'string' ? j.title.trim() : '';
    if (!title) continue;
    const idSeg = typeof j.id === 'string' && j.id ? safeEncodeURIComponent(j.id) : null;
    if (!idSeg) continue;

    const locs = Array.isArray(j.locations) ? [...j.locations] : [];
    locs.sort((a, b) => Number(Boolean(b?.is_primary)) - Number(Boolean(a?.is_primary)));
    let location = [...new Set(locs.map(formatLocation).filter(Boolean))].join(' · ');
    if (!location && typeof j.workplace_type === 'string' && j.workplace_type.toUpperCase() === 'REMOTE') {
      location = 'Remote';
    }

    jobs.push({
      title,
      url: `https://${HOST}/apply/${companySegment}/${idSeg}`,
      company: companyName,
      location,
      ...workplaceField(workplaceFromDoverType(j.workplace_type)),
    });
  }
  return { jobs, rawCount, hasNext: typeof json.next === 'string' && json.next !== '' };
}

/** @type {Provider} */
export default {
  id: 'dover',

  detect(entry) {
    const board = resolveBoard(entry);
    if (!board) return null;
    return { url: board.slug ? slugUrlFor(board.slug) : apiUrlFor(board.board, 0) };
  },

  /**
   * @param {{ name?: string, careers_url?: string, max_pages?: number }} entry
   * @param {{ fetchJson: (url: string, opts?: object) => Promise<any>, maxPages?: number, sleep?: (ms: number) => Promise<void> }} ctx
   */
  async fetch(entry, ctx) {
    const board = resolveBoard(entry);
    if (!board) throw new Error(`dover: cannot derive API URL for ${entry.name}`);

    const maxPages = resolveMaxPages(entry);
    const ctxMaxPages = Number(ctx?.maxPages);
    const ctxCap = ctxMaxPages > 0 ? ctxMaxPages : Infinity;
    const pagesToFetch = Math.min(maxPages, ctxCap);
    const probing = ctxCap !== Infinity;

    // A /jobs/<slug> URL names the board by slug; resolve it to the board uuid
    // and the company name first. Any failure here (404 for an unknown slug, a
    // body without a board uuid) throws: a board that cannot be resolved is
    // broken, not empty. A probe gets no retries, as for the list requests.
    let boardId = board.board;
    let company = board.company;
    if (board.slug) {
      const lookup = await fetchJsonWithRetry(
        ctx,
        slugUrlFor(board.slug),
        { redirect: 'error' },
        probing ? { retries: 0 } : RETRY_POLICY,
      );
      const id = lookup && typeof lookup === 'object' && typeof lookup.id === 'string' ? lookup.id.trim() : '';
      if (!UUID_RE.test(id)) {
        const got = lookup && typeof lookup === 'object' ? Object.keys(lookup).join(', ') : typeof lookup;
        throw new Error(`dover: unexpected slug lookup response for "${board.slug}" — expected an id (uuid), got: [${got}]`);
      }
      boardId = id.toLowerCase();
      const name = typeof lookup.name === 'string' ? lookup.name.trim() : '';
      if (name) company = name;
    }
    // lookup.name from `/jobs/<slug>` is host-controlled API data: encode
    // surrogate-safely and refuse `.`/`..` path traversal segments, falling back
    // to the validated slug (already restricted to SLUG_RE).
    const encodedCompany = company && company !== '.' && company !== '..' ? safeEncodeURIComponent(company) : null;
    const companySegment = encodedCompany ?? safeEncodeURIComponent(board.slug || 'company') ?? 'company';
    const companyName = entry.name || company;

    const jobs = [];
    let stopReason = STOP_REASON.COMPLETE;
    let page = 0;
    for (; page < pagesToFetch; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      let json;
      try {
        // A status-less failure is retryable. verify-portals probes with
        // ctx.maxPages set and wants that failure back at once, so a probe
        // gets no retries. A normal scan keeps RETRY_POLICY (two retries).
        json = await fetchJsonWithRetry(
          ctx,
          apiUrlFor(boardId, page),
          { redirect: 'error' },
          probing ? { retries: 0 } : RETRY_POLICY,
        );
      } catch (err) {
        if (probing || page === 0) throw err;
        const attempts = err?.attempts ?? RETRY_POLICY.retries + 1;
        console.error(`⚠️  dover: ${entry.name} truncated at page ${page + 1} of ${pagesToFetch} after ${attempts} attempts (${jobs.length} jobs): ${err.message}`);
        stopReason = STOP_REASON.FETCH_ERROR;
        break;
      }
      const { jobs: pageJobs, rawCount, hasNext } = parseDoverPage(json, { companyName, companySegment });
      jobs.push(...pageJobs);
      // Natural end: a short page (raw count, before row filtering) or no `next`.
      // Break WITHOUT incrementing page so a short last-allowed page is not
      // mistaken for a ceiling stop below.
      if (rawCount < PAGE_SIZE || !hasNext) break;
    }

    // Never during a probe: on a max_pages: 1 entry the probe's one page is also
    // the entry's last, so pagesToFetch === maxPages alone cannot tell them
    // apart (#7180).
    if (stopReason === STOP_REASON.COMPLETE && page === pagesToFetch && pagesToFetch === maxPages && !probing) {
      stopReason = STOP_REASON.CAP;
      console.error(`⚠️  dover: ${entry.name} truncated at max_pages=${maxPages} (${jobs.length} jobs) — raise max_pages on this entry for more`);
    }
    // Canonical partial-read signal (lib/board-truncation.mjs): scan.mjs logs
    // the board `partial`, not `reachable`. A probe never gets here with
    // either reason (it throws on a failure and stops below the cap).
    if (!probing && (stopReason === STOP_REASON.CAP || stopReason === STOP_REASON.FETCH_ERROR)) {
      /** @type {any} */ (jobs).truncated = { reason: stopReason === STOP_REASON.CAP ? 'page-cap' : 'fetch-error', fetched: jobs.length };
    }

    return jobs;
  },
};
