// @ts-check
/**
 * lib/browser-session.mjs — one headless browser page, shared by the reads
 * that plain HTTP could not do.
 *
 * Some career sites answer a Node or curl request with HTTP 429 and a
 * Cloudflare challenge while a browser on the same address gets the page.
 * Measured 2026-12-24: adobe.wd5 and visa.wd5.myworkdayjobs.com refused every
 * Node request and answered headless Chromium with 200. So the browser is the
 * LAST step, for what the HTTP readers could not get, and one session serves
 * the whole pass: a single page, one request at a time, spaced by `paceMs`.
 *
 * It is a normal page load and nothing more. It never solves a CAPTCHA, never
 * signs in, and never stores cookies: the context is dropped on close(). A
 * site that refuses the browser too is reported as refused.
 *
 * `fetchJson` / `fetchText` run inside the page, on the page's own origin, with
 * the signature and the error fields (`status`, `body`, `retryAfter`,
 * `cfMitigated`) of providers/_http.mjs, so a provider can page a board through
 * them unchanged.
 */

import { LIVENESS_CONTEXT_OPTIONS, installLivenessRouteGuard, rejectPrivateOrInvalid, sleep as defaultSleep } from '../liveness-browser.mjs';
import { browserLaunchOptions } from './browser-launch.mjs';

const NAVIGATION_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_PACE_MS = 1_000;
const MAX_BODY_CHARS = 20_000_000;
// Headers a page may not set, or that would misdescribe the browser sending them.
const BROWSER_OWNED_HEADERS = new Set(['origin', 'referer', 'user-agent', 'host', 'cookie', 'connection', 'content-length', 'accept-encoding']);

/** @param {string} message @param {Record<string, unknown>} fields */
function readError(message, fields) {
  return Object.assign(new Error(message), fields);
}

/** Refuse a private, loopback or non-http(s) address before anything loads it. @param {string} url */
function assertPublicUrl(url) {
  const guard = rejectPrivateOrInvalid(url);
  if (guard) throw readError(guard.reason, { code: guard.code });
}

/** @typedef {ReturnType<typeof createBrowserSession>} BrowserSession */

/**
 * @param {{
 *   loadChromium?: () => Promise<any>,
 *   launchProbe?: any,
 *   paceMs?: number,
 *   sleep?: (ms: number) => Promise<unknown>,
 *   now?: () => number,
 * }} [options]
 */
export function createBrowserSession({
  loadChromium = async () => (await import('./hardened-chromium.mjs')).chromium,
  launchProbe = {},
  paceMs = DEFAULT_PACE_MS,
  sleep = defaultSleep,
  now = () => Date.now(),
} = {}) {
  /** @type {any} */ let browser = null;
  /** @type {any} */ let page = null;
  let lastRequestAt = -Infinity;
  // Every page load and request takes its turn: one page cannot serve two.
  /** @type {Promise<unknown>} */ let tail = Promise.resolve();

  /** @template T @param {() => Promise<T>} job @returns {Promise<T>} */
  const inTurn = (job) => {
    const run = tail.then(job);
    tail = run.catch(() => {});
    return run;
  };

  const pace = async () => {
    const wait = lastRequestAt + paceMs - now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = now();
  };

  // Launched on first use, so a pass with nothing to read never starts Chromium.
  const currentPage = async () => {
    if (page) return page;
    const chromium = await loadChromium();
    browser = await chromium.launch(browserLaunchOptions({ headless: true }, launchProbe));
    const context = await browser.newContext(LIVENESS_CONTEXT_OPTIONS);
    page = await context.newPage();
    await installLivenessRouteGuard(page);
    return page;
  };

  // The page a request is sent from: the board page the provider names as its
  // referer, else the page the caller named, else the site's root.
  const landOn = async (/** @type {string} */ url, /** @type {any} */ opts) => {
    const { origin } = new URL(url);
    const tab = await currentPage();
    try { if (new URL(tab.url()).origin === origin) return tab; } catch { /* about:blank */ }
    const named = [opts.landingUrl, opts.headers?.referer].find((candidate) => {
      try { return new URL(candidate).origin === origin; } catch { return false; }
    });
    await pace();
    // The landing page's own status is not judged: the request below is what
    // the caller asked for, and its answer decides.
    await tab.goto(named ?? `${origin}/`, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
    let landed = '';
    try { landed = new URL(tab.url()).origin; } catch { /* compared below */ }
    if (landed !== origin) throw readError(`browser left ${origin} for ${landed || 'an unreadable page'}`, { code: 'left_origin' });
    return tab;
  };

  const request = (/** @type {string} */ url, /** @type {any} */ opts = {}) => inTurn(async () => {
    assertPublicUrl(url);
    const tab = await landOn(url, opts);
    const headers = Object.fromEntries(Object.entries(opts.headers ?? {})
      .filter(([name]) => !BROWSER_OWNED_HEADERS.has(name.toLowerCase())));
    await pace();
    const answer = await tab.evaluate(async (/** @type {any} */ req) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), req.timeoutMs);
      try {
        const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, redirect: req.redirect, signal: controller.signal });
        return {
          status: res.status,
          ok: res.ok,
          retryAfter: res.headers.get('retry-after'),
          cfMitigated: res.headers.get('cf-mitigated'),
          body: await res.text(),
        };
      } catch (err) {
        return { failed: String(/** @type {any} */ (err)?.message ?? err), timedOut: controller.signal.aborted };
      } finally {
        clearTimeout(timer);
      }
    }, {
      url,
      method: opts.method ?? 'GET',
      headers,
      body: opts.body ?? undefined,
      // 'manual' hides the status and the Location from a page, so it is refused like 'error'.
      redirect: opts.redirect === undefined || opts.redirect === 'follow' ? 'follow' : 'error',
      timeoutMs: opts.timeoutMs ?? REQUEST_TIMEOUT_MS,
    });
    if (answer.failed) throw readError(`browser request failed: ${answer.failed}`, { timedOut: answer.timedOut });
    opts.onResponse?.({ status: answer.status });
    if (!answer.ok) {
      const challenge = answer.cfMitigated ? ` (Cloudflare challenge, cf-mitigated: ${answer.cfMitigated})` : '';
      throw readError(`HTTP ${answer.status} in the browser${challenge}`, {
        status: answer.status,
        body: String(answer.body ?? '').slice(0, 4000),
        retryAfter: answer.retryAfter ?? null,
        ...(answer.cfMitigated ? { cfMitigated: answer.cfMitigated } : {}),
      });
    }
    if (answer.body.length > Math.min(opts.maxBytes ?? MAX_BODY_CHARS, MAX_BODY_CHARS)) {
      throw readError('browser response is larger than the limit', { code: 'response_too_large' });
    }
    return answer.body;
  });

  return {
    /** True once Chromium has been started. */
    get started() { return browser !== null; },
    fetchText: request,
    /** @param {string} url @param {any} [opts] */
    fetchJson: async (url, opts) => JSON.parse(await request(url, opts)),
    /**
     * Run `read` with the page, for a caller that navigates it itself.
     * @template T
     * @param {string} url
     * @param {(page: any) => Promise<T>} read
     * @returns {Promise<T>}
     */
    withPage: (url, read) => inTurn(async () => {
      assertPublicUrl(url);
      const tab = await currentPage();
      await pace();
      return read(tab);
    }),
    async close() {
      const open = browser;
      browser = null;
      page = null;
      if (open) await open.close().catch(() => {});
    },
  };
}
