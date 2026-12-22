// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Rippling provider — hits the tenant's public v2 board JSON API.
// Auto-detects from a careers_url like `https://ats.rippling.com/<slug>/jobs`
// (the `<slug>` is the first path segment).
//
// Board API (same origin as the careers pages — no separate API host):
//   GET https://ats.rippling.com/api/v2/board/<slug>/jobs?page=<n>&pageSize=<n>
// Response: `{ items: [...], page, pageSize, totalItems, totalPages }`, each
// item `{ id, name, url, department: { name }, locations: [{ name, ... }], language }`.
//
// The client itself caps pageSize at 1000; requesting that size returns a
// tenant's whole board in one request for any realistically-sized company —
// Rippling's own board, the largest tenant seen, runs 606 postings, still
// one page under that cap. A bigger board is walked page by page until the
// board proves its end (providers/_paginate.mjs): a short page, an empty page,
// or a page of rows already seen. There is no page or job cap; `totalPages` /
// `totalItems` are not trusted as the end (a posting fans out into one row per
// location, so the row count is not a posting count).

// Cloudflare in front of ats.rippling.com challenges Node's default TLS
// ClientHello, so _tls-connect.mjs gives this host a browser-like one, and
// requestOptionsForSlug() sends the browser-like headers that go with it.

import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry } from './_http.mjs';
import { ripplingBoardSlug } from './_rippling-board.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const CAREERS_HOST = 'ats.rippling.com';
const API_BASE = `https://${CAREERS_HOST}/api/v2/board`;

// Largest pageSize the client itself ever requests (see header comment).
const PAGE_SIZE = 1000;

// Delay between successive pages of one tenant's own pagination loop — the
// common single-page board never pays it.
const INTER_PAGE_DELAY_MS = 200;

const RETRY_POLICY = { retries: 2 };

/**
 * Resolve the tenant slug (e.g. `just-appraised-jobs`) from a careers_url.
 * Returns null for non-Rippling, malformed, or unsafe-slug URLs.
 * @param {import('./_types.js').PortalEntry} entry
 */
function resolveSlug(entry) {
  const raw = typeof entry.careers_url === 'string' ? entry.careers_url : '';
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.hostname !== CAREERS_HOST) return null;
  // A locale or /embed/ in front of the slug is read past (see _rippling-board.mjs).
  return ripplingBoardSlug(parsed.pathname);
}

/** Build one page's board API URL for a validated slug. */
function apiUrlForSlug(slug, page) {
  // slug is config-derived (portals.yml careers_url), already restricted to
  // the slug charset in _rippling-board.mjs — plain encodeURIComponent here is
  // defense-in-depth, not a host-controlled response field that would need a
  // surrogate-safe encoder with a drop-the-posting fallback.
  const encodedSlug = encodeURIComponent(slug);
  const apiUrl = new URL(`${API_BASE}/${encodedSlug}/jobs`);
  apiUrl.searchParams.set('page', String(page));
  apiUrl.searchParams.set('pageSize', String(PAGE_SIZE));
  return apiUrl.href;
}

/**
 * Request options for one board API call: the same headers as the detail GET
 * in workday.mjs. `referer` is the public board page, as a browser sends it.
 * There is no `origin`, because a browser omits it on a same-origin GET.
 * @param {string} slug
 */
function requestOptionsForSlug(slug) {
  return {
    redirect: 'error',
    headers: {
      accept: 'application/json',
      'user-agent': BROWSER_LIKE_USER_AGENT,
      'accept-language': 'en-US,en;q=0.9',
      referer: `https://${CAREERS_HOST}/${encodeURIComponent(slug)}/jobs`,
    },
  };
}

/** @param {string} url */
function assertRipplingApiUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`rippling: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`rippling: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== CAREERS_HOST) {
    throw new Error(`rippling: untrusted hostname "${parsed.hostname}" — must be ${CAREERS_HOST}`);
  }
  return url;
}

/**
 * The posting's ATS-native identity: the configured board slug and the
 * posting's own `id` from the payload, never parsed out of a URL. Rippling
 * ids are opaque strings (UUIDs on live boards), kept exactly as the payload
 * typed them; identity ids are never coerced (docs/listing-fingerprint.md), so
 * a non-string id gets none. Returns undefined for an empty, padded or
 * control-character slug or id, so that row falls back to URL dedup.
 * Exported for unit tests.
 *
 * @param {string | null | undefined} slug
 * @param {unknown} id
 * @returns {{ats_provider: 'rippling', board_slug: string, posting_id: string} | undefined}
 */
export function ripplingListingIdentity(slug, id) {
  const clean = (v) => typeof v === 'string' && v !== '' && v === v.trim() && !/[\u0000-\u001f\u007f]/u.test(v);
  if (!clean(slug) || !clean(id)) return undefined;
  return { ats_provider: 'rippling', board_slug: /** @type {string} */ (slug), posting_id: /** @type {string} */ (id) };
}

import { hasWholeWord as containsWholeWord } from './_country.mjs';

function formatLocation(l) {
  if (!l || typeof l !== 'object') return '';
  const name = typeof l.name === 'string' ? l.name.trim() : '';
  const country = typeof l.country === 'string' ? l.country.trim() : '';
  const assembled = [l.city, l.state, country]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean)
    .join(', ');
  const base = name
    ? (country && !containsWholeWord(name, country) ? `${name}, ${country}` : name)
    : assembled;
  const remote = typeof l.workplaceType === 'string' && l.workplaceType.trim().toUpperCase() === 'REMOTE';
  return remote && !containsWholeWord(base, 'remote') ? (base ? `${base}, Remote` : 'Remote') : base;
}

/**
 * Parse one page into `byUrl`, merging sibling rows' locations. `added`, when
 * given, receives each posting URL the first time it is inserted, so a caller
 * never rescans the whole map to find what a page added.
 */
function parseRipplingPageInto(json, companyName, slug, byUrl, added) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.items)) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
    throw new Error(`rippling: unexpected response — expected items[], got: [${got}]`);
  }
  for (const j of json.items) {
    const title = typeof j?.name === 'string' ? j.name.trim() : '';
    if (!title) continue;

    let url = '';
    const rawUrl = typeof j?.url === 'string' ? j.url.trim() : '';
    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === 'https:' && parsed.hostname === CAREERS_HOST) url = parsed.href;
      } catch {
        // malformed URL → leave url = '' → dropped below
      }
    }
    if (!url) continue;

    const locs = Array.isArray(j?.locations) ? j.locations.map(formatLocation).filter(Boolean) : [];
    const listingIdentity = ripplingListingIdentity(slug, j?.id);
    let entry = byUrl.get(url);
    if (!entry) {
      entry = {
        job: { title, url, location: '', company: companyName, ...(listingIdentity ? { listingIdentity } : {}) },
        locs: [],
        seenLocs: new Set(),
      };
      byUrl.set(url, entry);
      added?.push(url);
    } else if (!entry.job.listingIdentity && listingIdentity) {
      entry.job.listingIdentity = listingIdentity;
    }
    for (const loc of locs) {
      const key = loc.toLowerCase();
      if (!entry.seenLocs.has(key)) {
        entry.seenLocs.add(key);
        entry.locs.push(loc);
      }
    }
  }
  return json.items.length;
}

function finalizeRipplingJobs(byUrl) {
  const jobs = [];
  for (const { job, locs } of byUrl.values()) {
    job.location = locs.join(' · ');
    jobs.push(job);
  }
  return jobs;
}

/**
 * Parse one page of the Rippling v2 board API response. Exported for unit
 * tests.
 *
 * Field mapping → the normalized Job shape:
 *   - title:    `name`, trimmed (postings without one are dropped).
 *   - url:      `url` — an absolute `https:` posting URL host-locked to
 *               `ats.rippling.com` (Rippling always serves postings there, so
 *               an off-host or non-https URL is untrusted and the posting is
 *               dropped). It is the dedup key and is display-only (written to
 *               the pipeline/history, never server-fetched here).
 *   - company:  the portal entry name (the feed is per-tenant and carries no
 *               company field, same as recruitee).
 *   - location: every `locations[]` entry across sibling items sharing a
 *               posting URL, formatted with country/remote and joined with
 *               ` · `; "" when the array is empty/absent.
 *   - listingIdentity: `rippling` / `slug` / the posting's string `id`, when
 *               the caller passes the board slug (see ripplingListingIdentity).
 *
 * @param {any} json
 * @param {string} companyName
 * @param {string} [slug]  the board slug the page was fetched at
 * @returns {{jobs: Array<{title: string, url: string, company: string, location: string, listingIdentity?: {ats_provider: string, board_slug: string, posting_id: string}}>, rawCount: number}}
 */
export function parseRipplingPage(json, companyName, slug) {
  const byUrl = new Map();
  const rawCount = parseRipplingPageInto(json, companyName, slug, byUrl);
  return { jobs: finalizeRipplingJobs(byUrl), rawCount };
}

/** @type {Provider} */
export default {
  id: 'rippling',

  detect(entry) {
    const slug = resolveSlug(entry);
    return slug ? { url: apiUrlForSlug(slug, 0) } : null;
  },

  /**
   * @param {{ name?: string, careers_url?: string }} entry
   * @param {{ fetchJson: (url: string, opts?: object) => Promise<any>, sleep?: (ms: number) => Promise<void> }} ctx
   */
  async fetch(entry, ctx) {
    const slug = resolveSlug(entry);
    if (!slug) throw new Error(`rippling: cannot derive API URL for ${entry.name}`);

    // Locations of sibling rows (one row per location) merge under the
    // posting URL across pages, so byUrl is filled as pages arrive; the walk's
    // own items are the posting URLs, in first-seen order.
    const byUrl = new Map();
    /** @param {number} page */
    const fetchPage = async (page) => {
      const url = apiUrlForSlug(slug, page);
      assertRipplingApiUrl(url);
      // A first-page failure (and any failure under a health probe, which
      // reads one page) propagates unwrapped from paginate(): there is no
      // partial board to keep, and verify-portals identifies
      // ProbePageBudgetReached by instanceof.
      const json = await fetchJsonWithRetry(ctx, url, requestOptionsForSlug(slug), RETRY_POLICY);
      /** @type {string[]} */
      const urls = [];
      const rawCount = parseRipplingPageInto(json, entry.name, slug, byUrl, urls);
      // A short page (the source's own raw row count, before malformed-row
      // filtering) is the last one.
      return { items: urls, rows: /** @type {any[]} */ (json.items), next: rawCount < PAGE_SIZE ? null : page + 1 };
    };
    // Progress is read from every row the source returned (kept or not),
    // keyed by its full identity: sibling rows share a posting id but differ
    // by location, so a dropped row never reads as "no new rows" and a server
    // that ignores `page` ends the walk.
    // A row with none of these has no identity to key on: null, and the walk
    // keys it by its whole content (rowFingerprint).
    const rowId = (/** @type {any} */ j) => {
      const identity = [j?.id, j?.url, j?.locations, j?.name];
      return identity.every((v) => v === undefined || v === null || v === '') ? null : JSON.stringify(identity.map((v) => v ?? null));
    };
    const walk = await paginate(ctx, entry, { start: 0, fetchPage, idOf: (u) => u, rowId, delayMs: INTER_PAGE_DELAY_MS });
    if (walk.error) {
      const err = /** @type {any} */ (walk.error);
      console.error(`⚠️  rippling: ${entry.name} stopped at page ${walk.pages + 1} after ${err?.attempts ?? RETRY_POLICY.retries + 1} attempts (${walk.items.length} jobs): ${err?.message ?? err}`);
    }
    const keep = new Set(walk.items);
    for (const k of [...byUrl.keys()]) if (!keep.has(k)) byUrl.delete(k);
    return reportWalks(finalizeRipplingJobs(byUrl), 'rippling', entry.name, [walk.truncated]);
  },
};
