/**
 * providers/_host-pacing.mjs — one request budget per HOST FAMILY.
 *
 * Why a family and not a hostname: every Workday tenant has its own hostname
 * (`visa.wd5.myworkdayjobs.com`, `adobe.wd5.myworkdayjobs.com`, ...), but all
 * of them sit behind one shared Cloudflare edge that rate-limits the CLIENT,
 * not the tenant. scan.mjs's HOST_CONCURRENCY caps one hostname, so ten
 * Workday boards in parallel were ten separate buckets adding up to one burst
 * against one limit. On 2026-11-19/20 two full scans each had 83-84 of 91
 * Workday boards answer `429 cf-mitigated: challenge` within the first ~30 s
 * of the sweep, while a single request to the same endpoint minutes later
 * returned 200: rate-triggered edge mitigation, not a block.
 *
 * The fix is to pace the family as a whole: every request to any host in the
 * family takes a slot from ONE scheduler, so the edge sees a steady rate no
 * matter how many tenants the sweep runs at once. The scheduler is a
 * token bucket of capacity 1 (a minimum interval between request starts),
 * the same shape as providers/_dns-cache.mjs's resolver pacing.
 *
 * It is also adaptive, the AIMD pattern TCP congestion control uses: a 429, a
 * Cloudflare challenge, or one of the family's extraRateLimitStatuses anywhere
 * in the family doubles the family's interval
 * (bounded) and holds every request until the Retry-After, or a default
 * cooldown, has passed; a run of successes halves it back toward the
 * configured rate. One tenant's rate signal therefore slows the whole family,
 * which is exactly what a shared edge limit calls for.
 *
 * Polite by construction: pacing only ever waits. It never retries a
 * challenge, never alters headers, never rotates anything.
 *
 * Nothing is paced until a scan calls configureHostPacing() (scan.mjs and
 * scan-ats-full.mjs pass in portals.yml `host_pacing`), so unit tests that
 * stub fetch and the other entry points keep their current timing. Then a
 * family is paced at its portals.yml rate, or at its defaultRequestsPerMinute
 * when portals.yml sets none. Workday has no default (see
 * SUGGESTED_REQUESTS_PER_MINUTE); Greenhouse has one.
 */

import { currentAbortSignal, currentPaceMeter, meterWait } from './_connection-scope.mjs';

/**
 * Families of hosts that share one upstream rate limit.
 * `myworkdaysite.com` is Workday's alternate public host for the same CXS API.
 *
 * `defaultRequestsPerMinute` paces the family when portals.yml sets no rate.
 * `extraRateLimitStatuses` lists statuses, besides 429 and a Cloudflare
 * challenge, that the family's host sends as a rate limit.
 *
 * Greenhouse: boards-api.greenhouse.io serves every board and limits each
 * client by request rate. The answer comes from Greenhouse's own application
 * (`server: istio-envoy`), not from the CDN: HTTP 429 with
 * `{"error":"Rate limit exceeded. ..."}` and no Retry-After, and under load
 * also 403. From one IP, the full-scan request (`/jobs?content=true`) sent by
 * two unpaced workers ran at about 10 requests/s and got a 429 after about 700
 * requests; the limit ended within about 20 s. Paced at 7 requests/s, 2,500
 * boards in a row answered with no 429. 360/min (6/s) stays below that.
 */
export const HOST_FAMILIES = Object.freeze([
  Object.freeze({
    id: 'workday',
    test: (host) => /(^|\.)myworkdayjobs\.com$/i.test(host) || /(^|\.)myworkdaysite\.com$/i.test(host),
  }),
  Object.freeze({
    id: 'greenhouse',
    test: (host) => host === 'boards-api.greenhouse.io',
    defaultRequestsPerMinute: 360,
    extraRateLimitStatuses: Object.freeze([403]),
  }),
]);

/**
 * Suggested request rate per family, requests per minute — NOT applied unless
 * portals.yml `host_pacing.<family>.requests_per_minute` sets a rate.
 *
 * Measured 2026-11-20: pacing does not cure the Workday challenges seen on
 * 2026-11-19/20. A run of page 0 of all 90 Workday boards through this pacer
 * at <= 60/min (the adaptive backoff took it down to 7.5/min) still had 83
 * of 90 answer `429 cf-mitigated: challenge`, the same 83 the unpaced scan
 * lost, while at the same moment `curl` and Node's `node:https` got 200 from
 * the same endpoint and IP. The challenge keys on how Node's built-in fetch
 * (undici) presents the request, not on the rate. So pacing is opt-in: it
 * costs minutes per scan and buys nothing against that, but it is the right
 * tool if a family is ever shown to be rate-triggered.
 */
export const SUGGESTED_REQUESTS_PER_MINUTE = Object.freeze({ workday: 60 });

// Cooldown applied to the whole family after a 429/challenge without a usable
// Retry-After. The edge was measured clear "minutes later"; 30 s is the floor,
// the doubled interval does the rest, and deferred board retry (scan.mjs)
// covers the boards that failed in the meantime.
const DEFAULT_COOLDOWN_MS = 30_000;
// A hostile or misconfigured Retry-After must not stall a scan for an hour.
const MAX_COOLDOWN_MS = 5 * 60_000;
// The adaptive interval never grows past base x this.
const MAX_BACKOFF_FACTOR = 8;
// Consecutive successes before the interval halves back toward base.
const RECOVER_AFTER = 20;

// The longest delay setTimeout supports. A longer one fires after 1 ms, so
// defaultSleep waits in steps of at most this length.
export const MAX_TIMER_MS = 2_147_483_647;

export function defaultSleep(ms, signal, setTimer = setTimeout) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    let left = ms;
    let timer;
    const step = () => {
      if (left <= 0) return done();
      const chunk = Math.min(left, MAX_TIMER_MS);
      left -= chunk;
      timer = setTimer(step, chunk);
    };
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', done);
      resolve();
    }
    signal?.addEventListener?.('abort', done, { once: true });
    step();
  });
}

/**
 * A minimum-interval scheduler with adaptive backoff.
 *
 * @param {{
 *   requestsPerMinute: number,
 *   now?: () => number,
 *   sleep?: (ms: number, signal?: AbortSignal|null) => Promise<void>,
 *   cooldownMs?: number,
 *   maxCooldownMs?: number,
 *   maxBackoffFactor?: number,
 *   recoverAfter?: number,
 * }} options
 */
export function createPacer({
  requestsPerMinute,
  now = () => Date.now(),
  sleep = defaultSleep,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  maxCooldownMs = MAX_COOLDOWN_MS,
  maxBackoffFactor = MAX_BACKOFF_FACTOR,
  recoverAfter = RECOVER_AFTER,
}) {
  if (!(requestsPerMinute > 0)) throw new RangeError(`requestsPerMinute must be > 0, got ${requestsPerMinute}`);
  const baseIntervalMs = 60_000 / requestsPerMinute;
  let intervalMs = baseIntervalMs;
  let nextAt = -Infinity;
  let successStreak = 0;
  let holdUntil = -Infinity;
  // Bumped by every new hold, so a queued caller can tell one started while it slept.
  let holdSeq = 0;
  const stats = { requests: 0, delayed: 0, waitedMs: 0, rateLimited: 0, maxIntervalMs: baseIntervalMs };

  return {
    baseIntervalMs,
    get intervalMs() { return intervalMs; },
    /**
     * Reserve the next slot and wait for it. Reservations are taken
     * synchronously, so concurrent callers queue in call order.
     *
     * @param {AbortSignal|null} [signal] - Resolve early if aborted (board watchdog).
     * @returns {Promise<number>} Milliseconds waited.
     */
    async acquire(signal = null) {
      if (signal?.aborted) return 0;
      stats.requests++;
      let waited = 0;
      for (;;) {
        const seq = holdSeq;
        const t = now();
        const slot = Math.max(t, nextAt);
        nextAt = slot + intervalMs;
        const wait = slot - t;
        if (wait > 0) {
          if (waited === 0) stats.delayed++;
          stats.waitedMs += wait;
          waited += wait;
          await sleep(wait, signal);
        }
        // A 429 or challenge that arrived while this caller slept holds the
        // whole family, this queued request included: take a new slot after
        // the hold instead of sending inside it.
        if (signal?.aborted || seq === holdSeq || now() >= holdUntil) return waited;
      }
    },
    /** A request in the family succeeded. */
    onSuccess() {
      successStreak++;
      if (successStreak >= recoverAfter && intervalMs > baseIntervalMs) {
        intervalMs = Math.max(baseIntervalMs, intervalMs / 2);
        successStreak = 0;
      }
    },
    /**
     * A request in the family got a 429 or a challenge: slow the family down
     * and hold it until the cooldown has passed.
     *
     * @param {number|null} [retryAfterMs]
     */
    onRateLimited(retryAfterMs = null) {
      stats.rateLimited++;
      // A signal that lands while the family is already held came from a
      // request sent before the hold; it must not stack a second hold or slow
      // the family again. A Retry-After that ends later than the current hold
      // still moves the end of the hold out, so no queued request is sent
      // inside the window the server named.
      if (now() < holdUntil) {
        if (Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
          const until = now() + Math.min(retryAfterMs, maxCooldownMs);
          if (until > holdUntil) {
            holdUntil = until;
            holdSeq++;
            nextAt = Math.max(nextAt, holdUntil);
          }
        }
        return;
      }
      successStreak = 0;
      intervalMs = Math.min(intervalMs * 2, baseIntervalMs * maxBackoffFactor);
      stats.maxIntervalMs = Math.max(stats.maxIntervalMs, intervalMs);
      const hold = Number.isFinite(retryAfterMs) && retryAfterMs >= 0
        ? Math.min(Math.max(retryAfterMs, intervalMs), maxCooldownMs)
        : cooldownMs;
      holdUntil = now() + hold;
      holdSeq++;
      nextAt = Math.max(nextAt, holdUntil);
    },
    stats() { return { ...stats, intervalMs }; },
  };
}

/** @type {Map<string, ReturnType<typeof createPacer>>} */
let pacers = new Map();

/**
 * Validate one `requests_per_minute` value from portals.yml. Unset means the
 * family's default rate (`fallback`), or no pacing when it has none; a bad
 * value warns and uses the same fallback.
 *
 * @param {unknown} raw
 * @param {(msg: string) => void} [warn]
 * @param {string} [family]
 * @param {number|null} [fallback]
 */
export function resolveRequestsPerMinute(raw, warn = () => {}, family = '', fallback = null) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  if (typeof raw !== 'boolean') {
    const n = Number(raw);
    // A tiny positive rate can still give an infinite interval (60_000 / 1e-305).
    if (Number.isFinite(n) && n > 0 && Number.isFinite(60_000 / n)) return n;
  }
  const outcome = fallback === null ? `${family} is NOT paced this run` : `${family} uses its default of ${fallback}/min this run`;
  warn(`host_pacing.${family}.requests_per_minute must be a positive number, got ${JSON.stringify(raw)}; ${outcome}`);
  return fallback;
}

/**
 * Turn pacing on for every family that has a rate: its portals.yml rate, or
 * its default. Called once by scan.mjs and scan-ats-full.mjs before the sweep.
 * Replaces any earlier configuration.
 *
 * @param {Record<string, { requests_per_minute?: number }>|null|undefined} config - portals.yml `host_pacing`.
 * @param {{ now?: () => number, sleep?: Function, warn?: (msg: string) => void, only?: string[] }} [deps]
 *   `only` limits pacing to the named families; the others stay unpaced.
 */
export function configureHostPacing(config = {}, deps = {}) {
  const { warn = () => {}, only = null, ...clock } = deps;
  pacers = new Map();
  for (const family of HOST_FAMILIES) {
    if (only && !only.includes(family.id)) continue;
    const fallback = 'defaultRequestsPerMinute' in family ? family.defaultRequestsPerMinute : null;
    const rpm = resolveRequestsPerMinute(config?.[family.id]?.requests_per_minute, warn, family.id, fallback);
    if (rpm !== null) pacers.set(family.id, createPacer({ requestsPerMinute: rpm, ...clock }));
  }
  return Object.fromEntries([...pacers].map(([id, p]) => [id, 60_000 / p.baseIntervalMs]));
}

/** Turn pacing off (tests). */
export function resetHostPacing() {
  pacers = new Map();
}

/** @returns {string|null} The family id a hostname belongs to. */
export function hostFamily(host) {
  const h = String(host || '').toLowerCase();
  for (const family of HOST_FAMILIES) if (family.test(h)) return family.id;
  return null;
}

/** @returns {ReturnType<typeof createPacer>|null} The active pacer for a hostname, if pacing is on. */
export function pacerForHost(host) {
  const id = hostFamily(host);
  return id ? pacers.get(id) ?? null : null;
}

/**
 * Whether a failed status is one of the family's extra rate-limit statuses
 * (`extraRateLimitStatuses`). 429 and a Cloudflare challenge are checked by
 * the caller for every family.
 *
 * @param {string} host
 * @param {unknown} status
 */
export function isFamilyRateLimitStatus(host, status) {
  const h = String(host || '').toLowerCase();
  const family = HOST_FAMILIES.find((f) => f.test(h));
  return Boolean(family && 'extraRateLimitStatuses' in family && family.extraRateLimitStatuses.includes(/** @type {number} */ (status)));
}

/**
 * Wait for a slot if `host` is in a paced family. No-op otherwise. The wait is
 * recorded on the current unit of work's pace meter, if it has one, while it
 * runs, so a board watchdog that fires mid-wait already sees it.
 */
export async function paceHost(host) {
  const pacer = pacerForHost(host);
  if (pacer) await meterWait(currentPaceMeter(), () => pacer.acquire(currentAbortSignal()));
  return pacer;
}

/** @returns {Record<string, object>} Per-family pacing counters for the run summary. */
export function hostPacingStats() {
  return Object.fromEntries([...pacers].map(([id, p]) => [id, p.stats()]));
}
