// @ts-check
/**
 * lib/llm-failure.mjs: decide what to do when an LLM call fails.
 *
 * An unattended run (cron, systemd timer) cannot ask anyone, so every failure
 * has to be sorted into one of three kinds before it is retried:
 *
 *   transient  retry after a delay: 429 per-minute limits, 5xx, network
 *              errors, timeouts. Waiting is very likely to help.
 *   quota      stop the whole batch: the free tier's per-DAY quota is used up.
 *              Retrying burns the remaining minutes of the run on requests
 *              that cannot succeed until the quota resets.
 *   permanent  fail this item now: bad key, bad request, unknown model, the
 *              privacy guard refusing a request. Retrying returns the same
 *              answer.
 *
 * The delay before a retry is the server's hint when it sends one (Gemini's
 * google.rpc.RetryInfo, an HTTP Retry-After), else capped exponential backoff
 * with full jitter, so concurrent workers do not retry in lockstep.
 *
 * A Gemini reply that stopped early is a failure too, and a permanent one:
 * finishedGeminiText() at the end of this file refuses it.
 */

/** A daily quota is used up; the caller should stop starting new work. */
export class QuotaExhaustedError extends Error {
  /** @param {string} message @param {unknown} [cause] */
  constructor(message, cause) {
    super(message, { cause });
    this.name = 'QuotaExhaustedError';
  }
}

/** HTTP statuses where the same request may succeed later. */
const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

/** Network-level failures that carry no HTTP status. */
const NETWORK_PATTERN = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|socket hang up|UND_ERR_|network error|other side closed/i;

/**
 * Daily-quota markers. Gemini names the violated quota in a QuotaFailure
 * detail ("GenerateRequestsPerDayPerProjectPerModel-FreeTier"); OpenRouter
 * and OpenAI-compatible gateways only say it in the message text.
 */
const DAILY_QUOTA_PATTERN = /PerDay|per[ -]day|daily (?:limit|quota)|quota exceeded for .*day|insufficient_quota/i;

/**
 * Seconds in a protobuf Duration string ("37s", "1.5s") or a Retry-After
 * header value (delta-seconds or an HTTP date). Returns ms, or undefined.
 * @param {unknown} value
 * @param {number} [now]
 */
export function parseRetryDelayMs(value, now = Date.now()) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.round(value * 1000);
  if (typeof value !== 'string') return undefined;
  const s = value.trim();
  const seconds = s.match(/^(\d+(?:\.\d+)?)s?$/);
  if (seconds) return Math.round(Number(seconds[1]) * 1000);
  const date = Date.parse(s);
  if (!Number.isNaN(date)) return Math.max(0, date - now);
  return undefined;
}

/**
 * @param {any} err
 * @returns {number | undefined}
 */
function statusOf(err) {
  const s = err?.status ?? err?.response?.status ?? err?.statusCode;
  return Number.isInteger(s) ? s : undefined;
}

/**
 * The server's retry hint, in ms, from Gemini error details or headers.
 * @param {any} err
 */
function serverRetryHintMs(err) {
  const details = Array.isArray(err?.errorDetails) ? err.errorDetails : [];
  for (const d of details) {
    if (typeof d?.['@type'] === 'string' && d['@type'].endsWith('google.rpc.RetryInfo')) {
      const ms = parseRetryDelayMs(d.retryDelay);
      if (ms !== undefined) return ms;
    }
  }
  const headers = err?.headers ?? err?.response?.headers;
  const raw = typeof headers?.get === 'function' ? headers.get('retry-after') : headers?.['retry-after'];
  return parseRetryDelayMs(raw);
}

/**
 * Text that names the violated quota: the message plus any QuotaFailure ids.
 * @param {any} err
 */
function quotaText(err) {
  const parts = [String(err?.message ?? '')];
  const details = Array.isArray(err?.errorDetails) ? err.errorDetails : [];
  for (const d of details) {
    for (const v of Array.isArray(d?.violations) ? d.violations : []) {
      parts.push(String(v?.quotaId ?? ''), String(v?.quotaMetric ?? ''));
    }
  }
  return parts.join(' ');
}

/**
 * @typedef {{ kind: 'transient' | 'quota' | 'permanent', status?: number, retryAfterMs?: number, reason: string }} LlmFailure
 */

/**
 * Sort a thrown error into transient, quota or permanent.
 * @param {any} err
 * @returns {LlmFailure}
 */
export function classifyLlmFailure(err) {
  if (err instanceof QuotaExhaustedError) return { kind: 'quota', reason: 'daily quota exhausted' };
  // The privacy gate refused to send the request. Checked before any text
  // matching: its message names the user's protected config keys, and a key
  // that happens to look like a network code (e.g. ECONNRESET) must not turn
  // a refusal into a retry.
  if (err?.code === 'PRIVACY_GUARD_BLOCKED') return { kind: 'permanent', reason: 'privacy guard blocked the request' };
  const status = statusOf(err);
  const retryAfterMs = serverRetryHintMs(err);

  if (status === 429 && DAILY_QUOTA_PATTERN.test(quotaText(err))) {
    return { kind: 'quota', status, retryAfterMs, reason: 'daily quota exhausted' };
  }
  if (status !== undefined) {
    return TRANSIENT_STATUSES.has(status)
      ? { kind: 'transient', status, retryAfterMs, reason: `HTTP ${status}` }
      : { kind: 'permanent', status, reason: `HTTP ${status}` };
  }
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError' || err?.name === 'GoogleGenerativeAIAbortError') {
    return { kind: 'transient', reason: 'request timed out' };
  }
  const code = String(err?.code ?? err?.cause?.code ?? '');
  if (NETWORK_PATTERN.test(code) || NETWORK_PATTERN.test(String(err?.message ?? ''))) {
    return { kind: 'transient', reason: 'network error' };
  }
  return { kind: 'permanent', reason: err?.name || 'error' };
}

/**
 * Delay before retry number `attempt` (1 = first retry).
 * Full jitter: a uniform pick in [0, min(cap, base * 2^(attempt-1))].
 * A server hint wins when present, but is clamped to `capMs` so one bad
 * header cannot park the run for an hour.
 *
 * @param {number} attempt
 * @param {{ baseMs?: number, capMs?: number, retryAfterMs?: number, random?: () => number }} [opts]
 */
export function retryDelayMs(attempt, { baseMs = 2000, capMs = 60_000, retryAfterMs, random = Math.random } = {}) {
  if (retryAfterMs !== undefined) return Math.min(capMs, Math.max(0, retryAfterMs));
  const ceiling = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.floor(random() * ceiling);
}

/**
 * Call `fn` until it succeeds, a non-transient failure occurs, or `attempts`
 * calls have been made. A daily-quota failure throws QuotaExhaustedError, so a
 * batch can stop starting new items.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{ attempts?: number, baseMs?: number, capMs?: number,
 *           sleep?: (ms: number) => Promise<void>, random?: () => number,
 *           onRetry?: (info: { attempt: number, delayMs: number, failure: LlmFailure, error: any }) => void }} [opts]
 * @returns {Promise<T>}
 */
export async function withLlmRetry(fn, opts = {}) {
  const {
    attempts = 5, baseMs = 2000, capMs = 60_000, random = Math.random,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onRetry = () => {},
  } = opts;
  const max = Number.isInteger(attempts) && attempts >= 1 ? attempts : 1;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      const failure = classifyLlmFailure(error);
      if (failure.kind === 'quota') {
        throw error instanceof QuotaExhaustedError ? error : new QuotaExhaustedError(`${failure.reason}: ${error?.message ?? error}`, error);
      }
      if (failure.kind === 'permanent' || attempt >= max) throw error;
      const delayMs = retryDelayMs(attempt, { baseMs, capMs, retryAfterMs: failure.retryAfterMs, random });
      onRetry({ attempt, delayMs, failure, error });
      await sleep(delayMs);
    }
  }
}

/**
 * openai-eval's default. Gemini counts a thinking model's thoughts against
 * maxOutputTokens, and a full A-G report alone is about 9K tokens
 * (docs/RUNNING_ON_A_BUDGET.md).
 */
const DEFAULT_GEMINI_OUTPUT_TOKENS = 32768;

/** @type {string | null} */
let warnedOutputCap = null;

/**
 * maxOutputTokens for a Gemini evaluation: CAREER_OPS_MAX_TOKENS, read by
 * openrouter-runner's rules (digits only, an invalid value warns once and keeps
 * the default). Read on each call, so a value loaded from .env applies.
 */
export function geminiOutputCap() {
  const raw = process.env.CAREER_OPS_MAX_TOKENS?.trim();
  if (!raw) return DEFAULT_GEMINI_OUTPUT_TOKENS;
  const parsed = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  if (warnedOutputCap !== raw) {
    warnedOutputCap = raw;
    console.warn(`⚠️  Invalid CAREER_OPS_MAX_TOKENS: "${raw}" (must be a positive integer of output tokens); using ${DEFAULT_GEMINI_OUTPUT_TOKENS}.`);
  }
  return DEFAULT_GEMINI_OUTPUT_TOKENS;
}

/**
 * The text of a Gemini reply that finished. One that stopped for any reason
 * other than STOP is incomplete, the rule openai-eval and openrouter-runner
 * follow for finish_reason. The SDK's text() refuses SAFETY, RECITATION and
 * LANGUAGE, and returns whatever a reply cut at the cap had written, which is
 * nothing when the thoughts took all of it. A reply that names no reason is
 * accepted.
 *
 * @param {any} response - `result.response` from the SDK's generateContent().
 * @returns {string}
 */
export function finishedGeminiText(response) {
  const reason = response.candidates?.[0]?.finishReason;
  if (reason == null || reason === 'STOP') return response.text();
  const thoughts = response.usageMetadata?.thoughtsTokenCount;
  const hint = reason === 'MAX_TOKENS'
    ? ` (cut off at ${geminiOutputCap()} output tokens${thoughts ? `, ${thoughts} of them thinking` : ''}; raise CAREER_OPS_MAX_TOKENS)`
    : '';
  throw new Error(`Incomplete reply: finishReason "${String(reason).slice(0, 40)}"${hint}`);
}
