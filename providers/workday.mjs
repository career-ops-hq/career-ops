// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Workday provider — hits the public CXS jobs endpoint (POST, paginated).
// Auto-detects from careers_url pattern
// `https://<tenant>.<instance>.myworkdayjobs.com[/<locale>]/<site>`,
// e.g. https://23andme.wd5.myworkdayjobs.com/23 →
//      POST https://23andme.wd5.myworkdayjobs.com/wday/cxs/23andme/23/jobs
//
// Workday only exposes a relative "postedOn" label ("Posted Today",
// "Posted 5 Days Ago", "Posted 30+ Days Ago"); postedAt is derived from it
// and omitted for the unbounded "30+ Days Ago" form.

import { BROWSER_LIKE_USER_AGENT, createKeyedLimiter, fetchJsonWithRetry, isRetryableError, sleep, providerInfo } from './_http.mjs';
import { boardTruncation, markKeywordScope } from '../lib/board-truncation.mjs';
import { currentAbortSignal } from './_connection-scope.mjs';
import { paginate, reportWalks, entryForNextWalk } from './_paginate.mjs';

// Why one paginated pass (the unfaceted root crawl, or one facet-split slice)
// stopped. Each is read off the providers/_paginate.mjs walk (see runQuery):
// COMPLETE is the board's own end (an empty or short page); WINDOW is a page
// of postings already read, which on Workday is the CXS offset clamp
// (offset >= 2000 repeats earlier postings) — `clamped` (derived separately)
// says whether the facet split can route around it; ENTRY_LIMIT is the
// entry's own max_pages / max_jobs sample; SAFETY_CEILING is a walk with no
// proof of its end after the helper's request ceiling.
const STOP_REASON = {
  COMPLETE: 'complete',
  EARLY_STOP: 'early-stop',
  NO_DATE_SKIP: 'no-date-skip',
  FETCH_ERROR: 'fetch-error',
  WINDOW: 'source-window',
  ENTRY_LIMIT: 'entry-limit',
  SAFETY_CEILING: 'safety-ceiling',
  // Stopped at the first page whose postings an earlier whole read covered
  // (lib/incremental-read.mjs). Every posting newer than that page was read.
  KNOWN_STOP: 'known-stop',
};

// jobs.workdayTruncated: whether the board is worth a second attempt.
// TRANSIENT is a fetch failure that a plain retry can plausibly clear;
// STRUCTURAL is a fixed bound (facet-split depth/slice/time budget, the
// offset clamp with no facet to split on, the entry's own max_pages /
// max_jobs, or a split facet that materially under-covers the board) that a repeat run
// reaches again for the same result. Exported so scan-ats-full.mjs's retry
// gate reads the same values rather than its own copy of the strings.
export const WORKDAY_TRUNCATED_REASON = {
  TRANSIENT: 'transient',
  STRUCTURAL: 'structural',
};

const PAGE_SIZE = 20;

// Retry policy for transient page failures (429 rate-limit, 5xx, timeouts/aborts),
// via providers/_http.mjs's shared fetchJsonWithRetry. Workday's CXS API is
// fronted by a WAF that rate-limits in bursts; without retry, a single 429
// silently truncates an entire tenant (e.g. a 3,383-posting tenant reduced to
// 20 jobs on page 2). Non-transient errors (4xx other than 429) are not
// retried — retrying a malformed request just wastes the budget.
//
// A 429 gets its own, slower ladder (`rateLimit`): the WAF answers in bursts
// that outlast the 5xx ladder's ~3.5 s, so a tenant was truncated after four
// quick 429s (2026-10-15: 300+ truncations in one scheduled run). Six retries
// from 2 s doubling to a 30 s cap, Retry-After honoured up to 60 s.
const RETRY_POLICY = { retries: 3, rateLimit: { retries: 6, baseDelayMs: 2_000, maxDelayMs: 30_000 } };

function envLimit(name, fallback) {
  const n = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// Concurrency across the whole process, not just within one tenant's loop.
// scan.mjs runs up to 10 boards at once; without this, several entries for the
// same tenant (and many tenants behind the same WAF) hit it in parallel. One
// request per tenant at a time, four Workday requests overall. Every tenant
// sits behind the same Cloudflare WAF. It challenges a ClientHello that does
// not look like a browser's (see _tls-connect.mjs), and it also challenges a
// fast burst of requests from one client, so the browser-like handshake alone
// is not enough. A full Workday sweep takes hours anyway, so the low rate costs
// little. A request holds its slot through its own retry backoff, so a tenant
// answering 429 is left alone until it recovers. Tune with
// CAREER_OPS_WORKDAY_TENANT_CONCURRENCY and CAREER_OPS_WORKDAY_CONCURRENCY.
export const WORKDAY_TENANT_CONCURRENCY = envLimit('CAREER_OPS_WORKDAY_TENANT_CONCURRENCY', 1);
export const WORKDAY_CONCURRENCY = envLimit('CAREER_OPS_WORKDAY_CONCURRENCY', 4);
const workdayLimiter = createKeyedLimiter({ perKey: WORKDAY_TENANT_CONCURRENCY, total: WORKDAY_CONCURRENCY });

/** The tenant a CXS URL belongs to (its host), the key concurrency is limited on. */
export function workdayTenantKey(url) {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return String(url);
  }
}

/**
 * The key a tenant's retry budget is kept under: the host, plus the CXS tenant
 * when one myworkdaysite.com host serves several (/wday/cxs/{tenant}/...).
 */
export function workdayBudgetKey(url) {
  const host = workdayTenantKey(url);
  if (!host.endsWith('.myworkdaysite.com')) return host;
  try {
    const m = /\/wday\/cxs\/([^/]+)\//.exec(new URL(url).pathname);
    return m ? `${host}/${m[1].toLowerCase()}` : host;
  } catch {
    return host;
  }
}

// Total backoff time one tenant may spend per run (default 10 min). Once spent,
// the tenant is skipped for the rest of the run, so a WAF that keeps answering
// 429 cannot stretch a scan past its unit timeout.
// CAREER_OPS_WORKDAY_RETRY_BUDGET_MS overrides it.
export const WORKDAY_TENANT_RETRY_BUDGET_MS = envLimit('CAREER_OPS_WORKDAY_RETRY_BUDGET_MS', 600_000);
const tenantRetryState = new Map();

// Circuit breaker. Once consecutive 429s (each one a request that spent its full
// 429 ladder or its tenant retry budget) have come from WORKDAY_BREAKER_HOSTS
// distinct tenant hosts with no success in between, every later Workday request
// in this run fails at once. Three is the number of parent proxies Workday
// traffic is spread across, so three different hosts refusing means the limit is
// not one tenant's. CAREER_OPS_WORKDAY_BREAKER_HOSTS overrides it.
export const WORKDAY_BREAKER_HOSTS = envLimit('CAREER_OPS_WORKDAY_BREAKER_HOSTS', 3);
const breaker = { hosts: new Set(), open: false };
const loggedRateLimitHosts = new Set();
const RATE_LIMIT_BODY_LOG_BYTES = 200;

/** True once the breaker has stopped Workday requests for this run. */
export function workdayBreakerOpen() {
  return breaker.open;
}

/** Clear per-tenant retry budgets and breaker state. Exported for the test suite. */
export function resetWorkdayRetryBudgets() {
  tenantRetryState.clear();
  breaker.hosts.clear();
  breaker.open = false;
  loggedRateLimitHosts.clear();
}

function noteRateLimited(key, err) {
  if (!loggedRateLimitHosts.has(key)) {
    loggedRateLimitHosts.add(key);
    const body = String(err?.body ?? '').slice(0, RATE_LIMIT_BODY_LOG_BYTES).replace(/\s+/g, ' ');
    console.error(`⚠️  workday: ${key} answered 429, Retry-After ${err?.retryAfter ?? 'absent'}, body[0..${RATE_LIMIT_BODY_LOG_BYTES}]: ${body}`);
  }
  breaker.hosts.add(key);
  if (!breaker.open && breaker.hosts.size >= WORKDAY_BREAKER_HOSTS) {
    breaker.open = true;
    console.error(`⚠️  workday: circuit breaker open: HTTP 429 from ${breaker.hosts.size} different tenant hosts in a row (${[...breaker.hosts].join(', ')}); no further Workday requests this run`);
  }
}

function breakerError() {
  const err = new Error('workday circuit breaker open: repeated HTTP 429 across tenant hosts');
  err.status = 429;
  err.attempts = 0;
  err.workdayBreakerOpen = true;
  return err;
}

function wdFetchJson(ctx, url, opts, policy = RETRY_POLICY) {
  const key = workdayTenantKey(url);
  const budgetKey = workdayBudgetKey(url);
  let state = tenantRetryState.get(budgetKey);
  if (!state) {
    state = { spentMs: 0, maxMs: WORKDAY_TENANT_RETRY_BUDGET_MS, skipped: false };
    tenantRetryState.set(budgetKey, state);
  }
  return workdayLimiter.run(key, async () => {
    if (breaker.open) throw breakerError();
    if (state.skipped) {
      const err = new Error(`tenant skipped for this run: retry budget of ${state.maxMs} ms spent`);
      err.status = 429;
      err.attempts = 0;
      err.retryBudgetExhausted = true;
      throw err;
    }
    try {
      // Re-checked before every attempt: a retry waiting out its backoff must not
      // send once another tenant has opened the breaker.
      const guarded = Object.create(ctx);
      guarded.fetchJson = (u, o) => (breaker.open ? Promise.reject(breakerError()) : ctx.fetchJson(u, o));
      const isRetryable = (e) => !e?.workdayBreakerOpen && isRetryableError(e);
      const out = await fetchJsonWithRetry(guarded, url, opts, { isRetryable, ...policy, retryBudget: state });
      breaker.hosts.clear();
      return out;
    } catch (err) {
      if (err?.status === 429 && !err.workdayBreakerOpen) noteRateLimited(key, err);
      if (err?.retryBudgetExhausted && !state.skipped) {
        state.skipped = true;
        console.error(`⚠️  workday: ${key} skipped for the rest of this run: ${Math.round(state.spentMs / 1000)}s spent retrying HTTP 429/5xx (budget ${Math.round(state.maxMs / 1000)}s)`);
      }
      throw err;
    }
  });
}

// Delay between successive pages *within one tenant's own pagination loop*
// (not between tenants — that's scan-ats-full.mjs's concurrency, a separate
// knob). A burst of same-host requests with zero delay risks Workday's
// WAF-level rate limiting on any tenant that paginates several pages deep
// (large boards like rollsroyce, sec, roche). Only tenants that loop past
// page 1 pay this; no-date-skip and early-stopped tenants never do.
const INTER_PAGE_DELAY_MS = 150;

// Offset past which some tenants' CXS backend stops paginating: it reports
// `total` as exactly 2000 and answers offset=2000/4000 with the same postings
// as offset=0. A walk ends there on 'no-new-ids' (providers/_paginate.mjs);
// the facet split below is the way around it.
const WORKDAY_OFFSET_CEILING = 2000;

// How many times a slice may itself be split. Two levels turn a clamped board
// into (values of facet A) x (values of facet B) queries, which cleared every
// clamped tenant observed; the bound exists because a tenant that reports a
// clamp at every level would otherwise recurse until it runs out of facets.
const MAX_SPLIT_DEPTH = 2;

// Total slice queries one tenant may spend. A pathological facet (hundreds of
// values, each still clamped) must not turn one board into an unbounded crawl.
const MAX_SPLIT_SLICES = 100;

// Wall-clock budget for one tenant's fetch, after which the facet split, the
// pagination of any further query, retries and the multi-location detail
// requests all stop and the tenant returns what it has. A stop before the
// posting list is complete tags the board as a structural partial read; a stop
// during the detail requests leaves the remaining placeholders flagged
// `locationUnresolved`, exactly as the MAX_DETAIL_REQUESTS cap does, because
// every posting is already in hand. scan-ats-full.mjs gives a board 5 minutes and then aborts it, which
// discards everything the board had gathered; on a clamped tenant the split
// plus up to MAX_DETAIL_REQUESTS detail GETs routinely ran past that
// (greystar, eiffage, circlek, hitachi: 2026-12-06), so the whole board was
// lost and every request still queued logged its own "aborted" line. Stopping
// a minute short keeps the partial board. Tune with
// CAREER_OPS_WORKDAY_SOFT_BUDGET_MS.
export const WORKDAY_SOFT_BUDGET_MS = envLimit('CAREER_OPS_WORKDAY_SOFT_BUDGET_MS', 240_000);

// A facet whose value counts add up to less than this share of the board's
// typical facet coverage (capped at the offset ceiling, so facets that count a
// posting several times cannot raise the bar over one that partitions the
// board) is not a partition of the board. Workday lists at most
// a few dozen values per facet, so a facet with one value per requisition
// (circlek's Job_Requisition: 55 values of 1 posting each, on a board of
// ~10,600) or a five-bucket `distance` facet covers almost nothing; splitting
// on one spends a slice query per posting it can reach.
const MIN_SPLIT_FACET_COVERAGE = 0.5;

// Workday returns postings newest-first, so pagination can stop once a
// page's oldest *dated* posting is well past --since — no point paying for
// (and rate-limit-risking) pages that are entirely stale. Only unambiguous
// numeric ages ("Posted N Days Ago", N < 30) count for this; the unbounded
// "30+ Days Ago" bucket never triggers it, so a wide --since (>=30 days)
// simply never early-stops rather than risk a false stop.
//
// The sort isn't perfectly monotonic day-to-day — some tenants (e.g. Adobe)
// return day-labels slightly out of order across consecutive postings ("27
// Days Ago | 26 Days Ago | 27 Days Ago"), roughly 1 day of jitter. The
// margin only needs to clear that; 2 is double it as a plain safety factor,
// not a second measurement.
const EARLY_STOP_MARGIN_MS = 2 * 86_400_000;

// ── Dead-tenant detection ────────────────────────────────────────
//
// The CXS API's 422/401/403 bodies carry no marker of their own (a bare
// `{"errorCode":"HTTP_422",...}`, identical whether the board is genuinely
// gone or just hit a transient WAF blip), so raw status alone isn't safe to
// hand to dead-boards.mjs — a spread sample of 1200 tenants (2026-09) found
// HTTP 500 failures whose careers page loads fine (live tenant, unrelated
// hiccup), and even 2 of 614 raw-422 tenants with a clean careers page.
// Two signals held across a repeat pass days later, always the same result:
// - 422, careers page bounces to `community.workday.com/maintenance-page`
//   (612 of 614 raw 422s, ~99.7%).
// - 401/403, careers page redirects to `*.myworkday.com/wday/drs/outage`
//   ("Workday is currently unavailable") — this is a per-board signal, not a
//   per-tenant one: a restricted/retired board on an otherwise-live tenant
//   (other boards on the same tenant answering normally) still redirects here
//   every time it's checked.
// Only page-0's request is checked — a tenant that fails mid-pagination
// already has this file's own transient/structural handling and isn't
// touched here.
const WORKDAY_MAINTENANCE_MARKER = 'community.workday.com/maintenance-page';
const WORKDAY_OUTAGE_REDIRECT_RE = /^https:\/\/[a-z0-9.-]+\.myworkday\.com\/wday\/drs\/outage(?:[/?]|$)/i;
const CONFIRMED_DEAD_API_STATUSES = new Set([422, 401, 403]);

/**
 * A page-0 CXS failure with one of these statuses is worth the one extra
 * careers-page fetch to check for Workday's own dead-board signals. Errors
 * are swallowed here (a failed probe proves nothing) — the caller rethrows
 * the original error either way, this only decides whether to relabel it as
 * a synthetic 404 so dead-boards.mjs's existing 404 path (shared with every
 * other provider) picks it up.
 */
async function confirmDeadViaCareersPage(ep, ctx) {
  try {
    const body = await ctx.fetchText(ep.jobBase, {
      redirect: 'manual',
      headers: { 'user-agent': BROWSER_LIKE_USER_AGENT, 'accept-language': 'en-US,en;q=0.9' },
    });
    // Every confirmed case so far reaches the marker through the catch below
    // (a non-2xx status) — this only guards the shape where a tenant serves
    // it on a 200 instead. Safe to check unconditionally: a known-live tenant
    // (tempus, 2026-09) does NOT carry this string on its 200 response, unlike
    // the outage-page URL, which is boilerplate present on every Workday page
    // regardless of health and is deliberately never checked on a 200 body.
    return typeof body === 'string' && body.includes(WORKDAY_MAINTENANCE_MARKER);
  } catch (err) {
    if (err.status >= 300 && err.status < 400) return WORKDAY_OUTAGE_REDIRECT_RE.test(err.location || '');
    return typeof err.body === 'string' && err.body.includes(WORKDAY_MAINTENANCE_MARKER);
  }
}

// ── Facet split ───────────────────────────────────────────────────
//
// Workday's CXS backend refuses to paginate past offset 2000 on some tenants,
// and reports `total` as exactly 2000 while doing it (dickssportinggoods: says
// 2000, its own facet counts add up to ~8,400, the public site lists 7,120+).
// Offsets 2000 and 4000 then return the same postings as offset 0, so raising
// `max_pages` buys duplicates, not coverage.
//
// The facet counts in the same response are not clamped, which gives both the
// detector and the way out: re-issue the query once per facet value, so a slice
// that fits under the ceiling paginates honestly.
//
// This recovers coverage; it does not guarantee completeness. Real boards are
// skewed — dickssportinggoods puts 6,564 of its 8,423 postings in one jobFamily
// value, and *inside that slice* every other facet is skewed the same way
// (Brand 6562/6564, timeType 6483/6499), so the dominant mass never splits
// below the ceiling. The split is therefore strictly additive on top of the
// unfaceted crawl, and a board it could not finish keeps the workdayTruncated
// tag rather than being reported as complete.

/**
 * Sum one facet's value counts; null when none of its values carry a count.
 *
 * Reads a facet's own `values` only. Nested children are deliberately not
 * summed — see the trap documented on `chooseSplitFacet()` (#3875).
 */
function facetCoverage(facet) {
  const values = Array.isArray(facet?.values) ? facet.values : [];
  let sum = 0;
  let counted = 0;
  for (const v of values) {
    if (!Number.isInteger(v?.count) || v.count < 0) continue;
    sum += v.count;
    counted++;
  }
  return counted > 0 ? sum : null;
}

/** Median of the non-zero facet coverages, skipping `skip`; null when none. */
function medianFacetCoverage(facets, skip = new Set()) {
  const coverages = [];
  for (const facet of Array.isArray(facets) ? facets : []) {
    if (skip.has(facet?.facetParameter)) continue;
    const coverage = facetCoverage(facet);
    if (coverage !== null && coverage > 0) coverages.push(coverage);
  }
  if (coverages.length === 0) return null;
  coverages.sort((a, b) => a - b);
  const mid = Math.floor(coverages.length / 2);
  return coverages.length % 2 ? coverages[mid] : (coverages[mid - 1] + coverages[mid]) / 2;
}

/**
 * True when some facet's value counts add up to the response's own `total`
 * within 1%, so that facet partitions the board and `total` is honest. Always
 * false at the offset ceiling, where `total` may be the clamp itself.
 *
 * Taking the largest facet as the true board size (trueTotalFromFacets) reads
 * a multi-valued facet as a clamp: greystar|wd1|external (2026-12-06) reports
 * total 1371 and its jobFamily facet sums to exactly 1371, but its Skills facet
 * counts each posting once per skill and sums to 10,664. That made an honest
 * board look offset-clamped and cost it 60 slice queries.
 *
 * Exported for the test suite.
 */
export function facetAccountsForTotal(total, facets, { exclude = [] } = {}) {
  if (typeof total !== 'number' || total <= 0) return false;
  const skip = new Set(exclude);
  // At the ceiling no match is proof, not even an exact one: a facet that some
  // postings carry no value for can sum to 2,000 on a 2,700-posting board.
  // Leave the verdict to the largest facet (trueTotalFromFacets).
  if (total >= WORKDAY_OFFSET_CEILING) return false;
  const tolerance = Math.max(1, Math.round(total * 0.01));
  for (const facet of Array.isArray(facets) ? facets : []) {
    if (skip.has(facet?.facetParameter)) continue;
    const coverage = facetCoverage(facet);
    if (coverage !== null && Math.abs(coverage - total) <= tolerance) return true;
  }
  return false;
}

/**
 * Board size according to the facets, or null when no facet carries counts.
 *
 * Each facet partitions the same board, so any one of them should sum to the
 * true total; they disagree slightly in practice (a posting missing a facet
 * value is absent from that facet's counts), so take the largest — the reading
 * that under-reports least. Compared against the response's own `total` by the
 * caller: facets materially higher means `total` is clamped.
 *
 * Exported for the test suite, which pins the DSG numbers.
 */
export function trueTotalFromFacets(facets, { exclude = [] } = {}) {
  const skip = new Set(exclude);
  let best = null;
  for (const facet of Array.isArray(facets) ? facets : []) {
    // Workday counts facets disjunctively: each facet's values are counted
    // with every OTHER applied filter but not its own, so a multi-select UI can
    // show the alternatives (Algolia "disjunctive faceting"; Elasticsearch
    // `post_filter`). An applied facet's counts therefore describe the board
    // WITHOUT that filter, not this slice. Nvidia, 2026-11-07: slice
    // jobFamilyGroup=X & workerSubType=Regular reported total 1594 while its
    // own jobFamilyGroup facet summed to 2308 (the whole Regular board), which
    // read as an offset clamp on a slice that was already complete.
    if (skip.has(facet?.facetParameter)) continue;
    const coverage = facetCoverage(facet);
    if (coverage === null) continue;
    if (best === null || coverage > best) best = coverage;
  }
  return best;
}

/**
 * Pick the facet to split a clamped board on, or null when none can.
 *
 * Chooses the facet with the smallest largest-slice, since that slice is the
 * one at risk of still being clamped and needing another split. Facets whose
 * values lack an `id` are unusable as a filter (live tenants ship id-less group
 * headers like `locationMainGroup`), and a facet with fewer than two usable
 * values is not a partition at all — applying it just re-fetches the same board
 * under a filter, which turns the split into a spin.
 *
 * `exclude` carries the facet parameters already applied further up the split,
 * without which re-splitting a slice would keep re-deriving the same partition.
 *
 * Descending into those id-less headers' nested children looks like a free
 * improvement — more values, a finer partition — and is a trap. On
 * dickssportinggoods|wd1|dsg (measured 2026-08-28) `locationMainGroup` carries
 * 2 group parents whose 938 nested children sum to 16,732 against a board of
 * ~8,366: almost exactly 2.00x, because a requisition open in several locations
 * is counted once per location. Every other counted facet on that board agrees
 * within 0.9% and errs downward. Since `trueTotalFromFacets()` takes the
 * maximum, recursing would double the true total, make every healthy board
 * compare its honest `total` against it and read as offset-clamped, and hand
 * `workdayTruncated` to boards that were complete — a silent failure that looks
 * like success. The `id` filter below is what keeps that shut; it is
 * load-bearing, not tidiness. See #3875; pinned by the nested-shape fixture in
 * tests/providers/workday-facet-split.test.mjs.
 *
 * Exported for the test suite.
 */
function normalizedHintValues(values) {
  return (Array.isArray(values) ? values : [])
    .filter((value) => typeof value === 'string' && value.trim())
    .map((value) => value.trim().toLowerCase());
}

function facetLooksLikeLocation(facet) {
  const identity = `${facet?.facetParameter || ''} ${facet?.descriptor || ''}`.toLowerCase();
  return /location|country|region|state|province|city|remote|geography|geo/.test(identity);
}

function locationValueScore(value, hints) {
  const text = String(value?.descriptor || '').trim().toLowerCase();
  if (!text) return -1;
  const alwaysAllow = normalizedHintValues(hints?.always_allow);
  const allow = normalizedHintValues([...(hints?.allow || []), ...(hints?.positive || [])]);
  const block = normalizedHintValues([...(hints?.block || []), ...(hints?.block_hard || [])]);
  if (block.some((term) => text.includes(term)) && !alwaysAllow.some((term) => text.includes(term))) return -1;
  if (alwaysAllow.some((term) => text.includes(term))) return 3;
  if (allow.some((term) => text.includes(term))) return 2;
  return 0;
}

/**
 * Pick a facet to split a clamped board on, preferring user-configured
 * locations when the caller supplies location_filter hints. A matching
 * location value may be the only useful slice (for example, Toronto among
 * dozens of US cities), so the location-aware path may return one value while
 * the generic fallback retains the historical two-value partition rule.
 */
export function chooseSplitFacet(facets, { exclude = [], locationHints } = {}) {
  const skip = new Set(exclude);
  const candidates = [];
  let best = null;
  const median = medianFacetCoverage(facets, skip);
  for (const facet of Array.isArray(facets) ? facets : []) {
    const facetParameter = facet?.facetParameter;
    if (typeof facetParameter !== 'string' || !facetParameter || skip.has(facetParameter)) continue;
    const values = (Array.isArray(facet.values) ? facet.values : []).filter(
      (v) => typeof v?.id === 'string' && v.id && Number.isInteger(v?.count) && v.count >= 0,
    );
    if (values.length < 2) continue;
    candidates.push({ facet, values });
    // Location hints below may still pick an under-covering location facet on
    // purpose; only the generic choice needs a real partition.
    const coverage = values.reduce((sum, v) => sum + v.count, 0);
    if (median !== null && coverage < Math.min(median, WORKDAY_OFFSET_CEILING) * MIN_SPLIT_FACET_COVERAGE) continue;
    const largest = Math.max(...values.map((v) => v.count));
    // Tie-break on value count: a finer partition leaves less to re-split.
    if (best === null || largest < best.largest || (largest === best.largest && values.length > best.values.length)) {
      best = { facetParameter, values, largest };
    }
  }

  if (locationHints && typeof locationHints === 'object') {
    const locationCandidates = candidates
      .filter(({ facet }) => facetLooksLikeLocation(facet))
      .map(({ facet, values }) => ({
        facetParameter: facet.facetParameter,
        values: values
          .map((value) => ({ value, score: locationValueScore(value, locationHints) }))
          .filter(({ score }) => score > 0)
          .sort((a, b) => b.score - a.score || b.value.count - a.value.count)
          .map(({ value }) => value),
      }))
      .filter(({ values }) => values.length > 0);
    if (locationCandidates.length > 0) {
      locationCandidates.sort((a, b) => b.values.length - a.values.length);
      // locationScoped: the slices deliberately cover only the configured
      // locations, so postings outside them are out of scope by config, not
      // unread. The split's coverage check must not count them as missing.
      return { ...locationCandidates[0], locationScoped: true };
    }
  }

  return best ? { facetParameter: best.facetParameter, values: best.values } : null;
}

/**
 * True once a page's oldest unambiguously-dated posting is past the --since window.
 *
 * Undated postings are invisible here. A page of nothing but undated postings
 * never stops pagination (the `dated.length === 0` guard), but a page that
 * mixes stale dated postings with undated ones does — and the undated ones on
 * later pages are then never fetched, even though scan.mjs's date filters
 * would have accepted them. Exported for test-all.mjs, which pins that
 * behaviour so it can't drift without the docs drifting too.
 */
export function pageIsPastWindow(pageJobs, sinceMs) {
  if (typeof sinceMs !== 'number') return false;
  const dated = pageJobs.map((j) => j.postedAt).filter((v) => typeof v === 'number');
  if (dated.length === 0) return false;
  return Math.min(...dated) < sinceMs - EARLY_STOP_MARGIN_MS;
}

// A careers page: `https://{tenant}.{instance}.myworkdayjobs.com[/{locale}]/{site}`.
const CAREERS_RE = /^https:\/\/([\w-]+)\.(wd[\w-]*)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/?#]+)/;
// The CXS endpoint itself: `https://{host}.{instance}.myworkdayjobs.com/wday/cxs/{tenant}/{site}[/jobs|/job/...]`.
// This is the *resolved* form, not a careers page — it already carries the
// tenant and site in its path. It also passes CAREERS_RE (same host shape),
// where `([^/?#]+)` captures the literal `wday` as the site and yields a
// nonexistent `/wday/cxs/{tenant}/wday/jobs` endpoint: a live board silently
// reports zero jobs and then reads as unreachable (#3498). Matched first so a
// hand-verified CXS `api:` is honored as written instead of corrupting the entry.
const CXS_RE = /^https:\/\/([\w-]+)\.(wd[\w-]*)\.myworkdayjobs\.com\/wday\/cxs\/([\w-]+)\/([^/?#]+)(?:\/jobs)?(?:[/?#]|$)/;
// A myworkdaysite tenant: `https://{instance}.myworkdaysite.com[/{xx-XX}]/recruiting/{tenant}/{site}`.
// Same Workday product, but the tenant lives in the PATH, not the hostname —
// so neither CAREERS_RE nor CXS_RE matches it and every such board silently
// threw "cannot derive CXS endpoint". The optional locale segment is the one
// CAREERS_RE already accepts: a board copied from the browser address bar is
// `/en-US/recruiting/...` (#9544), and liveness-api.mjs reads postings under
// that prefix too.
const SITE_RE = /^https:\/\/([\w-]+)\.myworkdaysite\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?recruiting\/([\w-]+)\/([^/?#]+)/;

// The tenant id the CXS API expects for a tenant read off a hostname. A DNS
// label cannot hold an underscore, so Workday serves a tenant whose id has one
// (osv_chegg, vhr_otsuka, sallie_mae) on a hyphenated host (osv-chegg.wd5...),
// and the CXS path wants the id: /wday/cxs/osv-chegg/... answers HTTP 422,
// /wday/cxs/osv_chegg/... the board (verified live 2026-12-08 on 20 of the 34
// hyphenated hosts in the public directory, the rest throttled or dead; the
// 422 was 29 of a full sweep's 34 unreachable Workday boards). Tenant ids
// never contain a hyphen, so the mapping is total. A CXS URL given as written
// (CXS_RE) already names the id and is not touched.
export function cxsTenantFromHost(hostTenant) {
  return String(hostTenant).replace(/-/g, '_');
}

function makeEndpoint(origin, tenant, site, instance, cxsTenant = tenant) {
  return {
    // The board's id in the employer registry, `<tenant>/<wdN>/<site>`: what a
    // posting's listingIdentity names as its board.
    boardSlug: `${tenant}/${instance}/${site}`,
    api: `${origin}/wday/cxs/${cxsTenant}/${site}/jobs`,
    // externalPath is relative to the site, not the host root — without the
    // site segment the URL 404s.
    jobBase: `${origin}/${site}`,
    // Same externalPath against the CXS host instead of the careers host
    // returns the posting's DETAIL document (GET, no body). That is the only
    // place a multi-location posting's real places exist — see
    // MULTI_LOCATION_PLACEHOLDER_RE.
    cxsBase: `${origin}/wday/cxs/${cxsTenant}/${site}`,
    origin,
  };
}

// myworkdaysite's public posting path is /recruiting/{tenant}/{site}{externalPath},
// unlike myworkdayjobs' /{site}{externalPath} — so jobBase differs even though
// the CXS shape is identical.
function makeSiteEndpoint(host, tenant, site, instance) {
  const origin = `https://${host}`;
  return {
    boardSlug: `${tenant}/${instance}/${site}`,
    api: `${origin}/wday/cxs/${tenant}/${site}/jobs`,
    jobBase: `${origin}/recruiting/${tenant}/${site}`,
    cxsBase: `${origin}/wday/cxs/${tenant}/${site}`,
    origin,
  };
}

function resolveEndpoint(entry) {
  // Try api: first, then careers_url (mirrors greenhouse/ashby), returning the
  // first that matches the Workday tenant pattern. This lets a branded page
  // (e.g. https://www.ptc.com/en/careers) stay as careers_url while the Workday
  // tenant URL is pinned via api: — and, because we fall through on a non-match,
  // a non-Workday api: value doesn't shadow a valid careers_url.
  //
  // Either candidate may be given in either form; whichever matches resolves to
  // the same endpoint, so adding a correct api: never changes what careers_url
  // alone would have produced.
  for (const url of [entry.api, entry.careers_url]) {
    if (typeof url !== 'string' || !url) continue;
    const cxs = url.match(CXS_RE);
    if (cxs) {
      const [, host, instance, tenant, site] = cxs;
      return makeEndpoint(`https://${host}.${instance}.myworkdayjobs.com`, tenant, site, instance);
    }
    const siteMatch = url.match(SITE_RE);
    if (siteMatch) {
      const [, instance, tenant, siteName] = siteMatch;
      return makeSiteEndpoint(`${instance}.myworkdaysite.com`, tenant, siteName, instance);
    }
    const m = url.match(CAREERS_RE);
    if (!m) continue;
    const [, tenant, instance, site] = m;
    return makeEndpoint(`https://${tenant}.${instance}.myworkdayjobs.com`, tenant, site, instance, cxsTenantFromHost(tenant));
  }
  return null;
}

// Workday externalPath is `/job/{Location}/{Title-slug}_{REQ}(-{n})?`. The req token
// is the ANCHORED trailing segment — that anchoring is the whole point.
//
// An earlier version corroborated bulletFields with `externalPath.includes(v)`, which
// is unanchored, and externalPath always embeds the location slug — so bulletFields
// ["Burbank"] against /job/Burbank/Sr-Analyst_10154966 was "corroborated" and returned
// "Burbank" as the requisition id. Two unrelated Burbank reqs then shared an id. The
// check certified exactly the value it was written to exclude.
//
// The token is everything after the FIRST underscore of that segment, the
// boundary workdayDedupKey() uses: Workday title slugs use hyphens, never
// underscores, so an id like "JR_2024_00123" stays whole (taking the LAST
// underscore read it as "00123" while the dedup key read "jr_2024_00123" —
// CodeRabbit, #4076). Hyphens stay in the token too: Walmart posts
// "R-2593225", which an earlier `(?:-\d+)?$` tail cut to "R". Workday's own
// cross-site "-N" repost suffix is stripped by the dedup key's rule. Both
// callers go through reqTokenFromSegment(), so the captured requisitionId and
// the key cannot disagree; the id keeps the ATS's casing, only the key lowercases.
const REQ_TOKEN_CHARS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function reqTokenFromSegment(segment) {
  const underscoreIdx = segment.indexOf('_');
  if (underscoreIdx === -1) return '';
  return stripRepostSuffixKeepCase(segment.slice(underscoreIdx + 1));
}

// Position alone does not identify a req. A segment with no requisition after
// its underscore — `/job/Remote/Data_Scientist` — leaves the word "Scientist",
// and two unrelated postings ending in the same word would share an id and a
// dedup key: the same collision the location slug used to cause, one layer along.
//
// A Workday req id always carries at least one digit (R167982, 10154966, JR113711);
// a title word never does. Validating the token's SHAPE is what separates them, and
// it is why bulletFields corroboration is not needed: the format check is stronger
// than a free-text match against a field with no guaranteed slot. The captured id
// and workdayDedupKey() both go through this check, so neither keys on a word.
const REQ_SHAPE_RE = /\d/;

/** @param {string} segment @returns {string} the validated token, or '' */
function validReqToken(segment) {
  const token = reqTokenFromSegment(segment);
  if (token.length < 3 || !REQ_TOKEN_CHARS_RE.test(token)) return '';
  return REQ_SHAPE_RE.test(token) ? token : '';
}

function reqTokenFromPath(externalPath) {
  if (typeof externalPath !== 'string') return undefined;
  return validReqToken(externalPath.split('/').filter(Boolean).pop() || '') || undefined;
}

// The posting's own id within its site: the requisition token of the last path
// segment, taken by the rule requisitionId uses (after the FIRST underscore) but
// WITH its "-N" suffix, then ":" and the place segment of the path, as the path
// writes it: `/job/<place>/<title>_<token>` -> `<token>:<place>`. One requisition
// open in two places is two postings, as a candidate sees them; two postings of
// one site that still share an id are the collector's to quarantine, not to pick
// between. A path that is not `/job/<place>/<segment>`, or a segment with no
// valid token, gives no identity.
export function workdayPostingId(externalPath) {
  if (typeof externalPath !== 'string') return undefined;
  const parts = externalPath.split('/').filter(Boolean);
  if (parts.length !== 3 || parts[0] !== 'job' || !parts[1]) return undefined;
  const segment = parts[2];
  const underscoreIdx = segment.indexOf('_');
  if (underscoreIdx === -1) return undefined;
  const token = segment.slice(underscoreIdx + 1);
  if (token.length < 3 || !REQ_TOKEN_CHARS_RE.test(token) || !REQ_SHAPE_RE.test(token)) return undefined;
  return `${token}:${parts[1]}`;
}

// bulletFields is deliberately NOT consulted. It is tenant-configurable free text
// (location, job family, req number, …) with no guaranteed slot, so it cannot
// identify a req on its own — and as corroboration it added nothing the anchored
// path match had not already established.
function reqFromWorkday(j) {
  return reqTokenFromPath(j.externalPath);
}

function parsePostedOn(label) {
  if (!label) return undefined;
  if (/posted\s+today/i.test(label)) return Date.now();
  if (/posted\s+yesterday/i.test(label)) return Date.now() - 86_400_000;
  const m = label.match(/posted\s+(\d+)(\+?)\s*day/i);
  if (!m || m[2] === '+') return undefined; // "30+ Days Ago" — unbounded, no usable date
  return Date.now() - Number(m[1]) * 86_400_000;
}

// "Posted 30+ Days Ago" gives no date, but it does give a floor on the age.
// The scan filters use it to drop a posting that is provably older than their
// window, while postedAt stays undefined so no made-up date reaches
// scan-history (#7514).
function minAgeFromPostedOn(label) {
  const m = String(label || '').match(/posted\s+(\d+)\+\s*day/i);
  return m ? Number(m[1]) : undefined;
}

// Workday names a town's catchment "<City> Area" ("Getafe Area", and the slug
// "/job/Santiago-De-Quertaro_Area/…"): the posting is in that town, so the
// suffix is dropped. A region that only ends in "Area" is a region, not a town
// plus a suffix, and stays: "San Francisco Bay Area", "Greater Boston Area",
// "… Metro Area".
const REGION_STEM_RE = /(?:^greater\b|\b(?:bay|metro|metropolitan|capital|tri\s?state|service)$)/i;
const AREA_SEPARATOR_RE = /[\s_-]/;

/**
 * Linear in the input (no backtracking regex over a separator run, which a hostile
 * "City" + 40 000 spaces + "X" location would turn quadratic). A non-string is no place: ''.
 * @param {unknown} text
 * @returns {string}
 */
export function stripAreaSuffix(text) {
  if (typeof text !== 'string') return '';
  const t = text.trim();
  if (t.length < 8 || t.slice(-4).toLowerCase() !== 'area') return text;
  let end = t.length - 4;
  while (end > 0 && AREA_SEPARATOR_RE.test(t[end - 1])) end--;
  const stem = t.slice(0, end).trim();
  if (end === t.length - 4 || stem.length < 3 || /[\r\n]/.test(stem)) return text;
  // Underscore and hyphen slugs name regions the same way ("Greater_Boston_Area").
  if (REGION_STEM_RE.test(stem.replace(/[_-]+/g, ' '))) return text;
  return stem;
}

// Workday URL path encodes location as /job/{Location-Slug}/{title-slug}.
// Use it as fallback when locationsText is absent (common on some tenants).
function locationFromPath(externalPath) {
  const m = String(externalPath || '').match(/\/job\/([^/]+)\//);
  if (!m) return '';
  let segment;
  try { segment = decodeURIComponent(m[1]); } catch { segment = m[1]; }
  return stripAreaSuffix(segment).replace(/[-_]/g, ' ');
}

// A Workday tenant can publish the same requisition under several sites
// (careers page, Indeed feed, Glassdoor feed, ...) — same tenant/instance
// host, different `site` path segment, so normalizeUrlForDedup's per-URL
// comparison never recognizes them as the same posting (#3439). The
// requisition ID is the authoritative identifier, and it's the last
// underscore-delimited segment of the URL's last path component: Workday's
// own title slug uses HYPHENS for spaces ("Staff-Engineer"), never
// underscores, so the FIRST underscore in that segment is always the
// title/requisition-ID boundary — everything after it is the requisition ID
// even when the ID itself contains further underscores (e.g. "JR_2024_00123").
//
// Scoped by hostname, not just the tenant subdomain: hostname already
// encodes both tenant AND instance (tenant.instance.myworkdayjobs.com), and
// two different tenants/instances coincidentally sharing a requisition ID
// string must never collapse to the same key.
//
// Workday appends its own `-2` / `-3` disambiguator to the requisition tail
// when the SAME requisition is the one being republished on a second or
// third site (credit: ronanime-arch, PR #3446 — measured live, one
// requisition filled 3 of 7 results in a sweep). Left un-stripped, that
// disambiguator defeats the entire point of this function: the three sites'
// URLs would each key to a different requisition ID and never collapse.
/**
 * Lowercase a raw requisition token and drop Workday's cross-site repost
 * disambiguator, a trailing `-N`. The suffix is a disambiguator only when two
 * things hold (credit: ronanime-arch, PR #3446):
 *   - N is one or two digits. This is what keeps Walmart's "R-2593225" whole:
 *     a seven-digit tail never splits, so the base check never runs.
 *   - What precedes it is requisition-ID-shaped on its own: a digit, then 2+
 *     trailing digits, underscores allowed. This is what keeps a short "R-25"
 *     whole — its base "r" has no digit.
 *
 * A hyphenated base ("req-271559-1", "jr-017459-2") is admitted too (#3882),
 * but only with a single-digit 1-9 counter, the only values Workday was seen
 * to emit. A tenant numbering its own IDs "req-2026-01".."-12" must not start
 * folding into one key: "-01".."-09" are zero-padded and "-10".."-12" are two
 * digits, so all twelve stay distinct. An unpadded "req-2026-1".."-9" sibling
 * set cannot be told apart from a republish by the ID string alone and does
 * fold — an accepted limitation, see #3882. Bases without a hyphen keep
 * exactly the rule they had, so no key they produced before moves (scan
 * history is re-keyed through workdayDedupKey).
 *
 * Shared with scan.mjs's `requisitionIdForDedup` so that a tracker note which
 * copied the URL tail (`req JR25919-1`) and the URL itself name the same
 * requisition: without one rule for both, the note read as `259191` while the
 * URL read as `25919`, and the already-applied posting was re-queued as a new
 * requisition (PR #4267 review).
 *
 * @param {unknown} raw - Token as found after the URL's `_` or a note's label.
 * @returns {string} Lowercased requisition ID ('' when `raw` is empty).
 */
export function stripWorkdayRepostSuffix(raw) {
  const token = raw == null ? '' : String(raw).toLowerCase();
  return stripRepostSuffixKeepCase(token);
}

// The same rule without the lowercasing, for the captured requisitionId,
// which keeps the ATS's own casing ("R-2593225"). Only the
// dedup key is lowercased.
function stripRepostSuffixKeepCase(token) {
  const m = token.match(/^(.*?)-(\d{1,2})$/);
  if (!m) return token;
  const base = m[1];
  // Case-insensitive: the captured requisitionId keeps the ATS's casing
  // ("R-2593225-1"), so a lowercase-only class would leave its suffix on and
  // the id would disagree with the base posting's (CodeRabbit, #4076). The
  // dedup key arrives lowercased already, so /i changes nothing for it.
  const isDisambiguator = base.includes('-')
    ? /^[a-z-]*\d[a-z0-9_-]*\d{2,}$/i.test(base) && /^[1-9]$/.test(m[2])
    : /^[a-z]*\d[a-z0-9_]*\d{2,}$/i.test(base);
  return isDisambiguator ? base : token;
}

/**
 * Whether a URL points at a Workday-hosted posting.
 *
 * @param {unknown} url
 * @returns {boolean|null} `true`/`false` for a parseable URL, `null` when
 *   `url` is absent or unparseable (no evidence either way).
 */
export function isWorkdayJobUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return /\.myworkday(jobs|site)\.com$/.test(parsed.hostname.toLowerCase());
}

export function workdayDedupKey(job) {
  // Non-Workday URLs must fall back to normalized-URL dedup, not produce a
  // bogus workday: key just because their last path segment happens to
  // contain an underscore (e.g. a Lever/Greenhouse job whose slug does) —
  // reported by CodeRabbit against this exact function.
  if (!isWorkdayJobUrl(job?.url)) return null;
  const parsed = new URL(job.url);
  const segments = parsed.pathname.split('/').filter(Boolean);
  const lastSegment = segments[segments.length - 1];
  if (!lastSegment) return null;
  // Same validated token as the captured requisitionId; only the key is
  // lowercased. No requisition-shaped token (no underscore, or only a title
  // word after it) means nothing to key on, and URL dedup takes over.
  const reqId = validReqToken(lastSegment).toLowerCase();
  if (!reqId) return null;
  let scope = parsed.hostname.toLowerCase();
  // One myworkdaysite.com host serves many tenants (/recruiting/{tenant}/{site}):
  // scope by the path tenant but not {site}, so one tenant's cross-site reposts
  // still collapse. Colon-free: scan.mjs reads the ID after the second colon.
  if (scope.endsWith('.myworkdaysite.com')) {
    const tenant = parsed.pathname.match(/^\/recruiting\/([\w-]+)\//)?.[1];
    if (!tenant) return null;
    scope += `/recruiting/${tenant.toLowerCase()}`;
  }
  return `workday:${scope}:${reqId}`;
}

// Workday's LIST endpoint answers a posting attached to more than one location
// with a COUNT where every other posting carries a place: `"53 Locations"`. It
// is not a location, and `buildLocationFilter` matches locations by
// case-insensitive substring, so the string contributes nothing to any tier —
// the posting is then judged on `locationHintFromUrl` alone, which carries only
// the posting's PRIMARY location (`/job/USA---Sunnyvale-CA/…`). A role open in
// Sunnyvale AND Austin is therefore invisible to an `allow: [austin]` config
// (#3860).
//
// Measured live on three tenants (60 page-0/1/2 postings each, 2026-09-07):
// placeholders are 53 of 291 postings — crowdstrike 23, nvidia 29, cvshealth 1
// — so this is an ordinary case, not an edge one. Against `allow:
// [united states, usa, remote]`, 23 of those 53 were rejected while a real
// location would have passed; against `allow: [austin, new york]`, 17.
//
// Anchored, and `Locations?` singular-tolerant: it must not fire on a real
// place that merely contains a digit and the word ("100 Locations Plaza").
const MULTI_LOCATION_PLACEHOLDER_RE = /^\s*\d+\s+locations?\s*$/i;
// The " · Remote" withFullyRemote appends. Both the placeholder check and the
// detail enrichment read it with this one pattern so they agree on spacing.
const REMOTE_SUFFIX_RE = /\s*·\s*remote\s*$/i;

/**
 * True when a Workday list location is the count-placeholder rather than a place.
 * Exported for tests/providers/workday-multi-location.test.mjs, which pins the boundary cases.
 *
 * @param {unknown} location - `locationsText` as the list endpoint returned it.
 * @returns {boolean}
 */
export function isMultiLocationPlaceholder(location) {
  if (typeof location !== 'string') return false;
  // A fully-remote count is still a count. The marker is appended before this
  // check; leave it on and the detail GET never runs.
  const bare = location.replace(REMOTE_SUFFIX_RE, '');
  return MULTI_LOCATION_PLACEHOLDER_RE.test(bare);
}

/** Keep the list endpoint's "Fully Remote" on the location string.
 *  Partially Remote is hybrid and stays the city. A place that already says
 *  remote is not doubled.
 *  @param {string} location
 *  @param {unknown} remoteType */
function withFullyRemote(location, remoteType) {
  const fully = typeof remoteType === 'string' && remoteType.trim().toLowerCase() === 'fully remote';
  if (!fully || /remote/i.test(location)) return location;
  return location ? `${location} · Remote` : 'Remote';
}

// How many detail GETs one entry may spend to resolve placeholders — every
// request the tenant sees, retries included, not one per posting. The
// enrichment is one extra GET per placeholder posting, and nvidia ran 29
// placeholders in 60 postings — a 2,000-posting tenant at that rate would add
// ~1,000 requests, which is a different kind of scan than the one the caller
// asked for. The cap bounds that; it is deliberately loud rather than silent
// (see the console.error below), because a silent cap reads as "all locations
// resolved" when it isn't.
const MAX_DETAIL_REQUESTS = 200;

/**
 * The real places behind a multi-location placeholder, from the detail document.
 *
 * Measured on cvshealth/crowdstrike/nvidia (7 of 7 probes, then 53 of 53):
 * `jobPostingInfo.location` holds the primary place and
 * `jobPostingInfo.additionalLocations` the rest, and
 * `1 + additionalLocations.length` equals the number the placeholder announced
 * every single time. `jobPostingInfo.locationsText` does not exist at this
 * level, so there is nothing else to read.
 *
 * Joined with `' · '` — the separator greenhouse/ashby/eightfold/gem/ibm/
 * echojobs already use for exactly this, and the one
 * `normalizeLocationForDedup` (scan.mjs) splits back into a sorted SET, so the
 * order Workday happens to return does not reach a dedupe key.
 *
 * @param {unknown} detail - Parsed detail document.
 * @returns {string} `' · '`-joined places, or '' when the document has none.
 */
export function locationsFromDetail(detail) {
  const info = detail?.jobPostingInfo;
  if (!info || typeof info !== 'object') return '';
  const extra = Array.isArray(info.additionalLocations) ? info.additionalLocations : [];
  const places = [info.location, ...extra]
    .filter((p) => typeof p === 'string' && p.trim() !== '')
    .map((p) => stripAreaSuffix(p.trim()));
  // Deduped: a tenant that repeats the primary place inside additionalLocations
  // would otherwise ship it twice into a user-visible field.
  return [...new Set(places)].join(' · ');
}

/**
 * The posting's real publication date, from the detail document.
 *
 * The list endpoint offers only `postedOn`, relative prose that `parsePostedOn`
 * turns into a coarse timestamp and that tops out at an unbounded "30+ Days
 * Ago" (→ `undefined`). The detail document carries `jobPostingInfo.startDate`,
 * an absolute date — so a posting we already paid a GET for can be dated
 * exactly instead of approximately.
 *
 * Deliberately stricter than `Date.parse` alone: `Date.parse` falls back to an
 * implementation-defined parse for anything non-ISO, so a tenant emitting some
 * other date format could yield a plausible-looking timestamp on one Node build
 * and NaN on another. Measured on cvshealth/crowdstrike/nvidia, 11 of 11 detail
 * documents returned a bare `YYYY-MM-DD` and none carried a time — but 11 is a
 * small sample and three further tenants could not be measured (their list
 * endpoint answers HTTP 422), so anything that is not an ISO-8601 date is left
 * alone rather than guessed at. `postedAt` then keeps its `parsePostedOn`
 * value, which is the pre-existing behaviour.
 *
 * Note the granularity change this implies for a posting whose `postedOn` said
 * "Posted Today": `Date.now()` becomes that day's UTC midnight, i.e. slightly
 * EARLIER. That cannot cost a posting its place in a `--since` window —
 * `resolveEffectiveAfter` truncates the cutoff to a date and
 * `buildPostedDateFilter` parses it as UTC midnight too (scan.mjs), so both
 * sides of the comparison are day-aligned.
 *
 * A second direction applies to the "Posted 30+ Days Ago" bucket.
 * `parsePostedOn` returns `undefined` for that label, so without enrichment the
 * posting carries no `postedAt`, only `minAgeDays: 30`, and passes any window
 * of 30 days or more ("don't penalize missing data"). Once `startDate` provides the real date, the
 * posting is accurately dated and a `max_posting_age_days: 30` window can now
 * legitimately exclude it. The "undated passes" rule is a fallback for
 * ignorance, not a policy of inclusion; once the real date is in hand the filter
 * decision is correct, not stricter.
 *
 * @param {unknown} detail - Parsed detail document.
 * @returns {number|undefined} Epoch ms, or undefined when there is no usable date.
 */
export function postedAtFromDetail(detail) {
  const raw = detail?.jobPostingInfo?.startDate;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  // `YYYY-MM-DD`, or a time form that states its offset (`Z` / `±HH:MM`).
  //
  // The offset is REQUIRED once a time is present, and that is the whole point
  // of this branch: Date.parse resolves a date-only string as UTC, and a
  // date-time carrying Z or an offset as that offset, but a date-time WITHOUT
  // one as the local time of whatever machine is scanning (ECMAScript
  // §21.4.3.2). Measured: `2026-09-04T08:30:00` is 08:30Z on a UTC box, 12:30Z
  // in America/New_York and 2026-09-**03**T23:30Z in Asia/Tokyo — the day
  // itself moves. Since `--since` is compared day-against-day, that would make
  // the same posting eligible on one machine and not on another. Such a string
  // does not say which day it means, so it is left unparsed and `postedAt`
  // keeps its `parsePostedOn` value.
  const shape = /^(\d{4})-(\d{2})-(\d{2})(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2}))?$/.exec(trimmed);
  if (!shape) return undefined;
  // The shape above still admits a date that does not exist, and `Date.parse`
  // does NOT reject those — it rolls them over (`2026-02-30` parses as
  // 2026-03-02; measured on this Node, not assumed). A silently shifted date is
  // worse than no date, so the calendar is checked on the Y-M-D components
  // themselves. Doing it on the components rather than on the parsed timestamp
  // keeps a legitimate offset form like `...T23:00:00-05:00`, whose UTC day is
  // the NEXT one, from being thrown away as a rollover.
  const [, y, m, d] = shape;
  const asUtc = new Date(0);
  // setUTCFullYear, not Date.UTC: Date.UTC maps a year of 0..99 onto 19xx, so
  // Date.UTC(26, ...) is 1926 and the equality check below would reject the
  // perfectly real date `0026-05-05`. Irrelevant to any live job posting, but
  // this reads as a general ISO-8601 check and should not lie about one.
  asUtc.setUTCFullYear(Number(y), Number(m) - 1, Number(d));
  if (asUtc.getUTCFullYear() !== Number(y) || asUtc.getUTCMonth() !== Number(m) - 1 || asUtc.getUTCDate() !== Number(d)) {
    return undefined;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : undefined;
}

/** `{ listingIdentity }` for a posting with a site and a valid posting id, else nothing. */
function listingIdentityOf(ep, externalPath) {
  const postingId = workdayPostingId(externalPath);
  if (!ep?.boardSlug || !postingId) return {};
  return { listingIdentity: { ats_provider: 'workday', board_slug: ep.boardSlug, posting_id: postingId } };
}

// The CXS search endpoint rolls up any multi-location requisition into a bare
// count string ("6 Locations", "2 locations") instead of naming the cities —
// observed live on a multi-state bank tenant, whose detail page lists cities
// in four states but whose search result reports only "6 Locations". A location
// this shape can never match a city/state/country keyword in location_filter,
// so a role eligible in the wanted city with 5 other offices looks unmatchable. Exported
// so scan.mjs / scan-ats-full.mjs can gate detail-page enrichment on it too.
export function isLocationCountPlaceholder(location) {
  return /^\s*\d+\s+locations?\s*$/i.test(String(location || ''));
}

// A count ("6 Locations") or "Multiple Locations" label names no place, with
// or without the " · Remote" marker. A posting still carrying one after the
// detail attempt has an undecided location, not a rejected one.
export function isUnresolvedMultiLocation(location) {
  const bare = String(location || '').replace(REMOTE_SUFFIX_RE, '');
  return isLocationCountPlaceholder(bare) || /^\s*multiple\s+locations?\s*$/i.test(bare);
}

// The CXS detail endpoint lives at the same /wday/cxs/{tenant}/{site} base as
// the search endpoint, with the job's own externalPath appended
// (externalPath already starts with "/job/..."). Derived from the job's own
// URL (jobBase + externalPath, see parseWorkdayResponse) rather than the
// portal entry, so enrichLocation needs no `entry` argument — matching
// icims.mjs's enrichDate(job, ctx) signature.
const WORKDAY_JOB_URL_RE = /^(https:\/\/([\w-]+)\.wd[\w-]*\.myworkdayjobs\.com)\/([^/]+)(\/job\/[^?#]*)/;
function workdayDetailUrlFromJobUrl(jobUrl) {
  const m = String(jobUrl || '').match(WORKDAY_JOB_URL_RE);
  if (!m) return null;
  const [, origin, tenant, site, path] = m;
  return `${origin}/wday/cxs/${cxsTenantFromHost(tenant)}/${site}${path}`;
}

export function parseWorkdayResponse(json, entry) {
  const ep = resolveEndpoint(entry);
  const jobBase = ep?.jobBase || '';
  const postings = Array.isArray(json?.jobPostings) ? json.jobPostings : [];
  const jobs = [];
  for (const j of postings) {
    if (j == null || typeof j !== 'object') continue;
    const title = typeof j.title === 'string' ? j.title.trim() : '';
    if (typeof j.externalPath !== 'string' || !j.externalPath || !title) continue;
    const minAgeDays = minAgeFromPostedOn(j.postedOn);
    jobs.push({
      title,
      url: jobBase + j.externalPath,
      company: entry.name,
      // The req token, NOT the whole externalPath. externalPath embeds the title
      // slug, so it changes on exactly the title drift this capture exists to survive
      // (Adobe: "Associate--Corporate-Strategy_R167982" -> "Sr-Associate--…_R167982-1"
      // — the path moved, R167982 did not). Abstain when no token is recoverable
      // rather than emitting an unstable key.
      //
      // No externalId: the list API exposes no posting id, and this token is a
      // REQUISITION — every site a req is cross-posted to carries the same one
      // (the "-1"/"-2" suffix stripped above), so it cannot be the per-posting key
      // externalId promises (CodeRabbit, #4297).
      requisitionId: reqFromWorkday(j),
      ...(listingIdentityOf(ep, j.externalPath)),
      location: withFullyRemote(stripAreaSuffix(j.locationsText) || locationFromPath(j.externalPath), j.remoteType),
      postedAt: parsePostedOn(j.postedOn),
      ...(minAgeDays !== undefined && { minAgeDays }),
    });
  }
  return jobs;
}

/**
 * Normalize an entry's `keywords` list into the search terms Workday should
 * send as CXS `searchText`.
 *
 * @param {unknown} values
 * @returns {string[]}
 */
export function normalizeWorkdaySearchTerms(values) {
  if (!Array.isArray(values)) return [];
  const terms = [];
  const seen = new Set();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const term = value.trim();
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms;
}

/**
 * Resolve the search terms an entry opts into. Empty means the whole-board
 * blind pagination path.
 *
 * @param {{ keywords?: unknown }} entry
 * @returns {string[]}
 */
export function resolveWorkdaySearchTerms(entry) {
  return normalizeWorkdaySearchTerms(entry?.keywords);
}

/** @type {Provider} */
export default {
  id: 'workday',

  // Sorted newest-first; fetch() honors ctx.isKnownPosting and sets jobs.boardRead.
  incremental: true,

  detect(entry) {
    const ep = resolveEndpoint(entry);
    return ep ? { url: ep.api } : null;
  },

  dedupKey: workdayDedupKey,

  /**
   * Fetch all job postings for a Workday-backed entry, paginating through
   * the tenant's CXS API.
   *
   * Some tenants front their CXS API with Cloudflare bot management (seen
   * live: geico) that 500s requests missing ordinary browser headers — the
   * default UA/accept-language-less request trips it even over plain HTTPS
   * with no other red flags. A real Chrome UA + accept-language + matching
   * origin/referer clears it without needing per-tenant config (same fix
   * as providers/glints.mjs's firewall).
   *
   * @param {{ name?: string, api?: string, careers_url?: string, max_pages?: number, keywords?: string[] }} entry
   * @param {{ fetchJson: (url: string, opts?: object) => Promise<any>, sinceMs?: number, maxPages?: number, syntheticEntries?: boolean }} ctx
   * @returns {Promise<Array<{title: string, url: string, company: string, location: string, postedAt?: number}>>}
   */
  async fetch(entry, ctx) {
    const ep = resolveEndpoint(entry);
    if (!ep) throw new Error(`workday: cannot derive CXS endpoint for ${entry.name}`);

    const postOpts = {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': BROWSER_LIKE_USER_AGENT,
        'accept-language': 'en-US,en;q=0.9',
        origin: ep.origin,
        referer: `${ep.jobBase}/`,
      },
    };
    const makeBody = (offset, appliedFacets, searchText) => JSON.stringify({ limit: PAGE_SIZE, offset, searchText, appliedFacets });
    const sinceMs = typeof ctx?.sinceMs === 'number' ? ctx.sinceMs : null;
    // A health probe (verify-portals / discover-ats set `ctx.maxPages: 1`)
    // only asks whether the board answers: paginate() reads that one page and
    // stops silently, and everything below that would spend more requests
    // (keywords, the incremental stop, the facet split, detail GETs) is off.
    const probe = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;

    // Incremental read (lib/incremental-read.mjs). Postings come newest-first,
    // so once a whole page is postings an earlier whole read covered, every
    // later page is older still and was covered too: stop there. The stable posting
    // id decides (workdayDedupKey via ctx.isKnownPosting), never the "Posted N
    // Days Ago" label, which jitters and stops at "30+". The caller passes the
    // predicate only when the stop is proven safe; without it, read in full.
    const isKnownPosting = !probe && typeof ctx?.isKnownPosting === 'function'
      ? ctx.isKnownPosting
      : null;
    const pageAllKnown = (pageJobs) => isKnownPosting !== null && pageJobs.length > 0
      && pageJobs.every((job) => isKnownPosting(job));
    let anyKnownStop = false;

    // A probe asks only whether the board answers; never fan it out across
    // keywords. An entry with no `keywords` keeps the whole-board blind walk.
    const terms = !probe ? resolveWorkdaySearchTerms(entry) : [];
    const searchText = terms.length === 1 ? terms[0] : '';
    const useSplitPath = terms.length <= 1;
    const queryLabel = terms.length === 1 ? `keyword "${terms[0]}" ` : '';

    // Set when the time budget stopped the posting list before it was complete.
    let budgetExhausted = false;

    // See WORKDAY_SOFT_BUDGET_MS. A probe asks for one page and never needs it.
    const startedAt = Date.now();
    const deadlineAt = startedAt + WORKDAY_SOFT_BUDGET_MS;
    // Retries stop at the soft deadline too: a 429 ladder started at 239s could
    // otherwise wait out its backoffs past the watchdog.
    const pagePolicy = !probe ? { ...RETRY_POLICY, deadlineAt } : RETRY_POLICY;
    let timeBudgetHit = false;
    const overTimeBudget = () => {
      if (probe) return false;
      if (!timeBudgetHit && Date.now() - startedAt >= WORKDAY_SOFT_BUDGET_MS) timeBudgetHit = true;
      return timeBudgetHit;
    };
    // The board watchdog (scan-ats-full.mjs boardScope) aborts the scope when
    // the board runs out of time. Every request issued after that rejects at
    // once, so a loop that only `continue`s past a failed request logs one
    // "This operation was aborted" line per remaining slice or detail GET and
    // returns a board the caller has already discarded. Loops check this and
    // stop, and the board says so once.
    let abortLogged = false;
    const boardAborted = () => {
      if (currentAbortSignal()?.aborted !== true) return false;
      if (!abortLogged) {
        abortLogged = true;
        console.error(`⚠️  workday: ${entry.name} stopped: the scan cancelled this board (time limit or shutdown)`);
      }
      return true;
    };

    /**
     * True when this query hit the CXS offset clamp and can only be finished by
     * splitting it. The tell is the reported total sitting at (or under) the
     * ceiling while the facet counts — which are not clamped — describe a
     * bigger board. A probe (ctx.maxPages) never splits: it asked for one page.
     */
    const isClamped = (total, facets, appliedFacets = {}) => {
      if (probe) return false;
      if (total === null || total > WORKDAY_OFFSET_CEILING) return false;
      const exclude = Object.keys(appliedFacets || {});
      if (facetAccountsForTotal(total, facets, { exclude })) return false;
      const trueTotal = trueTotalFromFacets(facets, { exclude });
      return trueTotal !== null && trueTotal > WORKDAY_OFFSET_CEILING;
    };

    /**
     * One paginated pass over a single query — the whole board when
     * `appliedFacets` is empty, otherwise one slice of it.
     *
     * Returns the facets alongside the jobs because the caller needs them to
     * decide whether this query was clamped and, if so, what to split it on.
     *
     * A board read in several queries samples `max_jobs` once: `walkEntry` is
     * the entry with what is left of it (entryForNextWalk), and `isKept` names
     * the postings an earlier query already kept, so they do not use it up.
     */
    const runQuery = async (appliedFacets, searchText = '', label = '', { walkEntry = entry, isKept = () => false } = {}) => {
      // Page 0's total and facets: the caller decides from them whether this
      // query hit the offset clamp and, if so, what to split it on.
      let total = null;
      let facets = [];

      // One page of the walk. providers/_paginate.mjs ends it on the board's
      // own proof: an empty page, a short page (`next: null`), or a page of
      // postings already read — which on Workday is the offset clamp. The
      // board's reported `total` is never an end: Workday clamps it at the
      // offset ceiling and some tenants overstate it.
      //
      // Sequential, not concurrent (mirrors providers/4dayweek.mjs,
      // thehub.mjs, arbeitnow.mjs, jibeapply.mjs) — a single tenant's API has
      // no reason to receive a burst of parallel requests, and a mid-run
      // failure keeps whatever pages were already gathered (paginate() keeps
      // a later-page failure as a partial read). paginate() spaces the pages
      // (delayMs below).
      const fetchPage = async (offset, index) => {
        if (index > 0) {
          // The time budget and the board watchdog stop a walk between pages;
          // tagged so the stop is classified below, not reported as a fetch error.
          if (overTimeBudget()) throw Object.assign(new Error('workday: soft time budget spent'), { budget: true });
          if (boardAborted()) throw Object.assign(new Error('workday: board cancelled'), { aborted: true });
        }
        let json;
        try {
          json = await wdFetchJson(ctx, ep.api, { ...postOpts, body: makeBody(offset, appliedFacets, searchText) }, pagePolicy);
        } catch (err) {
          if (err && typeof err === 'object') err.pageIndex = index;
          throw err;
        }
        // The rows the backend returned. No jobPostings array is a page that
        // could not be read (a failed page), unless the source states an empty
        // result outright with total 0.
        const raw = Array.isArray(json?.jobPostings) ? json.jobPostings : (json?.total === 0 ? [] : null);
        const pageJobs = parseWorkdayResponse(json, entry);
        const pageTotal = typeof json?.total === 'number' ? json.total : null;
        if (index === 0) {
          total = pageTotal;
          facets = Array.isArray(json?.facets) ? json.facets : [];
        }
        // A documented early end, page by page: postings come newest-first, so
        // a page wholly past --since, or wholly made of postings an earlier
        // whole read covered, ends the walk with everything newer already read.
        let end;
        if (pageIsPastWindow(pageJobs, sinceMs)) end = 'since-bound';
        else if (pageAllKnown(pageJobs)) end = 'seen';
        // Some tenants' CXS responses never include postedOn at all (e.g.
        // adventhealth, on every page). Zero dated postings on page 0,
        // --include-undated off, --since-bounded scan: further pagination is
        // pure waste — every posting from this tenant will be dropped
        // downstream as undated regardless of page count (newest-first sort
        // means if the *freshest* postings lack a date, older ones will too).
        // A "Posted 30+ Days Ago" row under a --since window that reaches past
        // the bucket is dated later from its detail document, so a page of only
        // those rows is not a board with no dates. A multi-location placeholder
        // in that bucket is dated from the detail read made for its location,
        // whatever the window, so it counts too.
        else if (index === 0 && sinceMs !== null && ctx?.includeUndated !== true
          && pageJobs.length > 0 && !pageJobs.some((j) => typeof j.postedAt === 'number'
            || (j.postedAt === undefined && j.minAgeDays !== undefined
              && (isMultiLocationPlaceholder(j.location) || sinceMs < Date.now() - j.minAgeDays * 86_400_000)))) end = 'no-date-skip';
        return {
          // Every row the backend returned, so a row parsing drops still
          // counts as progress (never read as "no new ids").
          rows: raw,
          items: pageJobs.filter((job) => !isKept(job)),
          next: raw && raw.length < PAGE_SIZE ? null : offset + PAGE_SIZE,
          total: pageTotal,
          ...(end ? { end } : {}),
        };
      };

      // A first-page failure throws to the caller (dead-tenant check, slice
      // accounting); a later one keeps the pages already read.
      const walk = await paginate(ctx, walkEntry, {
        start: 0, fetchPage, idOf: (job) => job.url, rowId: (p) => p?.externalPath, delayMs: INTER_PAGE_DELAY_MS,
      });
      const jobs = walk.items;

      // Why pagination stopped — drives which warning (if any) fires, and
      // whether scan-ats-full.mjs should retry the board.
      let stopReason = STOP_REASON.COMPLETE;
      if (walk.error !== undefined) {
        const err = /** @type {any} */ (walk.error);
        if (err?.budget) {
          // Out of time between pages: the posting list is short, a repeat
          // run reaches the same wall.
          timeBudgetHit = true;
          budgetExhausted = true;
        } else {
          stopReason = STOP_REASON.FETCH_ERROR;
          if (err?.aborted || boardAborted()) {
            // the board says so once (boardAborted)
          } else if (err?.deadlineExceeded) {
            timeBudgetHit = true;
            budgetExhausted = true;
          } else {
            const jobsSummary = `${jobs.length}${total !== null ? ` of ${total}` : ''} jobs`;
            const pageNo = (Number.isInteger(err?.pageIndex) ? err.pageIndex : walk.pages) + 1;
            const ofPages = total !== null ? ` of ${Math.max(pageNo, Math.ceil(total / PAGE_SIZE))}` : '';
            // err.attempts (set by fetchJsonWithRetry) is the actual request count —
            // a non-retryable error can end the loop after just one attempt, well
            // short of RETRY_POLICY.retries + 1.
            const attempts = err?.attempts ?? RETRY_POLICY.retries + 1;
            console.error(`⚠️  workday: ${entry.name} ${label}truncated at ${pageNo}${ofPages} pages after ${attempts} attempts (${jobsSummary}): ${err?.message ?? err}`);
          }
        }
      } else if (walk.end === 'deadline') {
        // The board watchdog's deadline is near: the same stop as the soft
        // time budget, the pages read are kept.
        timeBudgetHit = true;
        budgetExhausted = true;
      } else if (walk.end === 'since-bound') stopReason = STOP_REASON.EARLY_STOP;
      else if (walk.end === 'seen') stopReason = STOP_REASON.KNOWN_STOP;
      else if (walk.end === 'no-date-skip') stopReason = STOP_REASON.NO_DATE_SKIP;
      else if (walk.end === 'no-new-ids' || walk.end === 'repeated-page') stopReason = STOP_REASON.WINDOW;
      else if (walk.end === 'entry-limit') stopReason = STOP_REASON.ENTRY_LIMIT;
      else if (walk.end === 'safety-ceiling') stopReason = STOP_REASON.SAFETY_CEILING;
      // 'empty', 'last-page' and 'probe' are COMPLETE.

      // A clamped query is still worth paginating: everything up to the ceiling
      // is real and distinct, and it is the coverage floor the split builds on.
      // Only the pages *past* the ceiling are duplicates, and the first of them
      // ends the walk ('no-new-ids').
      //
      // Postings come newest-first, so a query that early-stopped has already
      // read every posting inside the --since window, all of it below the
      // offset ceiling. Splitting it would re-read the same window once per
      // facet value (circlek, hitachi, fivebelow: 50-100 slices each on a 3-day
      // scan) for nothing the unfaceted crawl did not already return.
      // A known-stop is the same: the new postings sit above the stop page, all
      // read, so a split would only re-read known ones. A no-date-skip board's
      // postings are all dropped downstream anyway.
      const clamped = stopReason !== STOP_REASON.EARLY_STOP && stopReason !== STOP_REASON.KNOWN_STOP
        && stopReason !== STOP_REASON.NO_DATE_SKIP && isClamped(total, facets, appliedFacets);
      if (stopReason === STOP_REASON.KNOWN_STOP) anyKnownStop = true;

      // The partial read this walk leaves, when it is not one the split
      // recovers: the entry's own sample, the helper's ceiling, or an offset
      // window the facets cannot route around.
      /** @type {{ reason: string, fetched: number, total?: number } | null} */
      let cut = null;
      if (stopReason === STOP_REASON.ENTRY_LIMIT || stopReason === STOP_REASON.SAFETY_CEILING) cut = walk.truncated;
      else if (stopReason === STOP_REASON.WINDOW && !clamped) {
        cut = { reason: STOP_REASON.WINDOW, fetched: jobs.length, ...(total !== null ? { total } : {}) };
      }
      return { jobs, total, facets, stopReason, clamped, cut };
    };

    let jobs = [];
    let total = null;
    let stopReason = STOP_REASON.COMPLETE;
    let splitIncomplete = false;
    let splitStructural = false;
    let slicesSpent = 0;
    // Terms actually queried. A single term still walks the split path below,
    // so seed it here; the multi-term branch appends as each query starts.
    let keywordScope = terms.length === 1 ? terms : [];
    let anyKeywordFetchError = false;
    let anyKeywordNoDateSkip = false;
    // Partial reads the facet split does not recover, reported once through
    // reportWalks: the root query's, or every keyword query's.
    /** @type {Array<{ reason: string, fetched: number, total?: number } | null>} */
    const walkCuts = [];
    // A failed read that nothing recovered (the root query's later page, or a
    // facet slice). Beside walkCuts, never in it: a cut is a fixed bound a
    // repeat run reaches again, while a failed read is worth the sequential
    // retry (WORKDAY_TRUNCATED_REASON.TRANSIENT).
    let failedRead = false;

    if (terms.length > 1) {
      // Several keywords: each is its own paginated query, merged on the
      // posting URL. They share the tenant's time budget, so N keywords cannot
      // run past it.
      const seen = new Map();
      for (const term of terms) {
        if (budgetExhausted) break;
        if (overTimeBudget()) {
          budgetExhausted = true;
          break;
        }
        const walkEntry = entryForNextWalk(entry, seen.size);
        if (walkEntry === null) {
          walkCuts.push({ reason: STOP_REASON.ENTRY_LIMIT, fetched: seen.size });
          break;
        }
        let result;
        try {
          result = await runQuery({}, term, `keyword "${term}" `, { walkEntry, isKept: (job) => seen.has(job.url) });
        } catch (err) {
          if (keywordScope.length === 0 && CONFIRMED_DEAD_API_STATUSES.has(err.status)
            && await confirmDeadViaCareersPage(ep, ctx)) {
            const notFound = new Error(`workday: ${entry.name} confirmed dead (maintenance page)`);
            notFound.status = 404;
            throw notFound;
          }
          if (keywordScope.length === 0) throw err;
          if (err?.deadlineExceeded) { timeBudgetHit = true; budgetExhausted = true; break; }
          anyKeywordFetchError = true;
          console.error(`⚠️  workday: ${entry.name} keyword "${term}" failed after ${keywordScope.length} successful keyword(s) — keeping the ${seen.size} jobs collected so far: ${err.message}`);
          break;
        }
        keywordScope.push(term);
        for (const job of result.jobs) {
          if (!seen.has(job.url)) seen.set(job.url, job);
        }
        if (result.stopReason === STOP_REASON.NO_DATE_SKIP) anyKeywordNoDateSkip = true;
        if (result.stopReason === STOP_REASON.FETCH_ERROR) {
          anyKeywordFetchError = true;
          break;
        }
        // A keyword query is never facet-split, so its clamp is a partial read.
        if (result.clamped) {
          console.error(`⚠️  workday: ${entry.name} keyword "${term}" offset-clamped at ${WORKDAY_OFFSET_CEILING} — keyword search returned ${result.jobs.length} jobs; narrow the keyword for full coverage`);
        }
        const cut = result.cut ?? (result.clamped
          ? { reason: STOP_REASON.WINDOW, fetched: result.jobs.length, ...(result.total !== null ? { total: result.total } : {}) }
          : null);
        // One entry per keyword walk (null when read to its end): reportWalks
        // keeps a reported total only for a single walk.
        walkCuts.push(cut);
      }
      jobs = [...seen.values()];
      stopReason = anyKeywordFetchError
        ? STOP_REASON.FETCH_ERROR
        : anyKeywordNoDateSkip
          ? STOP_REASON.NO_DATE_SKIP
          : STOP_REASON.COMPLETE;
    } else {
      // No keyword, or exactly one: the existing whole-board/split path, with
      // searchText='' or the single term.
      let root;
      try {
        root = await runQuery({}, searchText, queryLabel);
      } catch (err) {
        if (CONFIRMED_DEAD_API_STATUSES.has(err.status) && await confirmDeadViaCareersPage(ep, ctx)) {
          const notFound = new Error(`workday: ${entry.name} confirmed dead (maintenance page)`);
          notFound.status = 404;
          throw notFound;
        }
        throw err;
      }
      total = root.total;
      stopReason = root.stopReason;

      // Set when the split ran out of depth, slices, or splittable facets with
      // part of the board still unreached — the difference between "this is the
      // whole board" and "this is as much of it as we could get".
      // Distinguishes the two ways a split can stay incomplete: a fixed bound
      // (slice/depth/facet budget) versus a transient fetch failure. Retrying a
      // structural exhaustion just re-runs the same slices into the same wall —
      // only a transient one is worth scan-ats-full.mjs's sequential retry pass.
      jobs = root.jobs;
      if (root.stopReason === STOP_REASON.FETCH_ERROR) failedRead = true;

      // A root query that already filled the entry's max_jobs leaves nothing to
      // split for: root.cut below reports the sample.
      if (root.clamped && entryForNextWalk(entry, root.jobs.length) !== null) {
        // Slices overlap wherever a posting carries several values of the split
        // facet, and every slice re-includes what the unfaceted page 0 already
        // returned, so the union is deduped on the posting URL (each walk is
        // already deduped within itself by paginate()).
        const seen = new Set();
        const out = [];
        let sampleFull = false;
        const absorb = (pageJobs) => {
          for (const job of pageJobs) {
            if (seen.has(job.url)) continue;
            seen.add(job.url);
            out.push(job);
          }
        };

        /**
         * Absorb one query's jobs and, when it came back clamped, recurse into a
         * facet that partitions it. `applied` accumulates the filters, `excluded`
         * the facet parameters already spent — without which the next level would
         * keep re-deriving the same partition.
         */
        const split = async (result, applied, depth, excluded) => {
          absorb(result.jobs);
          // A slice that stopped early is not a slice that finished. Without
          // this the `!result.clamped` return below absorbs a slice's partial
          // jobs and reports the board recovered — the one thing this path
          // exists to avoid. 'early-stop', 'known-stop' (and 'no-date-skip',
          // which only drops postings the sweep would discard anyway) stay
          // exempt: those slices are genuinely done for this sweep's purposes.
          //
          // An offset window ('source-window') only counts against an UNCLAMPED
          // query (result.cut). A clamped query always ends there — that is the
          // clamp being detected, not pages going unread, and it is what the
          // split then recovers. Tagging it would put "(still incomplete)" on
          // every clamped board and say nothing. An entry limit counts always.
          if (result.stopReason === STOP_REASON.FETCH_ERROR) {
            splitIncomplete = true; // transient — worth a retry
            failedRead = true;
          } else if (result.cut) {
            splitIncomplete = true;
            splitStructural = true; // a fixed bound (offset window, entry limit): retrying reaches it again
            // A slice's cut is reported like the root's (pushed below, once): it
            // is the only record of why this part of the board went unread.
            if (depth > 0) walkCuts.push(result.cut);
          }
          if (!result.clamped) return;

          if (depth >= MAX_SPLIT_DEPTH) { splitIncomplete = true; splitStructural = true; return; }
          const facet = chooseSplitFacet(result.facets, {
            exclude: excluded,
            locationHints: ctx?.locationHints,
          });
          if (!facet) { splitIncomplete = true; splitStructural = true; return; }

          // The clamp is detected against the LARGEST facet sum, but the split
          // runs on whichever facet partitions most finely. Postings outside the
          // chosen facet's values are never requested by any slice, so a facet
          // that covers materially less than the board can finish every slice
          // cleanly and still leave the board short — reported recovered, which
          // is the failure this path exists to avoid.
          //
          // Materiality matters here, and the bar comes from the response. Real
          // facets disagree by a point or two (a posting missing a facet value is
          // absent from that facet's counts), so the chosen facet sits just under
          // the max on essentially every board — DSG: trueTotal 8367, chosen
          // jobFamily 8366. A bare `chosen < trueTotal` would tag every one of
          // them, the tag-that-says-nothing case 'cap' already had to avoid above.
          // The spread across the OTHER counted facets measures that ordinary
          // disagreement (77 on DSG, 2 on cvshealth); a gap wider than it is real
          // undercoverage. The chosen facet is excluded from the spread because a
          // badly under-covering facet is itself the minimum, and leaving it in
          // would inflate the bar to exactly the gap it should be judged against.
          const chosenCoverage = facet.values.reduce((sum, v) => sum + v.count, 0);
          const trueTotal = trueTotalFromFacets(result.facets, { exclude: Object.keys(applied) });
          // A location-scoped split covers less than the board on purpose (Citi:
          // the US slice is 1,461 of ~4,200 worldwide postings). Judging it
          // against the whole board flagged every such tenant "still incomplete"
          // although every in-scope posting was read. Each slice's own clamp is
          // still checked recursively below, so a truly short slice is caught.
          if (trueTotal !== null && !facet.locationScoped) {
            const others = [];
            for (const f of Array.isArray(result.facets) ? result.facets : []) {
              if (f?.facetParameter === facet.facetParameter) continue;
              if (Object.prototype.hasOwnProperty.call(applied, f?.facetParameter)) continue; // disjunctive counts, see trueTotalFromFacets
              const coverage = facetCoverage(f);
              if (coverage !== null) others.push(coverage);
            }
            const spread = others.length > 0 ? Math.max(...others) - Math.min(...others) : 0;
            if (trueTotal - chosenCoverage > spread) { splitIncomplete = true; splitStructural = true; }
          }

          for (const value of facet.values) {
            if (boardAborted()) { splitIncomplete = true; break; }
            if (slicesSpent >= MAX_SPLIT_SLICES) { splitIncomplete = true; splitStructural = true; break; }
            if (overTimeBudget()) { splitIncomplete = true; splitStructural = true; break; }
            const walkEntry = entryForNextWalk(entry, out.length);
            if (walkEntry === null) {
              splitIncomplete = true;
              splitStructural = true;
              if (!sampleFull) walkCuts.push({ reason: STOP_REASON.ENTRY_LIMIT, fetched: out.length });
              sampleFull = true;
              break;
            }
            slicesSpent++;
            await sleep(INTER_PAGE_DELAY_MS, ctx);
            const nextApplied = { ...applied, [facet.facetParameter]: [value.id] };
            // runQuery()'s page-0 fetch is unguarded — fine for the one page-0 of
            // an ordinary board, but here it runs once per slice against a tenant
            // that is by definition large, which is where a WAF or rate limiter
            // lives. Letting it throw would abandon the whole tenant including
            // the unfaceted crawl already absorbed into `out`, so a dead slice
            // becomes an incomplete split and the rest of the partition is still
            // tried. Same accounting as a slice that died mid-pagination.
            let sliceResult;
            try {
              sliceResult = await runQuery(nextApplied, searchText, queryLabel, { walkEntry, isKept: (job) => seen.has(job.url) });
            } catch (err) {
              splitIncomplete = true;
              if (boardAborted()) break;
              if (err?.deadlineExceeded) { timeBudgetHit = true; splitStructural = true; break; }
              failedRead = true;
              const attempts = err.attempts ?? RETRY_POLICY.retries + 1;
              console.error(`⚠️  workday: ${entry.name} slice ${facet.facetParameter}=${value.id} failed on its first page after ${attempts} attempts: ${err.message}`);
              splitIncomplete = true;
              continue;
            }
            await split(
              sliceResult,
              nextApplied,
              depth + 1,
              [...excluded, facet.facetParameter],
            );
          }
        };

        await split(root, {}, 0, []);
        jobs = out;

        // Distinct from the partial-read line below: nothing about this tenant's entry
        // can be edited to fix it, and the count that matters is what the split
        // recovered on top of the ceiling.
        const short = timeBudgetHit
          ? ` (still incomplete: stopped at the ${Math.round(WORKDAY_SOFT_BUDGET_MS / 1000)}s time budget)`
          : splitIncomplete || budgetExhausted ? ' (still incomplete)' : '';
        console.error(`⚠️  workday: ${entry.name} offset-clamped at ${WORKDAY_OFFSET_CEILING} — recovered ${jobs.length} jobs via ${slicesSpent} facet slices${short}`);
      }
      // The root walk's own partial read: an entry max_pages/max_jobs sample,
      // or an offset window the facets do not prove is a clamp (root.cut is
      // null for a clamped window, which the split above routes around).
      walkCuts.push(root.cut);
      if (slicesSpent > 0) walkCuts.push(null); // the jobs are a merge: no one query's total describes them
    }

    // Resolve `"53 Locations"` placeholders into the real places (#3860). Runs
    // on the FINAL job list, after the facet split has deduped its overlapping
    // slices — enriching before that would pay for the same posting once per
    // slice it appears in.
    //
    // Skipped for a probe (`ctx.maxPages`): verify-portals/discover-ats only
    // need to know the board answers and how many postings page 0 has, and
    // charging a liveness check one GET per multi-location posting would make
    // the probe cost scale with the board instead of staying at one request.
    if (!probe) {
      const detailOpts = {
        redirect: 'error',
        headers: {
          accept: 'application/json',
          'user-agent': BROWSER_LIKE_USER_AGENT,
          'accept-language': 'en-US,en;q=0.9',
          referer: `${ep.jobBase}/`,
        },
      };
      // A caller that will drop postings on their title (scan.mjs passes its
      // title_filter as ctx.titleWanted) gets no detail GET spent on them: on a
      // large tenant most placeholders belong to titles the scan discards.
      const titleWanted = typeof ctx.titleWanted === 'function' ? ctx.titleWanted : null;
      const allPlaceholders = jobs.filter((j) => isMultiLocationPlaceholder(j.location));
      const placeholders = titleWanted ? allPlaceholders.filter((j) => titleWanted(j.title)) : allPlaceholders;
      const skippedByTitle = allPlaceholders.length - placeholders.length;
      // The detail document lives at the same externalPath under the CXS host.
      // `job.url` is `jobBase + externalPath` (parseWorkdayResponse), so the
      // path is recovered by removing the prefix rather than by re-parsing a
      // URL whose site segment can itself contain slashes. A posting whose URL
      // is not jobBase-relative has no recoverable path and is filtered out
      // HERE rather than skipped inside the loop, so that the "left unresolved
      // by the cap" count below cannot absorb it and report the wrong reason.
      const placeholderPending = placeholders.filter((j) => j.url.startsWith(`${ep.jobBase}/`));
      const unaddressable = placeholders.length - placeholderPending.length;
      // "Posted 30+ Days Ago" carries no date, so a single-location posting in
      // that bucket would stay undated forever. It is dated from the same detail
      // document, after the placeholders, inside the same request cap and time
      // budget, but only when a --since window reaches past the bucket's
      // minimum age: then the exact date decides whether the posting is in the
      // window. With no window, or one that minAgeDays already rules out, the
      // bucket is the catch-all for most of a large board and a date is not
      // worth a GET each.
      const dateDecidesWindow = (j) => sinceMs !== null && sinceMs < Date.now() - j.minAgeDays * 86_400_000;
      const undatedPending = jobs.filter((j) =>
        j.postedAt === undefined && j.minAgeDays !== undefined && dateDecidesWindow(j)
        && !isMultiLocationPlaceholder(j.location)
        && j.url.startsWith(`${ep.jobBase}/`)
        && (!titleWanted || titleWanted(j.title)));
      const pending = [...placeholderPending, ...undatedPending];
      let resolved = 0;
      let redated = 0;
      let failed = 0;
      // A detail document that 404s is a posting taken down between the list
      // read and this GET. Expected on a large board; counted, not logged.
      let gone = 0;
      let stoppedByTime = false;
      // Two counters, because a retry is a request the tenant sees but not a
      // posting the caller gets. `requests` is what MAX_DETAIL_REQUESTS bounds
      // — every attempt, retries included — and `attempted` is how far down
      // `pending` the loop reached, which is what "left unresolved" reports.
      // Counting only postings made the cap a per-posting count wearing a
      // request cap's name: with RETRY_POLICY at 3 retries, a tenant answering
      // 503 turned a promised 200 GETs into 800 (measured, not reasoned) —
      // and a failing tenant is exactly where restraint matters most.
      let requests = 0;
      let attempted = 0;
      // Meters the transport itself rather than trusting a post-hoc count:
      // withRetry calls ctx.fetchJson once per attempt, and on a SUCCESSFUL
      // call after a transient failure it reports no attempt count anywhere
      // (`err.attempts` only exists on the error it rethrows). Object.create
      // rather than a spread so anything the caller's ctx carries — including
      // accessors and prototype methods — stays reachable.
      const meteredCtx = Object.create(ctx);
      meteredCtx.fetchJson = (url, opts) => { requests++; return ctx.fetchJson(url, opts); };
      for (const job of pending) {
        if (requests >= MAX_DETAIL_REQUESTS) break;
        if (boardAborted()) break;
        if (overTimeBudget()) { stoppedByTime = true; break; }
        const externalPath = job.url.slice(ep.jobBase.length);
        const dateOnly = !isMultiLocationPlaceholder(job.location);
        attempted++;
        // Same politeness as the pagination loop: one tenant, one request at a
        // time, spaced. A burst of same-host GETs is what its WAF watches for.
        if (attempted > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
        // The last postings under the cap get fewer retries rather than the cap
        // getting more requests: `remaining` is at least 1 (the loop broke
        // otherwise), so this posting spends at most what is left and the
        // documented ceiling holds for every tenant, not just healthy ones.
        const remaining = MAX_DETAIL_REQUESTS - requests;
        const policy = { ...RETRY_POLICY, retries: Math.min(RETRY_POLICY.retries, remaining - 1), maxAttempts: remaining, deadlineAt };
        // Fetched once and parsed twice: the location and the date both live in
        // this one document, and a second GET for the date would double the
        // cost of the enrichment for a field that is already in hand.
        let detail;
        try {
          detail = await wdFetchJson(meteredCtx, `${ep.cxsBase}${externalPath}`, detailOpts, policy);
        } catch (err) {
          // Fail soft, per posting. A detail document that 404s, rate-limits or
          // returns something unexpected leaves the placeholder exactly as it
          // was, which is the pre-#3860 behaviour — never a dropped posting and
          // never an empty location, which reads as "location unknown"
          // downstream and would be a worse lie than the count.
          // The placeholder is flagged below so scan.mjs holds it for the next
          // scan instead of booking a location reject.
          // A date-only read is not a placeholder resolution: it stays out of the
          // `failed` and `gone` counts the placeholder summary reports.
          if (!dateOnly) failed++;
          if (boardAborted()) break;
          if (err?.deadlineExceeded) { stoppedByTime = true; break; }
          if (err?.status === 404) { if (!dateOnly) gone++; continue; }
          console.error(`⚠️  workday: ${entry.name} detail fetch failed for ${externalPath} (status ${err?.status ?? 'none'}): ${err?.message ?? err}`);
          // The tenant is skipped or the breaker is open: every later detail
          // request would reject at once while still paying the pacing sleep.
          if (workdayBreakerOpen() || tenantRetryState.get(workdayBudgetKey(`${ep.cxsBase}${externalPath}`))?.skipped) break;
          continue;
        }
        if (!isMultiLocationPlaceholder(job.location)) {
          // Date-only fetch: the location is already a real place.
          const started = postedAtFromDetail(detail);
          if (started !== undefined) {
            job.postedAt = started;
            redated++;
          }
          continue;
        }
        const places = locationsFromDetail(detail);
        if (places === '') {
          failed++;
          console.error(`⚠️  workday: ${entry.name} detail document for ${externalPath} carried no location`);
          continue;
        }
        // The list row may already say "5 Locations · Remote". Replacing it
        // with the city would drop the only signal a Remote allow-list sees.
        const wasFullyRemote = typeof job.location === 'string' && REMOTE_SUFFIX_RE.test(job.location);
        job.location = places;
        if (wasFullyRemote && !/remote/i.test(places)) job.location = `${places} · Remote`;
        resolved++;
        // Only on a posting whose location actually resolved: the date is a
        // by-product of a request made for the location, never a reason to make
        // one. A document with no usable startDate leaves postedAt as
        // parsePostedOn left it — an absent date must not erase a present one.
        const started = postedAtFromDetail(detail);
        if (started !== undefined) {
          job.postedAt = started;
          redated++;
        }
      }
      for (const job of jobs) {
        if (isUnresolvedMultiLocation(job.location)) job.locationUnresolved = true;
      }
      // Date-only rows the cap or the time budget never reached stay undated:
      // lost coverage, so it prints even on a board with no placeholders.
      const dateUnrequested = undatedPending.length - Math.max(0, attempted - placeholderPending.length);
      if (dateUnrequested > 0 && !abortLogged && (stoppedByTime || requests >= MAX_DETAIL_REQUESTS)) {
        const cause = stoppedByTime ? `${Math.round(WORKDAY_SOFT_BUDGET_MS / 1000)}s time budget` : `${MAX_DETAIL_REQUESTS}-request cap`;
        console.error(`⚠️  workday: ${entry.name} left ${dateUnrequested} single-location "30+ Days Ago" posting(s) undated by the ${cause}`);
      }
      if (allPlaceholders.length > 0) {
        const stopCause = stoppedByTime ? `${Math.round(WORKDAY_SOFT_BUDGET_MS / 1000)}s time budget` : `${MAX_DETAIL_REQUESTS}-request cap`;
        // The deadline can also cut off the last pending request, which leaves
        // nothing unattempted to count and is still a time-budget shortfall.
        const capped = placeholderPending.length > attempted
          ? `, ${placeholderPending.length - attempted} left unresolved by the ${stopCause}`
          : stoppedByTime ? `, stopped by the ${stopCause}` : '';
        const unreadable = failed - gone > 0 ? `, ${failed - gone} detail document(s) unreadable` : '';
        const removed = gone > 0 ? `, ${gone} posting(s) no longer listed (404)` : '';
        const unroutable = unaddressable > 0 ? `, ${unaddressable} with no site-relative path` : '';
        // Reported separately from `resolved` because the two can differ: a
        // detail document can carry places but no parseable startDate. Folding
        // them into one number would hide that.
        const dated = redated > 0 ? `, ${redated} dated exactly from the detail document` : '';
        const notWanted = skippedByTitle > 0 ? `, ${skippedByTitle} skipped by the title filter` : '';
        const summary = `workday: ${entry.name} resolved ${resolved} of ${placeholders.length} multi-location placeholder(s)${unreadable}${removed}${unroutable}${capped}${dated}${notWanted}`;
        // Placeholders the cap or the time budget never reached are lost coverage,
        // not a note, so that line prints even for a caller that quiets ctx.info.
        if (!abortLogged) {
          if (capped) console.error(`⚠️  ${summary}`);
          else providerInfo(ctx, `ℹ️  ${summary}`);
        }
      }
    }

    // A walk that stopped short of the board's own end and that the facet
    // split did not recover is a partial read: an entry max_pages / max_jobs
    // sample, an offset window the facets do not prove is a clamp, or the
    // helper's safety ceiling. reportWalks marks it in the canonical shape
    // (lib/board-truncation.mjs: scan.mjs's "partly read" block, a `partial`
    // portal-health row) and says so in one line. A probe never has one:
    // paginate() reports no limit under ctx.maxPages.
    //
    // Multi-keyword: a fetch error leaves later keywords unqueried, which is
    // the partial read that matters most, so it wins the canonical marker.
    if (!probe) {
      // A failed read goes through reportWalks with the walks' own cuts, so the
      // printed line and the mark always name the same cause: a failure
      // outranks a sample, and on the split path the root's source window
      // stands. A failed keyword leaves later keywords unread, so it comes first.
      const failure = { reason: STOP_REASON.FETCH_ERROR, fetched: jobs.length };
      // A time-budget stop before the posting list was complete. Only such a
      // stop sets budgetExhausted, so a time stop during detail enrichment
      // (every posting in hand) stays untagged. On the split path the root's
      // own cut comes first; on the keyword path the budget does, since it left
      // keywords unqueried.
      const outOfTime = {
        reason: 'time-budget', fetched: jobs.length,
        detail: `stopped at the ${Math.round(WORKDAY_SOFT_BUDGET_MS / 1000)} s time budget for one board`,
      };
      const late = budgetExhausted ? [outOfTime] : [];
      const cuts = useSplitPath
        ? [...walkCuts, ...(failedRead ? [failure] : []), ...late]
        : [...late, ...(anyKeywordFetchError ? [failure] : []), ...walkCuts];
      if (cuts.some(Boolean)) jobs = reportWalks(jobs, 'workday', entry.name, cuts);
    }
    // 'no-date-skip' hits many tenants in a full-directory scan (a company
    // with several Workday sites, like a1group or ashealthnet, triggers it
    // once per site) — a console.error per hit would repeat thousands of
    // times, so tag the array instead; scan-ats-full.mjs aggregates it into
    // one summary line.
    if (stopReason === STOP_REASON.NO_DATE_SKIP) jobs.workdayNoDateSkip = true;
    // 'fetch-error' means retries were exhausted mid-pagination while 19
    // other tenants were hammering the same uplink. scan-ats-full.mjs
    // collects tenants tagged 'transient' and retries them sequentially after
    // the parallel sweep, when the line is quiet — same array-tag pattern as
    // workdayNoDateSkip (no extra per-tenant logging here).
    if (stopReason === STOP_REASON.FETCH_ERROR) jobs.workdayTruncated = WORKDAY_TRUNCATED_REASON.TRANSIENT;
    // A split that could not reach the whole board is the same kind of partial
    // result, and so is a walk cut (entry limit, unrecoverable offset window):
    // both are fixed bounds a repeat run reaches again. Structural causes win
    // over a transient one in the mix — a board that hit MAX_SPLIT_SLICES
    // *and* had one slice die mid-fetch is still a wall a retry can't clear,
    // so scan-ats-full.mjs must not spend a second full split on it.
    const cutStructural = walkCuts.some(Boolean);
    if (splitIncomplete || budgetExhausted || cutStructural) {
      jobs.workdayTruncated = (splitStructural || budgetExhausted || cutStructural)
        ? WORKDAY_TRUNCATED_REASON.STRUCTURAL
        : WORKDAY_TRUNCATED_REASON.TRANSIENT;
    }

    if (terms.length > 0 && keywordScope.length > 0) {
      markKeywordScope(jobs, 'keywords', keywordScope);
    }
    // What this read proves about the board (lib/incremental-read.mjs): set only
    // when nothing went unread, so any partial read, whatever its cause, proves
    // nothing. A known-stop is not a truncation: what it left was read before.
    if (!probe && !boardAborted() && !anyKeywordNoDateSkip && !/** @type {any} */ (jobs).workdayNoDateSkip
      && boardTruncation(jobs) === null) {
      /** @type {any} */ (jobs).boardRead = anyKnownStop ? 'known-stop' : 'whole';
    }

    return jobs;
  },

  /**
   * Fill in the real location list for a job whose search-result location is
   * a bare count placeholder ("6 Locations") — see isLocationCountPlaceholder
   * above. No-ops immediately (no network call) for any job that already has
   * a real location, so callers can invoke this unconditionally for every
   * title-filter-passing job without paying a detail fetch for jobs that
   * don't need one.
   *
   * CXS detail field path (observed live on a multi-state bank posting):
   * `jobPostingInfo.location` (string, primary site) +
   * `jobPostingInfo.additionalLocations` (string array, the rest). Joined
   * with " · " so location_filter's substring match sees every city.
   *
   * Any failure (unresolvable URL, network error, malformed response) leaves
   * job.location as the placeholder — same "stays as-is" policy as
   * icims.mjs's enrichDate.
   */
  async enrichLocation(job, ctx) {
    // A health probe (ctx.maxPages) only asks whether the board answers; it
    // spends no detail request, as the bulk resolver in fetch() does not.
    if (Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0) return;
    if (!isUnresolvedMultiLocation(job.location)) return;
    // The bulk resolver already tried this posting inside the request budget;
    // a second GET would add volume for the same answer.
    if (job.locationUnresolved) return;
    if (!isLocationCountPlaceholder(job.location)) { job.locationUnresolved = true; return; }
    const detailUrl = workdayDetailUrlFromJobUrl(job.url);
    if (!detailUrl) { job.locationUnresolved = true; return; }
    let json;
    try {
      json = await ctx.fetchJson(detailUrl, {
        redirect: 'error',
        headers: {
          accept: 'application/json',
          'user-agent': BROWSER_LIKE_USER_AGENT,
          'accept-language': 'en-US,en;q=0.9',
        },
      });
    } catch (err) {
      job.locationUnresolved = true;
      // 404: the posting was taken down after the list was read. Expected.
      if (err?.status === 404) return;
      console.error(`⚠️  workday: detail fetch failed for ${detailUrl} (status ${err?.status ?? 'none'}): ${err?.message ?? err}`);
      return;
    }
    const info = json?.jobPostingInfo;
    const locations = info
      ? [info.location, ...(Array.isArray(info.additionalLocations) ? info.additionalLocations : [])]
        .filter((v) => typeof v === 'string' && v.trim())
      : [];
    if (locations.length) job.location = locations.join(' · ');
    else job.locationUnresolved = true;
  },
};
