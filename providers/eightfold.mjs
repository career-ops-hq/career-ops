// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Eightfold AI provider — hits the public per-tenant Talent Acquisition JSON
// API (zero-auth GET, no token or cookie). Eightfold hosts branded career
// sites for large enterprises (Bayer, Vodafone, PepsiCo, Autodesk, Micron, …).
//
// Host pattern (per-tenant):
//   <tenant>.eightfold.ai        e.g. bayer.eightfold.ai
//
// Career page URL:
//   https://<tenant>.eightfold.ai/careers[?domain=<domain>]
// Many tenants also front the same board on a branded host of their own
// (careers.<company>.com) that serves the same
// /api/apply/v2/jobs API. Such a host is never matched by pattern. An entry
// opts one in by naming it exactly:
//   careers_url: https://careers.acme.com/careers?domain=acme.com
//   eightfold_host: careers.acme.com
// `eightfold_host` is one bare hostname: no scheme, port, path or wildcard,
// and not an IP literal. The request is still https-only and redirect:'error',
// and it still goes through ctx.fetchJson, so the shared private-address guard
// (_ip-guard.mjs) checks what the branded name resolves to.
//
// JSON API (GET, zero-auth):
//   https://<tenant>.eightfold.ai/api/apply/v2/jobs
//   ?domain=<domain>&start=<n>&num=<n>
//   `domain` is OPTIONAL — the server infers it from the tenant host and
//   echoes it back as `domain` in the response, so omitting it still returns
//   that tenant's board. It is still sent when the entry supplies one,
//   because multi-brand tenants scope their board by it.
//   Response: { positions: [...], count: <total>, domain: "<domain>" }.
//   Per position: id, name, posting_name, location, locations[], department,
//   business_unit, t_create/t_update (epoch SECONDS), canonicalPositionUrl,
//   display_job_id.
//
// PCSX (tenants migrated to Eightfold's newer career-site API):
//   https://<tenant>.eightfold.ai/api/pcsx/search?domain=<domain>&start=<n>
//   A migrated tenant answers the v2 endpoint above with
//   403 {"message": "Not authorized for PCSX"}. The provider then probes PCSX
//   once on the same host and pages there for the rest of the walk.
//   Response: { status, error, data: { count, positions: [...] } }, with
//   positions naming fields differently (postedTs, atsJobId, positionUrl);
//   normalizePcsxPage maps them onto the v2 names above.
//
// PAGE SIZE IS SERVER-CAPPED AT 10. Requesting num=25/50/100/200 all return
// exactly 10 rows (measured against a 616-posting tenant). So a large board
// costs count/10 requests; the page cap below is what keeps that bounded, and
// `max_pages` on the entry raises it for a genuinely huge tenant.
//
// KEYWORD SEARCH (opt-in, #7792). A full walk of a large tenant is long enough
// for Eightfold's edge to 429 it partway (Microsoft: 480 of 2,299 postings), and
// a partial board looks like a full one. An entry may list search terms instead:
//   eightfold:
//     queries: ["data engineer", "product designer"]  # one walk per query
//     location: "United States"                         # optional, every query
// Both APIs take them as `query=` and `location=`. Each query is its own walk
// under the same page cap (`max_pages` is per query), the results are deduped
// by posting id, and the board is reported read by keyword (queryScope,
// config 'eightfold.queries'), as google.mjs does. A failed query keeps what
// was read and marks the board partial. After a 429 the remaining queries are
// skipped: the host is throttling, and each would spend a full retry cycle on
// it. After any other failure the next query still runs, and the board throws
// only when every query failed on its first page (google.mjs's rule). With no
// queries (no block, or an empty list) the provider walks the full board
// exactly as before; `location` without `queries` is not sent, and is warned
// about. A verify-portals probe (ctx.maxPages) runs the first query only.
//
// Known limitation: several tenants front the API with a WAF that 403s
// datacenter/cloud egress IPs. When the PCSX probe is refused or absent too,
// that 403 is what the provider reports. That is an environment/IP issue, not a provider
// bug — the same request succeeds from a residential IP. A browser-like
// User-Agent is sent to reduce (not eliminate) the friction.

import { BROWSER_LIKE_USER_AGENT, abortableSleep, fetchJsonWithRetry, isCloudflareChallenge, isRetryableError, parseRetryAfterMs, providerInfo, sleep } from './_http.mjs';
import { currentAbortSignal } from './_connection-scope.mjs';
import { coerceId } from './_ids.mjs';
import { markKeywordScope, markTruncated } from '../lib/board-truncation.mjs';

const EIGHTFOLD_HOST_RE = /^[a-z0-9-]+\.eightfold\.ai$/i;
// A bare DNS name with at least two labels and an alphabetic TLD. That shape
// leaves no room for a scheme, port, path, userinfo, `*` or trailing dot, and
// the alphabetic TLD rules out an IPv4 literal (IPv6 needs brackets/colons).
const BRANDED_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// The API refuses to return more than 10 rows per request regardless of `num`.
const PAGE_SIZE = 10;
// Safety cap on pagination, applied regardless of what `count` claims, so a
// misbehaving or compromised API cannot drive an unbounded request loop.
// 200 pages = 2,000 postings; override with `max_pages` on the portal entry.
const DEFAULT_MAX_PAGES = 200;
// Hard ceiling even for an explicit override (10,000 postings).
const MAX_PAGES_CAP = 1000;
// Same-host pacing between pages inside one tenant's own pagination loop.
// Eightfold's edge rate-limits bursts, and a 616-job board is 62 requests.
const INTER_PAGE_DELAY_MS = 250;

const RETRY_POLICY = { retries: 3, baseDelayMs: 500, maxDelayMs: 8_000 };
// PCSX tenants are the large ones (Microsoft: 2,395 postings), and Microsoft's
// edge 429s a sustained walk at the v2 spacing above. Tuned against that edge:
// 400ms between pages and a 2s-to-32s backoff walk the board where 250ms with a
// 0.5s-to-8s backoff stalls partway.
const PCSX_INTER_PAGE_DELAY_MS = 400;
// Mid-walk transient patience (#6633): a 429 (or a 5xx, or a dropped
// connection) after pages have been read is a request to slow down, not a
// signal that the board ended. The walk honors Retry-After as the minimum
// wait, otherwise backs off exponentially with jitter up to this cap, halves
// its request rate for the rest of the walk, and asks for the same page
// again — giving up only when this per-board patience budget is spent
// (`eightfold.rate_limit_budget_ms` on the entry overrides it). The
// per-request retries inside fetchJsonWithRetry have their own bounded policy,
// so the budget is billed from the walk-level waits; pages already read are
// kept either way, as before.
const RATE_LIMIT_BUDGET_MS = 5 * 60 * 1000;
const TRANSIENT_BACKOFF_BASE_MS = 1000;
const TRANSIENT_BACKOFF_CAP_MS = 60 * 1000;
// The slowdown stops doubling here: 8x is 2s (v2) / 3.2s (PCSX) between pages.
const MAX_RATE_FACTOR = 8;
const PCSX_RETRY_POLICY = { retries: 5, baseDelayMs: 2_000, maxDelayMs: 32_000 };
// The keys an `eightfold:` block may carry (#7792).
const BLOCK_KEYS = ['queries', 'location', 'rate_limit_budget_ms'];
// Retry waits are announced each time they add up to this much.
const ANNOUNCE_WAIT_MS = 10 * 1000;

/**
 * The entry's opt-in branded API host (`eightfold_host`), lowercased, or null
 * when it is absent or not a bare hostname.
 *
 * @param {any} entry
 * @returns {string|null}
 */
export function brandedHost(entry) {
  const raw = entry?.eightfold_host;
  if (typeof raw !== 'string') return null;
  const host = raw.trim().toLowerCase();
  return host.length <= 253 && BRANDED_HOST_RE.test(host) ? host : null;
}

/**
 * The entry's opt-in keyword search (`eightfold.queries` / `eightfold.location`).
 * Queries are trimmed, and blank or repeated ones dropped. No block, or an
 * empty list, is the full walk. A malformed block throws (an unknown key, a
 * non-list, a list of only blanks): a typo must not fall back to a full walk
 * silently.
 *
 * @param {any} entry
 * @returns {{queries: string[], location: (string|null)}}
 */
export function resolveSearch(entry) {
  const cfg = entry?.eightfold;
  if (cfg === undefined || cfg === null) return { queries: [], location: null };
  if (typeof cfg !== 'object' || Array.isArray(cfg)) {
    throw new Error(`eightfold: the eightfold: block on ${entry?.name} must be a mapping, e.g. eightfold: { queries: ["data engineer"] }`);
  }
  const unknown = Object.keys(cfg).filter((k) => !BLOCK_KEYS.includes(k));
  if (unknown.length > 0) {
    throw new Error(`eightfold: the eightfold: block on ${entry?.name} has unknown key(s) ${unknown.join(', ')} — only eightfold.queries, eightfold.location and eightfold.rate_limit_budget_ms are read`);
  }
  // Only an omitted key takes the default: an explicit `queries: null` (a
  // YAML key left blank) would otherwise start the full walk this block is
  // there to avoid, and `location: null` would skip the string check.
  const raw = cfg.queries === undefined ? [] : cfg.queries;
  if (!Array.isArray(raw) || raw.some((q) => typeof q !== 'string')) {
    throw new Error(`eightfold: eightfold.queries on ${entry?.name} must be a list of search strings`);
  }
  // Repeats are dropped case-insensitively, keeping the first spelling: the
  // server's search is not case-sensitive, so "Data Engineer" and "data
  // engineer" would walk the same postings twice.
  /** @type {Map<string, string>} */
  const byKey = new Map();
  for (const q of raw.map((s) => s.trim()).filter(Boolean)) {
    if (!byKey.has(q.toLowerCase())) byKey.set(q.toLowerCase(), q);
  }
  const queries = [...byKey.values()];
  if (raw.length > 0 && queries.length === 0) {
    // A blank query is the whole board: say so rather than walk it unasked.
    throw new Error(`eightfold: eightfold.queries on ${entry?.name} holds only blank strings — list search terms, or remove it to walk the full board`);
  }
  const loc = cfg.location === undefined ? null : cfg.location;
  if (cfg.location !== undefined && typeof loc !== 'string') {
    throw new Error(`eightfold: eightfold.location on ${entry?.name} must be one string, e.g. "United States"`);
  }
  return { queries, location: loc && loc.trim() ? loc.trim() : null };
}

/**
 * How long one fetch of a board may spend waiting out failed requests, in total:
 * `eightfold.rate_limit_budget_ms`, or RATE_LIMIT_BUDGET_MS when it is omitted.
 * 0 waits for nothing. Anything but a whole number of milliseconds throws.
 *
 * @param {any} entry
 * @returns {number}
 */
function resolveRetryBudgetMs(entry) {
  const raw = entry?.eightfold?.rate_limit_budget_ms;
  if (raw === undefined) return RATE_LIMIT_BUDGET_MS;
  if (!Number.isInteger(raw) || raw < 0) {
    throw new Error(`eightfold: eightfold.rate_limit_budget_ms on ${entry?.name} must be a whole number of milliseconds, 0 or more`);
  }
  return raw;
}

/**
 * Add the search terms to a request's parameters. URLSearchParams encodes
 * them, so a term from portals.yml cannot add or override a parameter.
 *
 * @param {URLSearchParams} params
 * @param {{query?: (string|null), location?: (string|null)}} search
 */
function setSearch(params, search) {
  if (search.query) params.set('query', search.query);
  if (search.location) params.set('location', search.location);
}

/** Is `hostname` a tenant host, or the branded host this entry named? */
function isTrustedHost(hostname, branded) {
  return EIGHTFOLD_HOST_RE.test(hostname) || (branded !== null && hostname.toLowerCase() === branded);
}

/**
 * SSRF guard — every request URL passes through here before it is fetched.
 *
 * @param {string} url
 * @param {string|null} [branded] - the entry's `eightfold_host`, if any.
 * @returns {string} the same URL, when it is a trusted Eightfold endpoint.
 */
function assertEightfoldUrl(url, branded = null) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`eightfold: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`eightfold: URL must use HTTPS: ${url}`);
  if (!isTrustedHost(parsed.hostname, branded)) {
    throw new Error(`eightfold: untrusted hostname "${parsed.hostname}" — must match *.eightfold.ai or the entry's eightfold_host`);
  }
  return url;
}

/**
 * Eightfold reports timestamps as epoch SECONDS (`t_create`, `t_update`), not
 * the ISO strings every other provider gets. Converted here; anything
 * non-finite or non-positive is dropped rather than guessed at.
 *
 * @param {unknown} value
 * @returns {number|undefined} epoch ms, or undefined.
 */
function epochSecondsToMs(value) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.round(n * 1000);
}

/**
 * Resolve the tenant host from a portal entry. `entry.api` takes precedence
 * over `entry.careers_url` (mirrors greenhouse/ashby/oraclecloud) so a branded
 * careers page can stay as careers_url while the tenant host is pinned via
 * api:. An explicit `entry.domain` overrides any `?domain=` in the URL.
 * A host outside *.eightfold.ai is accepted only when it equals the entry's
 * `eightfold_host`.
 *
 * @param {import('./_types.js').PortalEntry & {domain?: string, eightfold_host?: string}} entry
 * @returns {{host: string, domain: (string|null)}|null}
 */
export function resolveTenant(entry) {
  const branded = brandedHost(entry);
  for (const raw of [entry?.api, entry?.careers_url]) {
    if (typeof raw !== 'string' || !raw) continue;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:') continue;
    if (!isTrustedHost(parsed.hostname, branded)) continue;

    const override = typeof entry.domain === 'string' && entry.domain.trim()
      ? entry.domain.trim()
      : null;
    const fromUrl = parsed.searchParams.get('domain');
    const domain = override || (fromUrl && fromUrl.trim() ? fromUrl.trim() : null);

    return { host: parsed.hostname.toLowerCase(), domain };
  }
  return null;
}

/**
 * Build the jobs API URL for one page.
 *
 * @param {{host: string, domain?: (string|null)}} tenant
 * @param {number} [start] - Row offset (0-based).
 * @param {number} [num]   - Requested page size; the server caps it at 10.
 * @param {{query?: (string|null), location?: (string|null)}} [search] - #7792.
 * @returns {string}
 */
export function buildApiUrl(tenant, start = 0, num = PAGE_SIZE, search = {}) {
  const params = new URLSearchParams();
  if (tenant.domain) params.set('domain', tenant.domain);
  setSearch(params, search);
  params.set('start', String(start));
  params.set('num', String(num));
  return `https://${tenant.host}/api/apply/v2/jobs?${params.toString()}`;
}

/**
 * Build the PCSX jobs URL for one page, on the SAME pinned tenant host.
 *
 * Eightfold is migrating tenants from `/api/apply/v2/jobs` to `/api/pcsx/search`.
 * A tenant serves exactly one of the two and says so in a 403 body:
 *   v2 on a migrated tenant   -> {"message": "Not authorized for PCSX"}
 *   pcsx on a classic tenant  -> {"message": "PCSX is not enabled for this user."}
 * Both paths are explicitly allowed by `*.eightfold.ai` tenant robots.txt
 * (`Allow: /api/apply`, `Allow: /api/pcsx`), and both live on the same host
 * this module already pins (the tenant host or the entry's eightfold_host), so
 * no new trust surface is introduced. A branded host's own robots.txt is the
 * employer's, and was not surveyed.
 *
 * @param {{host: string, domain?: (string|null)}} tenant
 * @param {number} [start] - Row offset (0-based).
 * @param {{query?: (string|null), location?: (string|null)}} [search] - #7792.
 * @returns {string}
 */
export function buildPcsxUrl(tenant, start = 0, search = {}) {
  const params = new URLSearchParams();
  if (tenant.domain) params.set('domain', tenant.domain);
  setSearch(params, search);
  params.set('start', String(start));
  return `https://${tenant.host}/api/pcsx/search?${params.toString()}`;
}

/**
 * Normalize one `/api/pcsx/search` page into the same envelope the v2 parser
 * consumes: PCSX nests the payload one level deeper under `data`.
 *
 * Shape detection, NOT message matching. Eightfold returns only a free-text
 * `message` on its 403s, and text like that is not a contract: the day they
 * reword it, a string match silently stops working. A well-formed
 * `data.positions` array is the capability check that cannot drift
 * (the reason Google's own API guidance, AIP-193, tells clients to key on a
 * machine-readable reason rather than on `message`).
 *
 * @param {any} json
 * @returns {{positions: any[], count: (number|undefined)} | null} null when the
 *   body is not a recognizable PCSX page.
 */
export function normalizePcsxPage(json) {
  const data = json && typeof json === 'object' ? /** @type {any} */ (json).data : null;
  if (!data || typeof data !== 'object' || !Array.isArray(data.positions)) return null;
  // PCSX also renames fields the v2 parser reads: postedTs (epoch seconds) for
  // t_create and atsJobId for ats_job_id (live /api/pcsx/search, 2026-10-07).
  // Unmapped, every PCSX posting lost its date. positionUrl is left alone: the
  // ?pid= fallback URL keeps postings seen before a migration on the same key.
  const positions = data.positions.map((/** @type {any} */ p) => (p && typeof p === 'object'
    ? { ...p, t_create: p.t_create ?? p.postedTs ?? p.creationTs, ats_job_id: p.ats_job_id ?? p.atsJobId ?? p.displayJobId }
    : p));
  return { positions, count: typeof data.count === 'number' ? data.count : undefined };
}

/**
 * Fallback posting URL for a position with no `canonicalPositionUrl`.
 *
 * @param {{host: string, domain?: (string|null)}} tenant
 * @param {string} pid
 * @returns {string}
 */
export function buildJobUrl(tenant, pid) {
  const params = new URLSearchParams();
  params.set('pid', pid);
  if (tenant.domain) params.set('domain', tenant.domain);
  return `https://${tenant.host}/careers?${params.toString()}`;
}

/**
 * Assemble a location string. Prefers the flat `location` field, else joins
 * the `locations[]` array. Deduped, joined with " · " like ashby's
 * secondaryLocations handling so scan.mjs's location_filter sees every city
 * a multi-site role is open to.
 *
 * @param {any} p
 * @returns {string}
 */
function assembleLocation(p) {
  const parts = [];
  if (typeof p.location === 'string' && p.location.trim()) parts.push(p.location.trim());
  if (Array.isArray(p.locations)) {
    for (const loc of p.locations) {
      if (typeof loc === 'string' && loc.trim()) parts.push(loc.trim());
    }
  }
  return [...new Set(parts)].join(' · ');
}

/**
 * Pure normalizer for one `/api/apply/v2/jobs` response, or a PCSX page after
 * normalizePcsxPage has mapped it onto the same shape. Exported for unit
 * tests. Returns [] for null / {} / non-array / {positions: null}.
 *
 * Drop rules (a dropped row is silently omitted, never emitted half-formed):
 *   - no title (`name`, falling back to `posting_name`)
 *   - no usable https URL — `canonicalPositionUrl` must parse as https:, and
 *     when it is absent/unusable there must be an `id` to build the tenant
 *     fallback URL from. The URL is the dedup key downstream.
 *
 * `canonicalPositionUrl` frequently points at a branded host
 * (talent.bayer.com), not eightfold.ai. That is accepted: these URLs are
 * display-only — written to pipeline/history, never fetched by the scanner —
 * exactly as jobvite.mjs treats its applyURLs. Host-pinning applies to
 * endpoints WE request, not to links we merely record.
 *
 * @param {unknown} json
 * @param {{host: string, domain?: (string|null)}} tenant
 * @param {string} companyName
 * @returns {Array<{title: string, url: string, company: string, location: string, postedAt?: number, externalId?: string, requisitionId?: string}>}
 */
export function parseEightfoldResponse(json, tenant, companyName) {
  if (!json || typeof json !== 'object') return [];
  const positions = /** @type {any} */ (json).positions;
  if (!Array.isArray(positions)) return [];

  const out = [];
  for (const p of positions) {
    if (!p || typeof p !== 'object') continue;

    const title = (typeof p.name === 'string' && p.name.trim())
      ? p.name.trim()
      : (typeof p.posting_name === 'string' ? p.posting_name.trim() : '');
    if (!title) continue;

    let url = '';
    const canonical = typeof p.canonicalPositionUrl === 'string' ? p.canonicalPositionUrl.trim() : '';
    if (canonical) {
      try {
        const parsed = new URL(canonical);
        if (parsed.protocol === 'https:') url = parsed.href;
      } catch {
        // malformed — fall through to the tenant fallback
      }
    }
    if (!url) {
      // Same coercion and fallback as externalId below: a template literal
      // turned an object id into "pid=[object Object]", one URL shared by every
      // such posting, which URL dedup then collapsed into a single row.
      const pid = coerceId(p.id) ?? coerceId(p.position_id);
      if (pid) url = buildJobUrl(tenant, pid);
    }
    if (!url) continue;

    /** @type {{title: string, url: string, company: string, location: string, postedAt?: number, externalId?: string, requisitionId?: string}} */
    const job = {
      title,
      url,
      company: companyName,
      location: assembleLocation(p),
    };
    const postedAt = epochSecondsToMs(p.t_create) ?? epochSecondsToMs(p.t_update);
    if (postedAt !== undefined) job.postedAt = postedAt;

    // ATS-native identifier capture. Eightfold's own position id, plus
    // the customer's upstream-ATS id when the tenant exposes one. Type-guarded
    // like every other provider here — an unguarded String() coerced a tenant
    // returning an object into the literal "[object Object]" and emitted that
    // as though it were an id.
    // ats_job_id is deliberately NOT in this chain. It is the customer's upstream
    // REQ id, which is many-to-one with postings (see requisitionId in _types.js),
    // so falling back to it would hand a consumer asking for per-posting identity a
    // key that two sibling postings share. No posting id is better than a wrong one.
    // Coerce each candidate on its own: `p.id ?? p.position_id` hands coerceId a
    // present-but-unusable `id` (an object, an empty string) and never reaches the
    // valid sibling, so the posting loses an id it had (CodeRabbit, #4076).
    const ext = coerceId(p.id) ?? coerceId(p.position_id);
    if (ext) job.externalId = ext;
    const req = coerceId(p.ats_job_id);
    if (req) job.requisitionId = req;

    out.push(job);
  }
  return out;
}

/**
 * Resolve the page cap: a positive integer `max_pages` on the entry, capped
 * at MAX_PAGES_CAP; then narrowed further by ctx.maxPages when the caller is
 * only probing (verify-portals.mjs's health check passes 1).
 *
 * @param {any} entry
 * @param {any} ctx
 * @returns {number}
 */
function resolveMaxPages(entry, ctx) {
  const v = entry?.max_pages;
  const fromEntry = Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
  const hint = Number(ctx?.maxPages);
  return Number.isFinite(hint) && hint > 0 ? Math.min(fromEntry, Math.floor(hint)) : fromEntry;
}

/** @type {Provider} */
export default {
  id: 'eightfold',
  // Tenant subdomains and branded hosts share a vendor rate limit.
  fetchConcurrencyGroup: { limit: 1 },

  detect(entry) {
    try {
      const tenant = resolveTenant(entry);
      return tenant ? { url: buildApiUrl(tenant, 0, PAGE_SIZE) } : null;
    } catch {
      return null;
    }
  },

  async fetch(entry, ctx) {
    const tenant = resolveTenant(entry);
    if (!tenant) {
      // Say which half is wrong: a malformed eightfold_host is silently
      // ignored by resolveTenant, which would otherwise read as a URL problem.
      let hint = '';
      if (entry?.eightfold_host !== undefined) {
        hint = brandedHost(entry) === null
          ? ` (eightfold_host ${JSON.stringify(entry.eightfold_host)} must be one bare hostname, e.g. careers.example.com)`
          : ` (eightfold_host is ${brandedHost(entry)}, so careers_url or api must be an https:// URL on that host)`;
      }
      throw new Error(`eightfold: cannot derive API URL for ${entry.name}${hint}`);
    }
    const branded = brandedHost(entry);

    const maxPages = resolveMaxPages(entry, ctx);
    // A probe (ctx.maxPages set) never reports a max_pages cut, whichever cap
    // ended its walk: neither warned about nor tagged. Comparing the caps cannot
    // tell them apart: with max_pages: 1 on the entry, the probe's one page is
    // also the entry's last (#7180).
    const probing = Number(ctx?.maxPages) > 0;

    // Keyword search (#7792): one walk per query, or one full walk (`null`)
    // when the entry lists none. A probe runs the first query only.
    const { queries, location } = resolveSearch(entry);
    if (queries.length === 0 && location) {
      console.error(`⚠️  eightfold: ${entry.name} sets eightfold.location without eightfold.queries — location applies to query walks only, so the full board is read`);
    }
    /** @type {Array<string|null>} */
    const walks = queries.length > 0 ? (probing ? queries.slice(0, 1) : queries) : [null];

    // Every posting read. A query run keys it by posting id (or URL when it
    // has none), so a posting two queries both return is kept once; the full
    // walk keeps every row it reads, as it always has.
    /** @type {any[]} */
    const all = [];
    /** @type {Set<string>} */
    const seen = new Set();
    // Which API this tenant serves, decided once per fetch and reused for every
    // page of every query: 'v2' unless the FIRST page answers 403, then 'pcsx'
    // if the PCSX endpoint answers with a well-formed page. A 403 after v2 has
    // served pages is not a migration signal, and switching mid-walk would
    // splice two endpoints' orderings together (duplicated or skipped postings).
    let api = 'v2';
    // List requests started, and pages read, across every walk. Pacing waits
    // before every list request but the first, including the first page of a
    // query that follows one whose retries ran out before it read anything.
    // Pages read decide whether a 429 still leaves a partial board to return.
    let requestsMade = 0;
    let pagesReadTotal = 0;
    // Why the board is partial, for markTruncated: a rate limit (retry later),
    // a failed request, or the page cap (raise max_pages). The most actionable
    // reason wins when a query run hits more than one.
    /** @type {Set<'rate-limited'|'fetch-error'|'page-cap'>} */
    const partialReasons = new Set();
    // Mid-walk transient patience (#6633): 1 until a 429/5xx/network failure
    // doubles it, slowing every later page wait on this board.
    let rateFactor = 1;
    const slowDown = () => { rateFactor = Math.min(MAX_RATE_FACTOR, rateFactor * 2); };
    // One budget for the whole board: the walk-level waits below and the
    // Retry-After / backoff waits inside fetchJsonWithRetry are both billed to it.
    const retryBudget = { spentMs: 0, maxMs: resolveRetryBudgetMs(entry) };
    // Say that a wait has started: boards run one at a time, so a silent wait
    // reads as a hung scan (#10305). Short waits add up until they are worth a
    // line. Called once the wait is on the budget.
    let silentMs = 0;
    const announceWait = (/** @type {any} */ err, /** @type {number} */ waitMs) => {
      silentMs += waitMs;
      if (silentMs < ANNOUNCE_WAIT_MS) return;
      silentMs = 0;
      const why = err?.status ? `HTTP ${err.status}` : `a network error (${err?.cause?.code ?? err?.code ?? err?.message})`;
      const usedMs = retryBudget.spentMs;
      providerInfo(ctx, `ℹ️  eightfold: ${entry.name} waiting ${Math.ceil(waitMs / 1000)}s to retry after ${why} (retry budget: ${Math.round(usedMs / 1000)}s used, ${Math.round((retryBudget.maxMs - usedMs) / 1000)}s left)`);
    };
    let transientAttempt = 0;
    // Errors thrown by an HTTP request (not by body validation): only these
    // are worth waiting out and asking again.
    const requestErrors = new WeakSet();
    // A body that is not JSON is a verdict about the response, not a transient
    // failure: it must not spend the board's retry budget.
    const isTransientError = (/** @type {any} */ e) => !(e instanceof SyntaxError) && isRetryableError(e);
    // A Cloudflare challenge (cf-mitigated: challenge, even when served as a
    // 429) is not throttling: waiting never clears it, so the walk stops.
    const isWaitable = (/** @type {any} */ e) => !isCloudflareChallenge(e) && (e?.status === 429 || isTransientError(e));
    // The page delay the walk is currently running at.
    const pacingMs = () => (api === 'pcsx' ? PCSX_INTER_PAGE_DELAY_MS : INTER_PAGE_DELAY_MS) * rateFactor;
    // The status that ended a walk with pages already read (kept as partial).
    /** @type {number | string} */
    let stoppedOn = 429;
    /** @type {number|null} */
    let fullWalkTotal = null;
    // Query runs only: the queries started (the board's queryScope), and
    // google.mjs's outage rule, under which the board throws only when every
    // query it started failed on its first page.
    /** @type {string[]} */
    const attempted = [];
    let firstPageFailures = 0;
    /** @type {unknown} */
    let firstPageError = null;

    for (const query of walks) {
      if (query !== null) attempted.push(query);
      const search = { query, location: query === null ? null : location };
      const label = query === null ? entry.name : `${entry.name} ${JSON.stringify(query)}`;
      /** @type {number|null} */
      let total = null;
      let rateLimited = false;
      /** @type {unknown} */
      let failed = null;
      // Rows this walk read (before cross-query dedupe), pages read, and whether
      // the last one was full by the source's own row count: with no `count` in
      // the responses, a walk that read every page max_pages allows and ended
      // on a full one may have left postings unread.
      let read = 0;
      let pagesRead = 0;
      let lastPageFull = false;

      let replaying = false;
      for (let page = 0; page < maxPages; page++) {
        const start = page * PAGE_SIZE;
        // A replay of this page already waited, and was billed for, at least the
        // page delay in the catch below: do not sleep it a second time.
        if (requestsMade > 0 && !replaying) await abortableSleep(pacingMs(), ctx, currentAbortSignal());
        replaying = false;
        requestsMade += 1;

        /** One request on whichever API this tenant is on. */
        const request = async (/** @type {string} */ which) => {
          const url = which === 'pcsx' ? buildPcsxUrl(tenant, start, search) : buildApiUrl(tenant, start, PAGE_SIZE, search);
          assertEightfoldUrl(url, branded); // SSRF guard before every fetch
          const policy = which === 'pcsx' ? PCSX_RETRY_POLICY : RETRY_POLICY;
          try {
            return /** @type {any} */ (await fetchJsonWithRetry(
              /** @type {any} */ (ctx),
              url,
              {
                // redirect:'error' prevents SSRF via a server-side redirect; with
                // assertEightfoldUrl above it guarantees the final hostname stays
                // inside *.eightfold.ai or the entry's own eightfold_host.
                redirect: 'error',
                headers: { 'User-Agent': BROWSER_LIKE_USER_AGENT, Accept: 'application/json' },
              },
              {
                ...policy,
                retryBudget,
                onRetry: ({ err, delayMs }) => announceWait(err, delayMs),
                isRetryable: (/** @type {any} */ e) => {
                  // A 429 that fetchJsonWithRetry recovers from never reaches the
                  // walk's catch, so every one is counted here: each still means
                  // "slow down".
                  if (e?.status === 429 && !isCloudflareChallenge(e)) slowDown();
                  if (!isTransientError(e)) return false;
                  // fetchJsonWithRetry clamps Retry-After to maxDelayMs * 4 and would
                  // retry earlier than the host asked, on any status that sends one
                  // (a 503 too). Hand a longer one to the walk, which honors it as
                  // the minimum wait and bills it to the budget. A Retry-After
                  // shorter than the slowed page delay (0 included), or missing on a
                  // 429, goes the same way, so a retry is never sooner than the pace
                  // the walk is now running at.
                  const retryAfterMs = parseRetryAfterMs(e?.retryAfter);
                  if (e?.status === 429) return retryAfterMs !== null && retryAfterMs >= pacingMs() && retryAfterMs <= policy.maxDelayMs * 4;
                  return retryAfterMs === null || retryAfterMs <= policy.maxDelayMs * 4;
                },
              },
            ));
          } catch (err) {
            if (err !== null && typeof err === 'object') requestErrors.add(err);
            throw err;
          }
        };

        /**
         * Read this page as `{ positions, count? }`, switching to PCSX on the
         * first request's 403. Every way the page can fail throws from here, so
         * the handler below sees all of them: in a query run, one query's
         * failure (a failed PCSX fallback or a malformed PCSX page included)
         * must not cost the other queries' postings.
         */
        const readPage = async () => {
          let json;
          try {
            json = await request(api);
          } catch (err) {
            // A 403 on the classic endpoint is how a migrated tenant announces
            // itself. It is deterministic, never retried (RFC 9110 §15.5.4, and
            // _http.mjs's isRetryableError agrees), so it is a safe point to switch
            // APIS ONCE rather than to give up: before this, every PCSX tenant read
            // as the WAF case (module header) and the board silently returned zero postings.
            if (!(api === 'v2' && pagesReadTotal === 0 && /** @type {any} */ (err)?.status === 403)) throw err;
            let pcsxJson = null;
            try {
              pcsxJson = await request('pcsx');
            } catch (probeErr) {
              // PCSX refusing too (403), or simply not existing on this host
              // (404/410), makes the original 403 the real story: a WAF or
              // datacenter-IP block. Surfacing the probe's 404 instead read as
              // "board gone" to dead-boards.mjs, which skips a board after three
              // misses. Any other probe failure (a 429, a 5xx, a network error) is
              // its own problem, and reporting the v2 403 in its place would read
              // as a deterministic block when the tenant is only busy or down.
              if ([403, 404, 410].includes(/** @type {any} */ (probeErr)?.status)) throw err;
              throw probeErr;
            }
            const page0 = normalizePcsxPage(pcsxJson);
            if (!page0) {
              // A 200 that is not a PCSX page means the endpoint moved again.
              // Fail loudly with the 403 attached rather than returning nothing.
              throw new Error(
                `eightfold: ${entry.name} answered 403 on /api/apply/v2/jobs and an unrecognized body on /api/pcsx/search — neither API is readable`,
                { cause: err },
              );
            }
            api = 'pcsx';
            return { positions: page0.positions, ...(page0.count === undefined ? {} : { count: page0.count }) };
          }
          // `in` throws on null or a primitive, so shape-check first: a PCSX page
          // that decodes to `null` must reach the descriptive error below.
          if (api === 'pcsx' && !(json && typeof json === 'object' && 'positions' in json)) {
            const normalized = normalizePcsxPage(json);
            if (!normalized) {
              throw new Error(`eightfold: ${entry.name} returned an unrecognized /api/pcsx/search body at start=${start}`);
            }
            return { positions: normalized.positions, ...(normalized.count === undefined ? {} : { count: normalized.count }) };
          }
          // In a query walk, a 2xx body with no `positions` list (an error
          // object, `positions: null`) is a failed page, not an empty one:
          // read as empty, it would end the query as complete and leave the
          // board unmarked. An empty list stays a real end of results. The
          // full walk keeps its existing reading.
          if (query !== null && !Array.isArray(json?.positions)) {
            throw new Error(`eightfold: ${entry.name} returned a ${api === 'pcsx' ? '/api/pcsx/search' : '/api/apply/v2/jobs'} body with no positions list at start=${start}`);
          }
          return json;
        };

        let json;
        try {
          json = await readPage();
        } catch (err) {
          const status = /** @type {any} */ (err)?.status;
          // A rate limit is a request to slow down, not a signal that the
          // board ended (#6633): wait (Retry-After as the minimum, otherwise
          // exponential backoff with jitter, capped), halve the request rate
          // for the rest of the walk, and ask for the SAME page again — until
          // the per-board patience budget is spent. Probes still fail fast
          // (verify-portals needs the error), and an aborted board stops
          // waiting at once (abortableSleep).
          if (!probing && !currentAbortSignal()?.aborted && requestErrors.has(err) && isWaitable(err)) {
            // A 429 already slowed the walk inside request(); anything else
            // slows it now, before the wait is sized against the page delay.
            if (status !== 429) slowDown();
            const retryAfterMs = parseRetryAfterMs(/** @type {any} */ (err)?.retryAfter);
            const backoffMs = Math.floor(Math.min(TRANSIENT_BACKOFF_CAP_MS, TRANSIENT_BACKOFF_BASE_MS * 2 ** transientAttempt) * Math.random());
            const waitMs = Math.max(retryAfterMs ?? 0, backoffMs, pacingMs());
            if (retryBudget.spentMs + waitMs <= retryBudget.maxMs) {
              retryBudget.spentMs += waitMs;
              transientAttempt += 1;
              announceWait(err, waitMs);
              await abortableSleep(waitMs, ctx, currentAbortSignal());
              if (currentAbortSignal()?.aborted) throw err;
              page -= 1; // retry the same page
              replaying = true;
              continue;
            }
          }
          // A probe of a query walk rethrows even after a page, unwrapped, as
          // ADDING_A_PROVIDER.md requires; the full walk keeps its existing rule.
          // A transient failure that outlasted the patience budget ends a full
          // walk the way a 429 does: keep the pages read and say the board is
          // partial. (A query walk already keeps a failed query's pages and
          // moves on through the fetch-error path below.)
          const transientExhausted = query === null && !probing && !currentAbortSignal()?.aborted && requestErrors.has(err) && isTransientError(err);
          if ((status === 429 || transientExhausted) && (query === null ? all.length > 0 : pagesReadTotal > 0 && !probing)) {
            // Large PCSX tenants rate-limit a sustained walk (measured: Microsoft
            // 429s after ~20 pages at 1 req/s even with backoff). Keep the pages
            // already collected and say the board is partial — never silently.
            // A query run counts pages, not postings: a query that matched
            // nothing still read a page. Its remaining queries are skipped below.
            rateLimited = true;
            stoppedOn = status ?? 'error';
            break;
          } else if (query !== null && !probing && status !== 429) {
            // One query failing (a 5xx or network error after retries, a 403 on
            // a later query, a failed PCSX fallback, a malformed PCSX page)
            // keeps what the other queries read, as google.mjs does. A probe
            // still rethrows unwrapped (verify-portals needs it).
            failed = err;
            if (pagesRead === 0) {
              if (firstPageFailures === 0) firstPageError = err;
              firstPageFailures += 1;
            }
            break;
          } else {
            throw err;
          }
        }

        const jobs = parseEightfoldResponse(json, tenant, entry.name);
        read += jobs.length;
        for (const job of jobs) {
          if (query !== null) {
            const key = job.externalId ? `id:${job.externalId}` : `url:${job.url}`;
            if (seen.has(key)) continue;
            seen.add(key);
          }
          all.push(job);
        }

        const positions = Array.isArray(json?.positions) ? json.positions : [];
        if (total === null && typeof json?.count === 'number' && Number.isFinite(json.count)) {
          total = json.count;
        }
        pagesRead += 1;
        pagesReadTotal += 1;
        lastPageFull = positions.length >= PAGE_SIZE;

        // Stop conditions, in the order they can be trusted:
        //   - an empty or short page is the end of the board (or of this query);
        //   - once we have paged past `count` there is nothing left to ask for.
        // `count` alone is not enough: it is the pre-filter total on some
        // tenants, so a short page has to win. Both read the source's own page,
        // never the rows left after dedupe: a query whose first page an earlier
        // query already returned can still hold new postings deeper down.
        if (positions.length === 0 || positions.length < PAGE_SIZE) break;
        if (total !== null && start + PAGE_SIZE >= total) break;
      }

      if (query === null) fullWalkTotal = total;
      if (rateLimited) {
        console.error(`⚠️  eightfold: ${label} stopped early on ${typeof stoppedOn === 'number' ? `HTTP ${stoppedOn}` : 'a transient error'} (${read}${total === null ? '' : ` of ${total}`} jobs) — the board is partial, not empty`);
        partialReasons.add('rate-limited');
      } else if (failed) {
        const cause = failed instanceof Error ? failed.message : String(failed);
        console.error(`⚠️  eightfold: ${label} failed after ${read} jobs (${cause}) — the board is partial`);
        partialReasons.add('fetch-error');
      } else if (!probing && total !== null && read < total && maxPages * PAGE_SIZE < total
        && pagesRead === maxPages && lastPageFull) {
        // The walk has to have stopped at max_pages on a full page, as below:
        // `count` is the pre-filter total on some tenants, so a board that ends
        // on a short page under it is complete, not cut.
        console.error(`⚠️  eightfold: ${label} truncated at max_pages=${maxPages} (${read} of ${total} jobs) — raise max_pages on this entry for more`);
        partialReasons.add('page-cap');
      } else if (!probing && total === null && pagesRead === maxPages && lastPageFull) {
        // No `count` to compare with, but the walk read every page max_pages
        // allows and the last one was full: the board may go on, so this is
        // the same cut, warned about and tagged the same way.
        console.error(`⚠️  eightfold: ${label} truncated at max_pages=${maxPages} (${read} jobs; the response gave no count) — raise max_pages on this entry for more`);
        partialReasons.add('page-cap');
      }

      if (rateLimited && query !== null) {
        // The host is throttling: every remaining query would spend a full
        // retry cycle on it (PCSX: minutes), and this provider's concurrency
        // group holds every other Eightfold entry behind it meanwhile.
        const skipped = walks.slice(attempted.length);
        if (skipped.length > 0) {
          console.error(`⚠️  eightfold: ${entry.name} skipped ${skipped.length} remaining quer${skipped.length === 1 ? 'y' : 'ies'} after ${typeof stoppedOn === 'number' ? `HTTP ${stoppedOn}` : 'a transient error'} (${skipped.map((q) => JSON.stringify(q)).join(', ')}) — scan again later for them`);
        }
        break;
      }
    }

    if (attempted.length > 0 && firstPageFailures === attempted.length) {
      // Every query failed before reading a page: an outage, not a partial
      // board, so it fails the way a full walk's first page would.
      throw firstPageError;
    }

    if (partialReasons.size > 0) {
      // Marked on the array so a caller can tell this board from a complete
      // one without reading stderr. A page cap cuts a board short just as a
      // rate limit does (2,000 of 2,083 on a real tenant), and so does either
      // one inside any single query. The canonical `truncated` says which, so
      // a caller can tell "raise max_pages" from "scan again later"; the
      // legacy `eightfoldTruncated` tag stays for callers that read it.
      const reason = ['rate-limited', 'fetch-error', 'page-cap'].find((r) => partialReasons.has(/** @type {any} */ (r)));
      markTruncated(all, /** @type {string} */ (reason), {
        fetched: all.length,
        ...(fullWalkTotal === null ? {} : { total: fullWalkTotal }),
      });
      /** @type {any} */ (all).eightfoldTruncated = true;
    }

    // A query run covers only what its queries match, even when every query
    // was read to the end: scan.mjs lists it as read by keyword (#7315). The
    // scope names the queries started, not ones skipped after a 429.
    return queries.length > 0 ? markKeywordScope(all, 'eightfold.queries', attempted) : all;
  },
};
