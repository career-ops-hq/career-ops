/**
 * lib/deferred-board-retry.mjs — retry boards that were rate-limited or
 * challenged, AFTER the sweep, at reduced concurrency, with backoff.
 *
 * A board whose first request meets `429` or a Cloudflare challenge
 * (`cf-mitigated: challenge`) used to be dropped for the whole run: the
 * request-level retry in providers/_http.mjs deliberately does not repeat a
 * challenge into the same burst (#7182), and scan.mjs's transient second pass
 * only takes network/5xx failures. On 2026-11-19/20 that dropped 83-84 boards
 * per full scan although a single request minutes later returned 200.
 *
 * The edge clears with time and reduced load, so the board — not the request —
 * is the unit to retry: re-queue it, wait out the Retry-After (or an
 * exponential backoff, bounded), then run it again with only a few boards in
 * flight. A board that is still refused after the last round stays failed and
 * is reported as such by the caller. This is the AWS Builders' Library advice
 * ("Timeouts, retries, and backoff with jitter"): retry with the load reduced,
 * and honor the server's own signal of when to come back.
 */

import { isBotChallenge, isCloudflareChallenge, parseRetryAfterMs } from '../providers/_http.mjs';

export const RATE_LIMIT_RETRY_DEFAULTS = Object.freeze({
  // Rounds after the sweep. Each round waits longer than the last.
  rounds: 3,
  // First round waits this long after the board FAILED (not after the sweep):
  // the sweep itself usually covers most of it. Doubles each round.
  base_delay_s: 60,
  // Upper bound on any one wait, Retry-After included.
  max_delay_s: 300,
  // Boards in flight at once during a retry round (the sweep runs 10).
  concurrency: 2,
});

/**
 * The last-resort browser pass (lib/browser-session.mjs), for boards and
 * postings that plain HTTP could not read. Each one gets a first try at once,
 * then `retries` more, waiting 30, 60, 120 s... between them. The defaults are a
 * choice, not a measurement.
 */
export const BROWSER_RETRY_DEFAULTS = Object.freeze({
  retries: 3,
  base_delay_s: 30,
  max_delay_s: 300,
});


/** Whether a board failure is a rate signal worth a deferred retry. */
export function isRateLimitedError(err) {
  return err?.status === 429 || isCloudflareChallenge(err);
}

/**
 * Whether a board that failed in the headless browser is worth another try
 * there: a plain 429, a server error, or a load that broke or timed out. A
 * challenge or CAPTCHA is not, with whatever status it comes: only a person can
 * pass it. Nor is a tenant whose retry budget is spent (providers/workday.mjs):
 * it is not asked again in this pass, so a wait would end in the same answer
 * without a request. Another 4xx, a page on another site and an unreadable answer stay as
 * they are.
 */
export function isRetryableInBrowser(err) {
  if (isBotChallenge(err) || err?.retryBudgetExhausted) return false;
  if (typeof err?.status === 'number') return err.status >= 500 || err.status === 429 || err.status === 408 || err.status === 425;
  return err?.code === 'request_failed' || err?.name === 'TimeoutError' || /net::ERR_/.test(String(err?.message ?? ''));
}

/**
 * portals.yml `rate_limit_retry` → a validated policy. Bad values fall back
 * per key with a warning; `rounds: 0` is allowed and turns the pass off.
 */
export function resolveRateLimitRetry(raw, warn = () => {}) {
  const out = { ...RATE_LIMIT_RETRY_DEFAULTS };
  if (raw === undefined || raw === null) return out;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    warn(`rate_limit_retry must be a mapping; using defaults`);
    return out;
  }
  // Opt-in: read the boards that are still refused in a headless browser.
  if (raw.browser !== undefined && raw.browser !== null) {
    if (typeof raw.browser === 'boolean') out.browser = raw.browser;
    else warn(`rate_limit_retry.browser must be true or false, got ${JSON.stringify(raw.browser)}; using false`);
  }
  for (const key of Object.keys(RATE_LIMIT_RETRY_DEFAULTS)) {
    if (raw[key] === undefined || raw[key] === null) continue;
    const n = Number(raw[key]);
    const min = key === 'rounds' ? 0 : key === 'concurrency' ? 1 : 0;
    const ok = Number.isFinite(n) && n >= min && (key === 'rounds' || key === 'concurrency' ? Number.isInteger(n) : true);
    if (ok) out[key] = n;
    else warn(`rate_limit_retry.${key} must be a ${key === 'rounds' || key === 'concurrency' ? 'whole number' : 'number'} >= ${min}, got ${JSON.stringify(raw[key])}; using ${out[key]}`);
  }
  return out;
}

/**
 * portals.yml `browser_retry` → a policy for retryRateLimitedBoards(). One item
 * at a time, since there is one browser page. Bad values fall back per key
 * with a warning; `retries: 0` keeps the first try only.
 */
export function resolveBrowserRetry(raw, warn = () => {}) {
  const out = { ...BROWSER_RETRY_DEFAULTS };
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      warn('browser_retry must be a mapping; using defaults');
    } else {
      for (const key of Object.keys(BROWSER_RETRY_DEFAULTS)) {
        if (raw[key] === undefined || raw[key] === null) continue;
        const n = raw[key];
        const ok = typeof n === 'number' && Number.isFinite(n) && n >= 0 && (key !== 'retries' || Number.isInteger(n));
        if (ok) out[key] = n;
        else warn(`browser_retry.${key} must be a ${key === 'retries' ? 'whole number' : 'number'} >= 0, got ${JSON.stringify(n)}; using ${out[key]}`);
      }
    }
  }
  return {
    rounds: out.retries + 1,
    base_delay_s: out.base_delay_s,
    max_delay_s: out.max_delay_s,
    concurrency: 1,
    // The HTTP rounds stop once a round reads nothing. Here every item keeps
    // its own full set of tries, whatever happened to the others.
    first_round_immediate: true,
    stop_on_empty_round: false,
  };
}

/** A queue item for a board that failed on a rate signal. */
export function rateLimitedItem(company, err, failedAt = Date.now()) {
  return { company, failedAt, retryAfterMs: parseRetryAfterMs(err?.retryAfter) };
}

async function pool(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/**
 * Drain `queue` in rounds. `runBoard` re-runs one board; when it fails on a
 * rate signal again, the caller's own error path pushes it back onto `queue`
 * (that is how scan.mjs's recordError already works), so the next round picks
 * it up. Whatever is left in `queue` afterwards ended failed. An item `isSpent` says
 * will not be asked again leaves the queue before the wait; its failure stands.
 *
 * @param {{
 *   queue: Array<{ company: any, failedAt: number, retryAfterMs: number|null }>,
 *   runBoard: (company: any, item: object) => Promise<void>,
 *   beforeRetry?: (item: object) => void,
 *   isSpent?: (item: any) => boolean,
 *   policy?: { rounds: number, base_delay_s: number, max_delay_s: number, concurrency: number, first_round_immediate?: boolean, stop_on_empty_round?: boolean },
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   log?: (line: string) => void,
 *   nameOf?: (company: any) => string,
 *   describe?: (count: number, round: number, rounds: number, waitS: number, names: string) => string,
 * }} options
 * @returns {Promise<{ rounds: number, retried: Set<any> }>}
 */
export async function retryRateLimitedBoards({
  queue,
  runBoard,
  beforeRetry = () => {},
  isSpent = () => false,
  policy = RATE_LIMIT_RETRY_DEFAULTS,
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = () => {},
  nameOf = (c) => c?.name ?? String(c),
  describe = (count, r, rounds, waitS, names) => `scan: ${count} board(s) were rate-limited or challenged; retry round ${r} of ${rounds} in ${waitS}s, ${policy.concurrency} at a time: ${names}`,
}) {
  const retried = new Set();
  let round = 0;
  const maxMs = policy.max_delay_s * 1000;
  while (queue.length > 0 && round < policy.rounds) {
    const pending = queue.splice(0).filter((item) => !isSpent(item));
    if (pending.length === 0) break;
    round++;
    // With an immediate first round, the first wait is the one before round 2.
    const step = policy.first_round_immediate ? round - 2 : round - 1;
    const backoffMs = step < 0 ? 0 : Math.min(policy.base_delay_s * 1000 * 2 ** step, maxMs);
    // Each board waits at least the backoff since IT failed, and at least what
    // its own Retry-After asked for; the round starts when the latest is due.
    const dueAt = Math.max(...pending.map((p) => p.failedAt + Math.min(Math.max(backoffMs, step < 0 ? 0 : p.retryAfterMs ?? 0), maxMs)));
    const waitMs = Math.max(0, dueAt - now());
    log(describe(pending.length, round, policy.rounds, Math.round(waitMs / 1000), pending.map((p) => nameOf(p.company)).join(', ')));
    if (waitMs > 0) await sleep(waitMs);
    await pool(pending, policy.concurrency, async (item) => {
      retried.add(item.company);
      beforeRetry(item);
      await runBoard(item.company, item);
    });
    // A round that read NONE of its boards says the refusal is not wearing
    // off with time (measured 2026-11-20: Workday's challenge keys on the
    // client, not the rate). Further rounds would only repeat it.
    if (policy.stop_on_empty_round !== false && queue.length > 0 && queue.length >= pending.length) {
      log(`scan: retry round ${round} read none of ${pending.length} rate-limited board(s); stopping the retry rounds (the refusal is not time-based)`);
      break;
    }
  }
  return { rounds: round, retried };
}
