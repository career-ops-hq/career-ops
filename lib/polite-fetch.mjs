#!/usr/bin/env node

/**
 * lib/polite-fetch.mjs — Shared polite HTTP helper for custom scrapers & providers.
 *
 * Implements conservative, non-evasive fetching discipline:
 *   - Honest User-Agent header (never spoofs browser fingerprints or bypasses anti-bot gates)
 *   - Per-host serialization with base delay + jitter
 *   - Exponential backoff honoring Retry-After on HTTP 429 / 503
 *   - Circuit breaker stopping further requests to a host after repeated 403 / 429
 *   - Short-TTL in-memory cache so repeated URL lookups do not re-hit the host
 */

export const DEFAULT_USER_AGENT = 'career-ops-job-scanner/1.0 (+https://github.com/santifer/career-ops)';

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return 'unknown';
  }
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const secs = Number(headerVal);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(60_000, secs * 1000);
  const ts = Date.parse(headerVal);
  if (!Number.isNaN(ts)) return Math.max(0, Math.min(60_000, ts - Date.now()));
  return null;
}

/**
 * Create a polite HTTP client with per-host pacing, Retry-After backoff,
 * circuit breaking on repeated 403/429, and short-TTL response caching.
 *
 * @param {{
 *   baseDelayMs?: number,
 *   jitterMs?: number,
 *   maxRetries?: number,
 *   blockThreshold?: number,
 *   cacheTtlMs?: number,
 *   timeoutMs?: number,
 *   userAgent?: string,
 *   fetchFn?: Function,
 *   sleepFn?: Function,
 * }} [options]
 */
export function createPoliteFetcher(options = {}) {
  const baseDelayMs = options.baseDelayMs ?? 1500;
  const jitterMs = options.jitterMs ?? 800;
  const maxRetries = options.maxRetries ?? 2;
  const blockThreshold = options.blockThreshold ?? 2;
  const cacheTtlMs = options.cacheTtlMs ?? 5 * 60_000;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const sleepFn = options.sleepFn ?? sleep;

  const hostQueues = new Map();
  const hostLastAt = new Map();
  const hostBlockCount = new Map();
  const cache = new Map();

  function enqueue(host, fn) {
    const prev = hostQueues.get(host) || Promise.resolve();
    const next = prev.then(fn, fn);
    hostQueues.set(host, next.catch(() => {}));
    return next;
  }

  async function politeFetch(url, init = {}) {
    const host = hostOf(url);
    const method = (init.method || 'GET').toUpperCase();
    const cacheKey = method === 'GET' ? `${method}:${url}` : null;

    if (cacheKey && cacheTtlMs > 0) {
      const hit = cache.get(cacheKey);
      if (hit && Date.now() - hit.at < cacheTtlMs) {
        return {
          ok: hit.ok,
          status: hit.status,
          headers: hit.headers,
          text: async () => hit.body,
          json: async () => JSON.parse(hit.body),
          fromCache: true,
        };
      }
    }

    return enqueue(host, async () => {
      if ((hostBlockCount.get(host) || 0) >= blockThreshold) {
        throw new Error(`Polite fetcher halted for ${host}: repeated 403/429 responses`);
      }

      let attempt = 0;
      while (true) {
        const last = hostLastAt.get(host) || 0;
        const targetWait = baseDelayMs + (jitterMs > 0 ? Math.floor(Math.random() * jitterMs) : 0);
        const elapsed = Date.now() - last;
        if (last > 0 && elapsed < targetWait) {
          await sleepFn(targetWait - elapsed);
        }

        const headers = {
          'User-Agent': userAgent,
          'Accept': 'application/json, text/plain, */*',
          ...(init.headers || {}),
        };

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? timeoutMs);
        let res;
        try {
          res = await fetchFn(url, { ...init, headers, signal: controller.signal });
        } finally {
          clearTimeout(timer);
          hostLastAt.set(host, Date.now());
        }

        if (res.status === 403) {
          hostBlockCount.set(host, (hostBlockCount.get(host) || 0) + 1);
          return res;
        }

        if (res.status === 429 || res.status === 503) {
          hostBlockCount.set(host, (hostBlockCount.get(host) || 0) + 1);
          if (attempt < maxRetries && (hostBlockCount.get(host) || 0) < blockThreshold) {
            const retryAfter = parseRetryAfterMs(res.headers?.get?.('retry-after'));
            const waitMs = retryAfter ?? Math.min(45_000, 5000 * (3 ** attempt));
            attempt++;
            await sleepFn(waitMs);
            continue;
          }
          return res;
        }

        if (res.ok) {
          hostBlockCount.set(host, 0);
          if (cacheKey && cacheTtlMs > 0) {
            const body = await res.text();
            cache.set(cacheKey, { ok: true, status: res.status, headers: res.headers, body, at: Date.now() });
            return {
              ok: true,
              status: res.status,
              headers: res.headers,
              text: async () => body,
              json: async () => JSON.parse(body),
              fromCache: false,
            };
          }
        }
        return res;
      }
    });
  }

  return {
    fetch: politeFetch,
    fetchText: async (url, init) => {
      const res = await politeFetch(url, init);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return res.text();
    },
    fetchJson: async (url, init) => {
      const res = await politeFetch(url, init);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return res.json();
    },
    isBlocked: (url) => (hostBlockCount.get(hostOf(url)) || 0) >= blockThreshold,
  };
}
