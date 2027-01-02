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
// one page under that cap. Still paginated below with its own page-count
// ceiling — never trusting the source's own `totalPages` alone — for the
// rare tenant whose board exceeds one page.
//
// Cloudflare in front of ats.rippling.com challenges Node's default TLS
// ClientHello, so _tls-connect.mjs gives this host a browser-like one, and
// requestOptionsForSlug() sends the browser-like headers that go with it.

import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry, sleep } from './_http.mjs';
import { ripplingBoardSlug } from './_rippling-board.mjs';
import { workplaceField } from './_workplace-type.mjs';

const CAREERS_HOST = 'ats.rippling.com';
const API_BASE = `https://${CAREERS_HOST}/api/v2/board`;

// Largest pageSize the client itself ever requests (see header comment).
const PAGE_SIZE = 1000;

// Page count ceiling, independent of what `totalPages` reports — a growing
// or tampered response must not turn one portals.yml line into an unbounded
// request loop. DEFAULT_MAX_PAGES * PAGE_SIZE = 10,000 postings is already
// implausible for one company; MAX_PAGES_CAP leaves headroom for an explicit
// override without going unbounded.
const DEFAULT_MAX_PAGES = 10;
const MAX_PAGES_CAP = 50;

// Delay between successive pages of one tenant's own pagination loop — the
// common single-page board never pays it.
const INTER_PAGE_DELAY_MS = 200;

const RETRY_POLICY = { retries: 2 };

// Why the walk over one tenant's pages stopped.
const STOP_REASON = {
  COMPLETE: 'complete',
  CAP: 'cap',
  FETCH_ERROR: 'fetch-error',
};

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

/** Resolve the page cap: a positive integer `max_pages` on the entry, capped. */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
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

// Each location carries its own work model as ON_SITE, REMOTE or HYBRID.
// A posting that lists places with different models (or none) has no single
// workplaceType, the same rule Recruitee's mixed flags follow (#10695).
const WORKPLACE_TYPES = new Map([
  ['ON_SITE', 'onsite'],
  ['REMOTE', 'remote'],
  ['HYBRID', 'hybrid'],
]);

/**
 * Map a location's workplaceType code to 'remote' | 'hybrid' | 'onsite'.
 * @param {unknown} raw
 * @returns {'remote' | 'hybrid' | 'onsite' | undefined}
 */
function ripplingWorkplaceType(raw) {
  return typeof raw === 'string' ? WORKPLACE_TYPES.get(raw.trim().toUpperCase()) : undefined;
}

function parseRipplingPageInto(json, companyName, slug, byUrl) {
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

    const rawLocs = Array.isArray(j?.locations) ? j.locations : [];
    const locs = rawLocs.map(formatLocation).filter(Boolean);
    const listingIdentity = ripplingListingIdentity(slug, j?.id);
    let entry = byUrl.get(url);
    if (!entry) {
      entry = {
        job: { title, url, location: '', company: companyName, ...(listingIdentity ? { listingIdentity } : {}) },
        locs: [],
        seenLocs: new Set(),
        workplaces: new Set(),
      };
      byUrl.set(url, entry);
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
    for (const raw of rawLocs) {
      const wt = ripplingWorkplaceType(raw?.workplaceType);
      if (wt) entry.workplaces.add(wt);
    }
  }
  return json.items.length;
}

function finalizeRipplingJobs(byUrl) {
  const jobs = [];
  for (const { job, locs, workplaces } of byUrl.values()) {
    job.location = locs.join(' · ');
    if (workplaces.size === 1) Object.assign(job, workplaceField([...workplaces][0]));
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
 * @returns {{jobs: Array<{title: string, url: string, company: string, location: string, workplaceType?: ('remote'|'hybrid'|'onsite'), listingIdentity?: {ats_provider: string, board_slug: string, posting_id: string}}>, rawCount: number}}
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
   * @param {{ name?: string, careers_url?: string, max_pages?: number }} entry
   * @param {{ fetchJson: (url: string, opts?: object) => Promise<any>, maxPages?: number, sleep?: (ms: number) => Promise<void> }} ctx
   */
  async fetch(entry, ctx) {
    const slug = resolveSlug(entry);
    if (!slug) throw new Error(`rippling: cannot derive API URL for ${entry.name}`);

    const maxPages = resolveMaxPages(entry);
    const ctxMaxPages = Number(ctx?.maxPages);
    const ctxCap = ctxMaxPages > 0 ? ctxMaxPages : Infinity;
    const pagesToFetch = Math.min(maxPages, ctxCap);
    // Health probe (verify-portals) sets ctx.maxPages: 1 — don't wrap or
    // swallow its ProbePageBudgetReached rejection, propagate it unwrapped.
    const probing = ctxCap !== Infinity;

    const byUrl = new Map();
    let stopReason = STOP_REASON.COMPLETE;
    let page = 0;
    for (; page < pagesToFetch; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const url = apiUrlForSlug(slug, page);
      assertRipplingApiUrl(url);

      let json;
      try {
        json = await fetchJsonWithRetry(ctx, url, requestOptionsForSlug(slug), RETRY_POLICY);
      } catch (err) {
        // Without a successful first page there is no partial board to keep;
        // surface the failure so scan/portal-health do not record an empty board.
        if (probing || page === 0) throw err;
        const attempts = err?.attempts ?? RETRY_POLICY.retries + 1;
        console.error(`⚠️  rippling: ${entry.name} truncated at page ${page + 1} of ${pagesToFetch} after ${attempts} attempts (${byUrl.size} jobs): ${err.message}`);
        stopReason = STOP_REASON.FETCH_ERROR;
        break;
      }

      const rawCount = parseRipplingPageInto(json, entry.name, slug, byUrl);

      // Natural end: the source's own raw row count for this page (before
      // malformed-row filtering) is short of PAGE_SIZE. Break WITHOUT
      // incrementing page — a short page that happens to land on the last
      // allowed page must still read as a natural end below, not as the
      // ceiling having truncated a healthy board.
      if (rawCount < PAGE_SIZE) break;
    }

    const jobs = finalizeRipplingJobs(byUrl);

    // Only a healthy walk that ran out of its OWN entry.max_pages /
    // DEFAULT_MAX_PAGES budget counts as capped — never a probe's ctx.maxPages
    // cap and never a fetch-error stop: this warning means the ceiling
    // truncated a healthy board, not that the board broke.
    // Never during a probe: on a max_pages: 1 entry the probe's one page is also
    // the entry's last, so pagesToFetch === maxPages alone cannot tell them
    // apart (#7180).
    if (stopReason === STOP_REASON.COMPLETE && page === pagesToFetch && pagesToFetch === maxPages && !probing) {
      stopReason = STOP_REASON.CAP;
      console.error(`⚠️  rippling: ${entry.name} truncated at max_pages=${maxPages} (${jobs.length} jobs) — raise max_pages on this entry for more`);
    }

    // Cap and fetch-error stops both leave the board partial; tag it (the workdayTruncated convention).
    if (stopReason === STOP_REASON.CAP || stopReason === STOP_REASON.FETCH_ERROR) /** @type {any} */ (jobs).ripplingTruncated = true;

    return jobs;
  },
};
