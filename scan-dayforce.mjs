#!/usr/bin/env node
// @ts-check
/**
 * scan-dayforce.mjs — Dayforce (Ceridian) Recruiting scanner via Playwright
 *
 * Dayforce's job-search API sits behind Cloudflare (`cf_clearance`/`__cf_bm`
 * cookies) plus a NextAuth CSRF token. A bare Node `fetch()` — even with a
 * spoofed browser User-Agent/Origin/Referer — gets a hard 403; a real
 * Chromium session against the same endpoint gets 200 every time (confirmed
 * live, 2026-09-02). So this does NOT fit scan.mjs's HTTP-only provider
 * contract (`providers/*.mjs`, ctx.fetchJson/fetchText/fetchResponse, no
 * browser) — it's a standalone script, same architectural pattern as
 * scan-interamt.mjs (Interamt.de, also Playwright-driven because its host
 * has no bare-HTTP-reachable API).
 *
 * Flow per (tenant, jobBoardCode, culture) board:
 *   1. page.goto() the canonical board URL — bootstraps the Cloudflare
 *      cookies and the NextAuth session automatically via the browser.
 *   2. GET /api/auth/csrf via page.request (Playwright's APIRequestContext
 *      bound to the page's BrowserContext — it shares that context's cookie
 *      jar automatically, so the request rides the session bootstrapped in
 *      step 1 without the CORS/CSP exposure of a page.evaluate(fetch)).
 *   3. POST /api/geo/{tenant}/jobposting/search with X-CSRF-TOKEN, paginating
 *      by the *returned* offset+count (never a hardcoded +25) until
 *      offset+count >= maxCount or a short/empty page comes back.
 *   4. Only for postings that already pass all list-level title, location,
 *      content, country-eligibility, and visa filters: GET the per-posting
 *      detail endpoint for the full JD text. This is an explicit design
 *      requirement from issue #3726, not an optimization — minimize load on
 *      the browser session by never fetching detail for a posting that would
 *      be filtered out anyway.
 *
 * Session hygiene: never persists cf_clearance/session cookies to disk —
 * each run launches a fresh browser context per tenant and closes it when
 * that tenant is done. On 403/429 the context is discarded and a fresh one
 * is bootstrapped for one retry rather than hammering the stale session.
 *
 * No bypass (providers/ADDING_A_PROVIDER.md §2, rule 3): if the board is
 * still showing an interactive challenge (Turnstile, "Just a moment...",
 * hCaptcha) once the page settles, scanBoard() throws DayforceChallengeError
 * and the board is skipped — never retried, never solved, never relayed.
 *
 * Reads `dayforce_boards` from portals.yml:
 *   dayforce_boards:
 *     - name: Give & Go Prepared Foods
 *       tenant: gnghcm
 *       board: CANDIDATEPORTAL   # jobBoardCode; optional, default CANDIDATEPORTAL
 *       culture: en-US           # optional, default en-US
 *       jobBoardId: 1            # optional, default 1 — see NOTE below
 *
 * NOTE on jobBoardId: the detail endpoint's path segment
 * `/jobposting/{tenant}/{culture}/{jobBoardId}/{jobPostingId}` uses a small
 * integer distinct from jobBoardCode (a string like CANDIDATEPORTAL). This
 * was confirmed to exist and be small (e.g. `1`) but not confirmed across
 * every tenant this session — if a tenant's detail fetches all 404, set
 * `jobBoardId` explicitly in portals.yml for that entry.
 *
 * An entry may carry its own `title_filter:` block, which replaces the global
 * one for that board as it does for a tracked_companies entry in scan.mjs.
 *
 * Usage:
 *   node scan-dayforce.mjs
 *   node scan-dayforce.mjs --dry-run
 *   node scan-dayforce.mjs --debug
 *   node scan-dayforce.mjs --tenant gnghcm   # scan a single configured tenant
 */

import { chromium } from './lib/hardened-chromium.mjs';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { loadYaml } from './lib/yaml-document.mjs';
import {
  appendToPipeline,
  appendToScanHistory,
  appendUnrecordedToScanHistory,
  BROWSER_PROCESS_ENV,
  DATA_ROOT as SCAN_DATA_ROOT,
  seenJobKey,
  buildTitleFilter,
  buildLocationFilter,
  buildContentFilterOrExit,
  buildTitleGate,
  entryTitleFilterConfig,
  buildCountryEligibilityFilter,
  buildVisaFilter,
  loadCandidateCountry,
  matchedTitleKeywords,
  loadBlacklist,
  PORTALS_PATH,
  saveOrWarn,
  SCAN_HISTORY_PATH,
} from './scan.mjs';
import { normalizeCompany } from './tracker-utils.mjs';
import { loadSeenRoles } from './lib/admission-gate.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { localToday } from './lib/local-today.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { htmlToText } from './providers/_html-to-text.mjs';
import { decodeEntities } from './providers/_html-entities.mjs';
import { BOT_CHALLENGE_PATTERNS } from './liveness-core.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { browserLaunchOptions } from './lib/browser-launch.mjs';
import { printScanSummaryHeader } from './lib/scan-summary-marker.mjs';
import { exitIfEveryTargetFailed } from './lib/scan-exit.mjs';

// ── Constants ────────────────────────────────────────────────────────

export const ALLOWED_HOST = 'jobs.dayforcehcm.com';
const DEFAULT_BOARD_CODE = 'CANDIDATEPORTAL';
const DEFAULT_CULTURE = 'en-US';
const DEFAULT_JOB_BOARD_ID = '1';
const MAX_PAGES_PER_BOARD = 200; // 25/page observed → 5000 postings ceiling; a real cap, not a magic number
const RETRY_DELAY_MS = 3000;

const DATA_ROOT = getCareerOpsRoot();

// Alphanumeric + `_`/`-` only — same discipline as providers/_trust-validator.mjs
// and the SSRF/injection guard every other provider in this codebase applies
// before interpolating an operator-supplied value into a URL.
const TENANT_RE = /^[A-Za-z0-9_-]+$/;
const BOARD_CODE_RE = /^[A-Za-z0-9_-]+$/;
const CULTURE_RE = /^[a-z]{2}-[A-Z]{2}$/;
const JOB_BOARD_ID_RE = /^\d+$/;
const JOB_POSTING_ID_RE = /^\d+$/;

// Markup that only exists on Cloudflare's own interstitial challenge page.
const INTERSTITIAL_SELECTORS = ['#challenge-form', '#challenge-stage'];

// Widgets a normal page can embed, with the field each one fills in once
// solved. A widget only blocks while it's visible and that field is empty:
// invisible/non-interactive Turnstile, or one already completed, does not.
const CHALLENGE_WIDGETS = [
  { selector: '.cf-turnstile', response: 'cf-turnstile-response' },
  { selector: '.h-captcha', response: 'h-captcha-response' },
];

// ── Challenge detection ──────────────────────────────────────────────

/**
 * The board answered with an interactive challenge instead of its listings,
 * whether goto() settled on it or timed out on it.
 * Never retriable: a fresh session would just meet the same wall, and working
 * around it is exactly what the "No bypass" rule forbids.
 */
export class DayforceChallengeError extends Error {
  /** @param {string} tenant @param {string} board @param {string} signal */
  constructor(tenant, board, signal) {
    super(`board ${tenant}/${board} is behind an interactive challenge (${signal}) — skipped, not retried`);
    this.name = 'DayforceChallengeError';
    this.tenant = tenant;
    this.retriable = false;
  }
}

/**
 * Inspect the settled page for an interactive challenge. Runs after
 * `waitUntil: 'networkidle'`, so a non-interactive JS check that clears on
 * its own has already navigated to the real board and is not reported.
 *
 * @param {import('playwright').Page} page
 * @returns {Promise<string | null>} the matching signal, or null for a normal board
 */
export async function detectChallenge(page) {
  const title = await page.title().catch(() => '');
  if (BOT_CHALLENGE_PATTERNS.some(re => re.test(title))) return `title "${title}"`;
  for (const selector of INTERSTITIAL_SELECTORS) {
    const count = await page.locator(selector).count().catch(() => 0);
    if (count > 0) return `element ${selector}`;
  }
  for (const { selector, response } of CHALLENGE_WIDGETS) {
    const widgets = page.locator(selector);
    const count = await widgets.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const widget = widgets.nth(i);
      if (!(await widget.isVisible().catch(() => false))) continue;
      const token = await widget
        .evaluate((el, name) => el.querySelector(`[name="${name}"]`)?.value ?? '', response)
        .catch(() => '');
      if (!token) return `unsolved ${selector} widget`;
    }
  }
  return null;
}

// ── Validation ───────────────────────────────────────────────────────

/** @param {unknown} v */
export function validateTenant(v) {
  return typeof v === 'string' && TENANT_RE.test(v);
}

/** @param {unknown} v */
export function validateBoardCode(v) {
  return typeof v === 'string' && BOARD_CODE_RE.test(v);
}

/** @param {unknown} v */
export function validateCulture(v) {
  return typeof v === 'string' && CULTURE_RE.test(v);
}

/** @param {unknown} v */
export function validateJobBoardId(v) {
  return typeof v === 'string' && JOB_BOARD_ID_RE.test(v);
}

/** @param {unknown} v */
export function validateJobPostingId(v) {
  const s = typeof v === 'number' ? String(v) : v;
  return typeof s === 'string' && JOB_POSTING_ID_RE.test(s);
}

/**
 * Validate and normalize one portals.yml `dayforce_boards` entry.
 * Returns null (never throws) for a malformed entry so one bad row does not
 * abort the whole scan — the caller logs and skips it.
 *
 * @param {any} entry
 * @returns {{ name: string, tenant: string, board: string, culture: string, jobBoardId: string, title_filter?: object } | null}
 */
export function normalizeBoardEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const name = typeof entry.name === 'string' ? entry.name.trim() : '';
  const tenant = entry.tenant;
  const board = entry.board || entry.jobBoardCode || DEFAULT_BOARD_CODE;
  const culture = entry.culture || DEFAULT_CULTURE;
  const jobBoardId = entry.jobBoardId !== undefined && entry.jobBoardId !== null
    ? String(entry.jobBoardId)
    : DEFAULT_JOB_BOARD_ID;

  if (!name) return null;
  if (!validateTenant(tenant)) return null;
  if (!validateBoardCode(board)) return null;
  if (!validateCulture(culture)) return null;
  if (!validateJobBoardId(jobBoardId)) return null;

  // #7244. An entry's own title_filter replaces the global one for that board.
  const hasOwnTitleFilter = entry.title_filter && typeof entry.title_filter === 'object' && !Array.isArray(entry.title_filter);
  return { name, tenant, board, culture, jobBoardId, ...(hasOwnTitleFilter ? { title_filter: entry.title_filter } : {}) };
}

/**
 * Parse a URL and assert it is exactly https://jobs.dayforcehcm.com — pins
 * the host so a redirect or a crafted response field can never send a
 * request (or a job link handed to the user) to another host.
 *
 * Exported for tests; every URL builder below routes through it.
 *
 * @param {string} url
 */
export function assertDayforceUrl(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.hostname !== ALLOWED_HOST) {
    throw new Error(`Refusing non-Dayforce URL: ${url}`);
  }
  return parsed;
}

// ── URL builders ─────────────────────────────────────────────────────

/** @param {string} culture @param {string} tenant @param {string} board */
export function buildBoardUrl(culture, tenant, board) {
  const url = `https://${ALLOWED_HOST}/${culture}/${tenant}/${board}`;
  assertDayforceUrl(url);
  return url;
}

/** @param {string} culture @param {string} tenant @param {string} board @param {string|number} jobPostingId */
export function buildJobUrl(culture, tenant, board, jobPostingId) {
  const url = `https://${ALLOWED_HOST}/${culture}/${tenant}/${board}/jobs/${jobPostingId}`;
  assertDayforceUrl(url);
  return url;
}

export function buildCsrfUrl() {
  return `https://${ALLOWED_HOST}/api/auth/csrf`;
}

/** @param {string} tenant */
export function buildSearchUrl(tenant) {
  const url = `https://${ALLOWED_HOST}/api/geo/${tenant}/jobposting/search`;
  assertDayforceUrl(url);
  return url;
}

/** @param {string} tenant @param {string} culture @param {string} jobBoardId @param {string|number} jobPostingId */
export function buildDetailUrl(tenant, culture, jobBoardId, jobPostingId) {
  const url = `https://${ALLOWED_HOST}/api/geo/${tenant}/jobposting/${tenant}/${culture}/${jobBoardId}/${jobPostingId}`;
  assertDayforceUrl(url);
  return url;
}

// ── Pagination ───────────────────────────────────────────────────────

/**
 * Compute the next `paginationStart`, or null when the board is exhausted.
 * Always advances by the *returned* offset+count (never a hardcoded step),
 * per the issue spec — the list endpoint's own accounting is the only
 * trustworthy stop condition.
 *
 * @param {number} offset
 * @param {number} count
 * @param {number} maxCount
 * @returns {number | null}
 */
export function nextPaginationStart(offset, count, maxCount) {
  if (!Number.isFinite(offset) || !Number.isFinite(count) || !Number.isFinite(maxCount)) return null;
  if (count <= 0) return null; // empty/short page — nothing more to fetch
  const next = offset + count;
  if (next >= maxCount) return null;
  return next;
}

// ── Location / description shaping ──────────────────────────────────

/**
 * Join postingLocations[] into one display string. Prefers each location's
 * formattedAddress; falls back to [city, state, country] when absent (either
 * field can legitimately be missing per-location, not just board-wide).
 *
 * @param {any[] | undefined} postingLocations
 * @returns {string}
 */
export function joinLocations(postingLocations) {
  if (!Array.isArray(postingLocations) || postingLocations.length === 0) return '';
  const parts = postingLocations.map(loc => {
    if (!loc || typeof loc !== 'object') return '';
    if (typeof loc.formattedAddress === 'string' && loc.formattedAddress.trim()) {
      return loc.formattedAddress.trim();
    }
    return [loc.cityName, loc.stateCode, loc.isoCountryCode].filter(Boolean).join(', ');
  }).filter(Boolean);
  return parts.join(' | ');
}

/**
 * Concatenate header→body→footer JD content. Any of the three can
 * legitimately be empty — don't assume all are populated. Runs the shared
 * htmlToText pipeline once over the joined text (safe on plain-text pieces
 * too: no tags to strip, entities still decode, whitespace still collapses).
 *
 * @param {{ jobDescriptionHeader?: string, jobDescription?: string, jobDescriptionFooter?: string } | undefined} content
 * @returns {string}
 */
export function buildJobDescriptionText(content) {
  if (!content || typeof content !== 'object') return '';
  const pieces = [content.jobDescriptionHeader, content.jobDescription, content.jobDescriptionFooter]
    .filter(p => typeof p === 'string' && p.trim());
  return htmlToText(pieces.join('\n\n'));
}

// ── Args ─────────────────────────────────────────────────────────────

/**
 * Parse CLI options at execution time so importing this module never reads the
 * caller's argv or exits its process.
 *
 * @param {string[]} [argv]
 */
export function parseArgs(argv = process.argv.slice(2)) {
  // Every --tenant is read, left to right, in both `--tenant gnghcm` and
  // `--tenant=gnghcm` forms. flagValue() returns only the first one, so a later
  // bare `--tenant`, `--tenant=` or `--tenant --debug` was never looked at and
  // `--tenant a --tenant` scanned tenant a with no word that the second was bad.
  // The operand of a spaced --tenant is consumed even when it starts with a dash,
  // so it is reported as a bad value rather than read as the next flag.
  const tenants = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg !== '--tenant' && !String(arg).startsWith('--tenant=')) continue;
    const value = arg === '--tenant' ? argv[++i] : arg.slice('--tenant='.length);
    if (value === undefined || value === '' || value.startsWith('--')) {
      throw new Error('--tenant requires a value, e.g. --tenant gnghcm');
    }
    tenants.push(value);
  }
  if (new Set(tenants).size > 1) {
    throw new Error(`--tenant given more than once with different values (${tenants.join(', ')}); pass one`);
  }
  const tenant = tenants[0];
  return {
    dryRun: argv.includes('--dry-run'),
    debug: argv.includes('--debug'),
    singleTenant: tenant ?? null,
  };
}

// ── Load portals.yml ─────────────────────────────────────────────────

/**
 * Read user configuration only when the CLI actually runs. Keeping this out
 * of module initialization makes the exported pure helpers safe to import in
 * tests and from other tooling, regardless of the caller's user-layer files.
 *
 * @param {string} [portalsPath]
 * @param {string|null} [singleTenant]
 */
export function loadConfig(portalsPath = PORTALS_PATH, singleTenant = null) {
  let config = {};
  if (existsSync(portalsPath)) {
    config = loadYaml(readFileSync(portalsPath, 'utf-8')) || {};
  }

  const rawBoards = Array.isArray(config.dayforce_boards) ? config.dayforce_boards : [];
  const normalizedBoards = rawBoards.map(normalizeBoardEntry);
  const invalidCount = normalizedBoards.filter(board => !board).length;
  const blacklist = loadBlacklist();
  const validBoards = normalizedBoards.filter(Boolean)
    .filter(board => !blacklist.has(normalizeCompany(board.name)));
  const boards = validBoards.filter(b => !singleTenant || b.tenant === singleTenant);
  const titleFilter = buildTitleFilter(config.title_filter);
  const contentFilter = buildContentFilterOrExit(config.content_filter);
  const filters = {
    titleFilter,
    // #6020. Same title decision as scan.mjs, so rescue_title_misses means
    // the same thing here.
    titleGate: buildTitleGate(config.title_filter, contentFilter, titleFilter),
    locationFilter: buildLocationFilter(config.location_filter),
    contentFilter,
    countryEligibilityFilter: buildCountryEligibilityFilter(
      config.country_eligibility_filter,
      loadCandidateCountry(),
    ),
    visaFilter: buildVisaFilter(config.visa_filter),
    matchedTitleKeywords: (title) => matchedTitleKeywords(title, config.title_filter),
  };

  // #7244. A board carrying its own title_filter gets its own title decision,
  // built the way scan.mjs builds it for a tracked company.
  const boardFilters = new WeakMap();
  const filtersForBoard = (board) => {
    if (!board?.title_filter) return filters;
    const cached = boardFilters.get(board.title_filter);
    if (cached) return cached;
    const raw = entryTitleFilterConfig(board.title_filter, config.title_filter);
    const entryTitleFilter = buildTitleFilter(raw);
    const compiled = {
      ...filters,
      titleFilter: entryTitleFilter,
      titleGate: buildTitleGate(raw, contentFilter, entryTitleFilter),
      matchedTitleKeywords: (title) => matchedTitleKeywords(title, raw),
    };
    boardFilters.set(board.title_filter, compiled);
    return compiled;
  };

  // main() builds the seen set from config: recheck window, aliases, dedup settings.
  return { boards, invalidCount, filters, filtersForBoard, config };
}

// ── Fetch helpers (all run through page.request — same context, same cookies) ──

/**
 * @param {import('playwright').Page} page
 */
async function fetchCsrfToken(page) {
  const resp = await page.request.get(buildCsrfUrl(), { maxRedirects: 0 });
  if (!resp.ok()) throw new Error(`csrf fetch failed: HTTP ${resp.status()}`);
  const json = await resp.json();
  if (!json || typeof json.csrfToken !== 'string' || !json.csrfToken) {
    throw new Error('csrf response missing csrfToken');
  }
  return json.csrfToken;
}

/**
 * @param {import('playwright').Page} page
 * @param {{ tenant: string, board: string, culture: string }} boardCfg
 * @param {string} csrfToken
 * @param {number} paginationStart
 */
async function fetchSearchPage(page, boardCfg, csrfToken, paginationStart) {
  const resp = await page.request.post(buildSearchUrl(boardCfg.tenant), {
    maxRedirects: 0,
    headers: { 'X-CSRF-TOKEN': csrfToken, 'Content-Type': 'application/json' },
    data: {
      clientNamespace: boardCfg.tenant,
      jobBoardCode: boardCfg.board,
      cultureCode: boardCfg.culture,
      distanceUnit: 0,
      paginationStart,
    },
  });
  if (resp.status() === 403 || resp.status() === 429) {
    const err = new Error(`search HTTP ${resp.status()}`);
    // @ts-ignore
    err.retriable = true;
    throw err;
  }
  if (!resp.ok()) throw new Error(`search fetch failed: HTTP ${resp.status()}`);
  return resp.json();
}

/**
 * @param {import('playwright').Page} page
 * @param {{ tenant: string, culture: string, jobBoardId: string }} boardCfg
 * @param {string|number} jobPostingId
 */
async function fetchDetail(page, boardCfg, jobPostingId) {
  const resp = await page.request.get(buildDetailUrl(boardCfg.tenant, boardCfg.culture, boardCfg.jobBoardId, jobPostingId), { maxRedirects: 0 });
  if (resp.status() === 404 || resp.status() === 410) return null; // closed between list and detail — skip, don't abort
  if (resp.status() === 403 || resp.status() === 429) {
    const err = new Error(`detail HTTP ${resp.status()}`);
    // @ts-ignore
    err.retriable = true;
    throw err;
  }
  if (!resp.ok()) throw new Error(`detail fetch failed: HTTP ${resp.status()}`);
  return resp.json();
}

// ── Per-board scan ───────────────────────────────────────────────────

/**
 * @param {import('playwright').Page} page
 * @param {{ name: string, tenant: string, board: string, culture: string, jobBoardId: string }} boardCfg
 * @param {{ titleFilter: Function, titleGate?: Function, locationFilter: Function, contentFilter: Function, countryEligibilityFilter: Function, visaFilter: Function, matchedTitleKeywords: Function }} [filters]
 * @param {{ debug?: boolean }} [options]
 */
export async function scanBoard(page, boardCfg, filters = {}, { debug = false } = {}) {
  filters = {
    titleFilter: () => true,
    locationFilter: () => true,
    contentFilter: () => true,
    countryEligibilityFilter: () => true,
    visaFilter: () => true,
    matchedTitleKeywords: () => [],
    ...filters,
  };
  // Without a titleGate (callers that predate #6020), the title decision is
  // titleFilter alone: no posting is rescued.
  const titleGate = filters.titleGate
    ?? ((t) => (filters.titleFilter(t) ? 'match' : 'reject'));
  const found = [];
  const boardUrl = buildBoardUrl(boardCfg.culture, boardCfg.tenant, boardCfg.board);

  try {
    await page.goto(boardUrl, { waitUntil: 'networkidle', timeout: 30000 });
  } catch (err) {
    // A live challenge page keeps polling Cloudflare, so the network never
    // goes idle and goto times out (seen on real "Just a moment..." and
    // Turnstile pages). Look at what's on screen before reporting the timeout.
    const challenge = await detectChallenge(page);
    if (challenge) throw new DayforceChallengeError(boardCfg.tenant, boardCfg.board, challenge);
    throw err;
  }

  if (debug) {
    const debugDir = join(DATA_ROOT, 'output');
    mkdirSync(debugDir, { recursive: true });
    const debugPng = join(debugDir, `debug-dayforce-${boardCfg.tenant}.png`);
    await page.screenshot({ path: debugPng, fullPage: true }).catch(() => null);
    console.log(`  [debug] screenshot → ${debugPng}`);
    console.log(`  [debug] url: ${page.url()}`);
  }

  const challenge = await detectChallenge(page);
  if (challenge) throw new DayforceChallengeError(boardCfg.tenant, boardCfg.board, challenge);

  const csrfToken = await fetchCsrfToken(page);

  let paginationStart = 0;
  let pageCount = 0;
  const listRows = [];

  while (pageCount < MAX_PAGES_PER_BOARD) {
    const data = await fetchSearchPage(page, boardCfg, csrfToken, paginationStart);
    const rows = Array.isArray(data.jobPostings) ? data.jobPostings : [];
    listRows.push(...rows);
    pageCount++;

    const next = nextPaginationStart(Number(data.offset), Number(data.count), Number(data.maxCount));
    if (next === null) break;
    paginationStart = next;
  }
  if (debug) console.log(`  [debug] ${boardCfg.tenant}: ${listRows.length} listing row(s) across ${pageCount} page(s)`);

  // Filter pass on list-level data only — zero extra requests for anything
  // that would be filtered out anyway (explicit design requirement, #3726).
  const shortlisted = [];
  const titleSkipped = [];
  const locationSkipped = [];
  const contentSkipped = [];
  const countryEligibilitySkipped = [];
  const visaSkipped = [];

  for (const row of listRows) {
    // Titles arrive HTML-entity-escaped (e.g. "Strategy &amp; Acquisition") —
    // decode without stripMarkup's tag handling, since a title is plain text.
    const title = decodeEntities(String(row.jobTitle || row.title || '')).trim();
    const jobPostingId = row.jobPostingId ?? row.id;
    if (!title || !validateJobPostingId(jobPostingId)) continue;

    const listLocation = joinLocations(row.postingLocations);
    const listDescription = htmlToText(row.jobDescription || '');
    const url = buildJobUrl(boardCfg.culture, boardCfg.tenant, boardCfg.board, jobPostingId);

    const skipped = { title, url, location: listLocation };
    // #6020. A rescued title miss passes only on its list description, and a
    // failure there is booked as a title skip, as scan.mjs books it. A filter
    // in between that drops it first books it as its own.
    const verdict = titleGate(title);
    if (verdict === 'reject') { titleSkipped.push(skipped); continue; }
    if (!filters.locationFilter(listLocation, url, title, { description: listDescription })) { locationSkipped.push(skipped); continue; }
    if (verdict === 'rescue') {
      if (!filters.contentFilter(listDescription, [], { titleMissed: true })) { titleSkipped.push(skipped); continue; }
    } else if (!filters.contentFilter(listDescription, filters.matchedTitleKeywords(title))) { contentSkipped.push(skipped); continue; }
    if (!filters.countryEligibilityFilter(listDescription)) { countryEligibilitySkipped.push(skipped); continue; }
    if (!filters.visaFilter(listDescription, listLocation)) { visaSkipped.push(skipped); continue; }

    shortlisted.push({ jobPostingId, title, listLocation, listDescription, url });
  }

  // Detail fetch only for the shortlist.
  for (const item of shortlisted) {
    const detail = await fetchDetail(page, boardCfg, item.jobPostingId);
    if (!detail) continue; // 404/410 — closed between list and detail

    const description = buildJobDescriptionText(detail.jobPostingContent) || item.listDescription;
    const location = joinLocations(detail.postingLocations) || item.listLocation;
    const title = decodeEntities(String(detail.jobTitle || item.title));
    const detailPolicy = filters.locationFilter.workplacePolicyOnly;
    if (typeof detailPolicy === 'function' && !detailPolicy(location, item.url, title, { description })) {
      locationSkipped.push({ title, url: item.url, location });
      continue;
    }
    const postedAt = detail.postingStartTimestampUTC ? Date.parse(detail.postingStartTimestampUTC) : undefined;

    found.push({
      url: item.url,
      company: boardCfg.name,
      title,
      location,
      source: 'dayforce',
      description,
      postedAt: Number.isFinite(postedAt) ? postedAt : undefined,
    });
  }

  return {
    found,
    titleSkipped,
    locationSkipped,
    contentSkipped,
    countryEligibilitySkipped,
    visaSkipped,
    totalFound: listRows.length,
  };
}

// ── Per-board retry ──────────────────────────────────────────────────

/**
 * Scan one board in a fresh browser context, retrying once with a new
 * context on a retriable (403/429) error. A non-retriable error — including
 * DayforceChallengeError — ends the board on the first attempt.
 *
 * `launch` and `retryDelayMs` are injectable for tests.
 *
 * @param {{ name: string, tenant: string, board: string, culture: string, jobBoardId: string }} boardCfg
 * @param {any} filters
 * @param {{ debug?: boolean, launch?: () => Promise<any>, retryDelayMs?: number }} [options]
 * @returns {Promise<{ result: any, error: null } | { result: null, error: any }>}
 */
export async function scanBoardWithRetry(boardCfg, filters, {
  debug = false,
  launch = () => chromium.launch(browserLaunchOptions(
    { headless: true },
    { projectRoot: SCAN_DATA_ROOT, processEnv: BROWSER_PROCESS_ENV },
  )),
  retryDelayMs = RETRY_DELAY_MS,
} = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    // Browser startup sits inside the try so a launch failure is reported
    // for this board like any other error, instead of aborting the whole scan.
    let browser = null;
    let context = null;
    try {
      browser = await launch();
      context = await browser.newContext();
      const page = await context.newPage();
      return { result: await scanBoard(page, boardCfg, filters, { debug }), error: null };
    } catch (err) {
      lastError = err;
      // @ts-ignore
      if (!(err && err.retriable) || attempt === 2) break;
      if (debug) console.log(`\n  [debug] ${boardCfg.tenant}: ${err.message} — re-bootstrapping session and retrying once`);
      await new Promise(r => setTimeout(r, retryDelayMs));
    } finally {
      // Close only what was opened; a failing close must not hide the real error.
      await context?.close().catch(() => {});
      await browser?.close().catch(() => {});
    }
  }
  return { result: null, error: lastError };
}

/**
 * Fold one board's result into the run's lists. Only an admitted offer enters
 * `seen`: a board's own filters may reject a posting that another board's
 * filters accept, so a skip never blocks a later board's offer for that URL.
 * A posting skipped by one board and admitted by another, in either order, is
 * not also recorded as skipped. With `seenRoles`, an offer whose company and
 * title are already known goes to `roleSkipped`, by its key, which is
 * counted and never written: a history row would keep its link out for good.
 * @param {any} result
 * @param {string} company
 * @param {{ seen: Set<string>, titleSkipped: any[], locationSkipped: any[], contentSkipped: any[], countryEligibilitySkipped: any[], visaSkipped: any[], dupeSkipped: any[], newOffers: any[], roleSkipped?: Map<string, any>, seenRoles?: ReturnType<typeof loadSeenRoles> }} acc
 */
export function foldBoardResult(result, company, acc) {
  const pairs = [
    [result.titleSkipped, acc.titleSkipped],
    [result.locationSkipped, acc.locationSkipped],
    [result.contentSkipped, acc.contentSkipped],
    [result.countryEligibilitySkipped, acc.countryEligibilitySkipped],
    [result.visaSkipped, acc.visaSkipped],
  ];
  // A posting an earlier board admitted in this run is not also recorded as
  // skipped when a later board's own filters reject it.
  // A duplicate offer passed a board's filters too, so it counts as admitted.
  const roleSkipped = acc.roleSkipped ?? new Map();
  const admitted = new Set([...[...acc.newOffers, ...acc.dupeSkipped].map((offer) => seenJobKey(offer.url)), ...roleSkipped.keys()]);
  for (const [skips, into] of pairs) {
    for (const skip of skips) {
      if (admitted.has(seenJobKey(skip.url))) continue;
      into.push({ ...skip, source: 'dayforce', company });
    }
  }
  for (const offer of result.found) {
    const key = seenJobKey(offer.url);
    const duplicate = acc.seen.has(key);
    if (duplicate) acc.dupeSkipped.push(offer);
    else if (acc.seenRoles?.has(offer)) roleSkipped.set(key, offer);
    else { acc.seen.add(key); acc.seenRoles?.add(offer); acc.newOffers.push(offer); }
    for (const into of [acc.titleSkipped, acc.locationSkipped, acc.contentSkipped, acc.countryEligibilitySkipped, acc.visaSkipped]) {
      for (let i = into.length - 1; i >= 0; i--) if (seenJobKey(into[i].url) === key) into.splice(i, 1);
    }
  }
}

// ── Main ─────────────────────────────────────────────────────────────

async function main() {
  const { dryRun, debug, singleTenant } = parseArgs();
  mkdirSync(join(DATA_ROOT, 'data'), { recursive: true });
  const { boards, invalidCount, filtersForBoard, config } = loadConfig(PORTALS_PATH, singleTenant);

  if (invalidCount > 0) {
    console.log(`  Skipping ${invalidCount} malformed dayforce_boards entr${invalidCount === 1 ? 'y' : 'ies'} (bad tenant/board/culture/jobBoardId)`);
  }
  if (boards.length === 0) {
    console.log('  No dayforce_boards configured in portals.yml (or none matched --tenant). Nothing to scan.');
    console.log('  Add a dayforce_boards: section — see scan-dayforce.mjs header comment for the shape.');
    return;
  }

  const seenRoles = loadSeenRoles(config);
  const seen = seenRoles.seenUrls;
  const date = localToday();

  let totalFound = 0;
  let boardsRead = 0;
  const newOffers = [];
  const titleSkipped = [];
  const locationSkipped = [];
  const contentSkipped = [];
  const countryEligibilitySkipped = [];
  const visaSkipped = [];
  const dupeSkipped = [];
  const roleSkipped = new Map();
  const errors = [];

  for (const boardCfg of boards) {
    process.stdout.write(`  Scanning ${boardCfg.tenant}/${boardCfg.board}... `);

    const { result, error } = await scanBoardWithRetry(boardCfg, filtersForBoard(boardCfg), { debug });

    if (!result) {
      errors.push({ tenant: boardCfg.tenant, error: error?.message ?? String(error) });
      process.stdout.write(error instanceof DayforceChallengeError ? 'SKIPPED (interactive challenge)\n' : 'ERROR\n');
      continue;
    }

    boardsRead++;

    totalFound += result.totalFound;
    process.stdout.write(`${result.totalFound} found, ${result.found.length} passed filters\n`);

    foldBoardResult(result, boardCfg.name, { seen, titleSkipped, locationSkipped, contentSkipped, countryEligibilitySkipped, visaSkipped, dupeSkipped, newOffers, roleSkipped, seenRoles });
  }

  // Another scan may have added some of these since this one read the pipeline.
  let addedOffers = dryRun ? newOffers : [];
  if (!dryRun) {
    if (newOffers.length > 0) await appendToPipeline(newOffers, { onWritten: (written) => { addedOffers = written; } });
    await saveOrWarn(SCAN_HISTORY_PATH, async () => {
      if (newOffers.length > 0) await appendToScanHistory(newOffers, date, 'added');
      // Every run hands the same skipped postings back, so each is recorded
      // once per status, not once per run (#2695, as scan.mjs records its own).
      await appendUnrecordedToScanHistory(titleSkipped, date, 'skipped_title');
      await appendUnrecordedToScanHistory(locationSkipped, date, 'skipped_location');
      await appendUnrecordedToScanHistory(contentSkipped, date, 'skipped_content');
      await appendUnrecordedToScanHistory(countryEligibilitySkipped, date, 'skipped_country_eligibility');
      await appendUnrecordedToScanHistory(visaSkipped, date, 'skipped_visa');
      await appendUnrecordedToScanHistory(dupeSkipped, date, 'skipped_dup');
    });
  }

  printScanSummaryHeader('Dayforce Scan', date);
  console.log(`Boards scanned:     ${boards.length}`);
  console.log(`Total found:        ${totalFound}`);
  console.log(`Filtered by title:  ${titleSkipped.length}`);
  console.log(`Filtered location:  ${locationSkipped.length}`);
  console.log(`Filtered content:   ${contentSkipped.length}`);
  console.log(`Country ineligible: ${countryEligibilitySkipped.length}`);
  console.log(`Filtered by visa:   ${visaSkipped.length}`);
  console.log(`Duplicates:         ${dupeSkipped.length + newOffers.length - addedOffers.length}`);
  console.log(`Same role known:    ${roleSkipped.size}`);
  console.log(`New offers:         ${addedOffers.length}`);

  if (errors.length > 0) {
    console.log(`\nErrors (${errors.length}):`);
    for (const e of errors) console.log(`  ✗ ${e.tenant}: ${e.error}`);
  }

  if (addedOffers.length > 0) {
    console.log('\nNew offers:');
    for (const o of addedOffers) {
      console.log(`  + ${o.company} | ${o.title} | ${o.location || 'N/A'}`);
    }
    if (dryRun) {
      console.log('\n(dry run — not saved)');
    } else {
      console.log('\nSaved to data/pipeline.md');
    }
  }

  console.log('\n→ Run /career-ops pipeline to evaluate new offers.');

  // A run that read no board at all is an outage: exit 2 like scan.mjs (#5720).
  exitIfEveryTargetFailed({ attempted: boards.length, read: boardsRead, unit: 'Dayforce board', thing: 'board' });
}

// Guarded like every sibling scanner (scan-hn.mjs, scan-interamt.mjs,
// scan-ats-full.mjs) — merely importing this module must not drive a live
// browser scan and mutate the user's pipeline/scan history as a side effect
// of the import (#3510).
const KNOWN_FLAGS = ['--dry-run', '--debug', '--tenant', '--help', '-h'];
const USAGE = `Usage:
  node scan-dayforce.mjs [--tenant NAME] [--dry-run] [--debug]

Scans Dayforce (Ceridian) Recruiting career sites listed under
dayforce_boards in portals.yml. jobs.dayforcehcm.com is Cloudflare and
NextAuth CSRF gated with no bare-HTTP-reachable API, so this drives a real
browser via Playwright.

  --tenant NAME   only this tenant, instead of every enabled board
  --dry-run       scan and report, write nothing to the pipeline or history
  --debug         keep the browser visible and log each navigation
  --help, -h      show this message

Exit status: 0 when the scan ran, 1 on a configuration or fatal error, 2 when every board failed.
`;

if (isMainModule(import.meta.url)) {
  // --tenant takes a value, so it is a valueFlag: validateFlags rejects any
  // `--flag=value` form of a flag that is not declared one, which would stop
  // `--tenant=gnghcm` here before parseArgs() could read it. parseArgs() reads
  // both forms through flagValue(). requireOperand reports a value-less
  // `--tenant` here with the shared "--tenant requires a value" line (exit 1);
  // parseArgs() still rejects an empty or dash-led value and a repeated flag
  // with different values, with its own message.
  validateFlags(process.argv.slice(2), KNOWN_FLAGS, USAGE, { valueFlags: ['--tenant'], requireOperand: true });
  main().catch(err => {
    console.error('Fatal:', err.message);
    // process.exitCode, not process.exit(): on Windows Node 24 aborts when
    // process.exit() runs right after a request (nodejs/node#56645, #3788).
    process.exitCode = 1;
  });
}
