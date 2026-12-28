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
 * site that refuses the browser too is reported as refused. LinkedIn is never
 * reached, not even by a redirect: its own egress filter refuses those hosts.
 *
 * `fetchJson` / `fetchText` run on the page's own origin, but in a JavaScript
 * world of their own, so the page's scripts cannot change an answer. They have
 * the signature and the error fields (`status`, `body`, `retryAfter`,
 * `cfMitigated`) of providers/_http.mjs, so a provider can page a board through
 * them unchanged.
 *
 * A `host_pacing` rate covers the page loads and requests asked of this session.
 * What a loaded page fetches for itself is not spaced: holding back its scripts
 * would only make the page time out.
 */

import { LIVENESS_CONTEXT_OPTIONS, installLivenessRouteGuard, rejectPrivateOrInvalid, sleep as defaultSleep } from '../liveness-browser.mjs';
import { browserLaunchOptions } from './browser-launch.mjs';
import { egressLaunchOptions, startEgressProxy } from './egress-proxy.mjs';
import { isLinkedInHost } from './jd-page-fetch.mjs';
import { hostFamily, isFamilyRateLimitStatus, paceHost } from '../providers/_host-pacing.mjs';
import { parseRetryAfterMs } from '../providers/_http.mjs';
import { isChallengeHtml, isChallengePage } from './challenge-page.mjs';

const NAVIGATION_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_PACE_MS = 1_000;
const MAX_BODY_BYTES = 20_000_000;
// An error page is only a diagnostic, so little of it is read.
const MAX_ERROR_BYTES = 16_000;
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

/**
 * tab.evaluate(), out of reach of the page's scripts: they may have replaced
 * fetch() or JSON in the page's own world, never in an isolated one.
 *
 * @param {any} tab @param {Function} fn @param {unknown} arg
 */
async function evaluateIsolated(tab, fn, arg) {
  const cdp = await tab.context().newCDPSession(tab);
  try {
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'career-ops' });
    const { result, exceptionDetails } = await cdp.send('Runtime.callFunctionOn', {
      functionDeclaration: String(fn), arguments: [{ value: arg }], executionContextId, awaitPromise: true, returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  } finally {
    await cdp.detach().catch(() => {});
  }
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
  /** @type {any} */ let filter = null;
  let launched = false;
  // The page tried to go to LinkedIn; the filter refused the connection.
  let towardLinkedIn = false;
  // The open page is not one a request may be sent from: a CAPTCHA, or whatever
  // a withPage() caller left there. The next request loads its own page.
  let stale = false;
  let lastRequestAt = -Infinity;
  // Every page load and request takes its turn: one page cannot serve two.
  /** @type {Promise<unknown>} */ let tail = Promise.resolve();

  /** @template T @param {() => Promise<T>} job @returns {Promise<T>} */
  const inTurn = (job) => {
    const run = tail.then(job);
    tail = run.catch(() => {});
    return run;
  };

  // The session's own spacing, then the slot of a host family that portals.yml
  // paces (`host_pacing`): the plain requests before these spent the same budget.
  // Returns how to report the answer to that budget.
  const pace = async (/** @type {string} */ url) => {
    const wait = lastRequestAt + paceMs - now();
    if (wait > 0) await sleep(wait);
    const { hostname } = new URL(url);
    const family = await paceHost(hostname);
    lastRequestAt = now();
    // `from`: the address that answered, when a redirect may have changed it.
    // Another family's answer says nothing about this budget.
    return (/** @type {{ url?: string, status?: number, challenged?: boolean, retryAfter?: string | null }} */ { url: from = url, status = 0, challenged = false, retryAfter = null }) => {
      if (!URL.canParse(from) || hostFamily(new URL(from).hostname) !== hostFamily(hostname)) return;
      if (challenged || status === 429 || isFamilyRateLimitStatus(hostname, status)) family?.onRateLimited(parseRetryAfterMs(retryAfter));
      else if (status >= 200 && status < 300) family?.onSuccess();
    };
  };

  // Launched on first use, so a pass with nothing to read never starts Chromium.
  const currentPage = async () => {
    if (page) return page;
    const chromium = await loadChromium();
    // The same rule as the plain requests this stands in for (providers/_http.mjs):
    // the user's proxy carries the traffic only when they said it may.
    const env = process.env.CAREER_OPS_TRUST_PROXY_EGRESS === '1' ? process.env : {};
    const proxy = await startEgressProxy({ refuseHost: isLinkedInHost, env });
    let opened;
    try {
      opened = await chromium.launch(await egressLaunchOptions(browserLaunchOptions({ headless: true }, launchProbe), { proxy }));
    } catch (err) {
      void proxy.close();
      throw err;
    }
    launched = true;
    // Kept only once the page is ready and guarded; a half-made one is closed
    // here, since the next read launches its own.
    try {
      const context = await opened.newContext({ ...LIVENESS_CONTEXT_OPTIONS, serviceWorkers: 'block' }); // a worker could answer for the site
      const tab = await context.newPage();
      await installLivenessRouteGuard(tab);
      // Fires for every redirect hop, which a route handler does not see.
      tab.on?.('request', (/** @type {any} */ req) => {
        try {
          if (req.isNavigationRequest() && req.frame() === tab.mainFrame() && isLinkedInHost(new URL(req.url()).hostname)) towardLinkedIn = true;
        } catch { /* a frame that is gone */ }
      });
      browser = opened;
      filter = proxy;
      page = tab;
      return tab;
    } catch (err) {
      await opened.close().catch(() => {});
      void proxy.close();
      throw err;
    }
  };

  /** Run one page load, and name a trip to LinkedIn as that. @template T @param {() => Promise<T>} load @returns {Promise<T>} */
  const offLinkedIn = async (load) => {
    towardLinkedIn = false;
    try {
      const out = await load();
      if (!towardLinkedIn) return out;
    } catch (err) {
      if (!towardLinkedIn) throw err;
    }
    throw readError('the site sends this address to LinkedIn, which is not opened automatically', { code: 'linkedin' });
  };

  // Judged by the page's own title and text, blank when they cannot be read, and
  // by the header Cloudflare puts on a challenge. A plain 429 is not one.
  const refuseCaptcha = async (/** @type {any} */ tab, /** @type {any} */ response = null) => {
    const title = await tab.title?.().catch(() => '') ?? '';
    const text = await tab.innerText?.('body', { timeout: 2_000 }).catch(() => '') ?? '';
    stale = isChallengePage({ title, text }) || Boolean(response?.headers?.()['cf-mitigated']);
    if (stale) throw readError('the site shows a CAPTCHA or a Cloudflare challenge, which only a person can pass', { code: 'bot_challenge' });
  };

  // The page a request is sent from: the board page the provider names as its
  // referer, else the page the caller named, else the site's root.
  const landOn = async (/** @type {string} */ url, /** @type {any} */ opts) => {
    const { origin } = new URL(url);
    const tab = await currentPage();
    let here = '';
    try { here = new URL(tab.url()).origin; } catch { /* about:blank */ }
    if (here === origin && !stale) {
      await refuseCaptcha(tab);
      return tab;
    }
    const named = [opts.landingUrl, opts.headers?.referer].find((candidate) => {
      try { return new URL(candidate).origin === origin; } catch { return false; }
    });
    const report = await pace(url);
    // The landing page's own status is not judged: the request below is what
    // the caller asked for, and its answer decides.
    const response = await offLinkedIn(() => tab.goto(named ?? `${origin}/`, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS }));
    let landed = '';
    try { landed = new URL(tab.url()).origin; } catch { /* compared below */ }
    if (landed !== origin) throw readError(`browser left ${origin} for ${landed || 'an unreadable page'}`, { code: 'left_origin' });
    const answer = { status: response?.status?.(), retryAfter: response?.headers?.()['retry-after'] };
    try {
      await refuseCaptcha(tab, response);
    } catch (err) {
      report({ ...answer, challenged: true });
      throw err;
    }
    report(answer);
    return tab;
  };

  const request = (/** @type {string} */ url, /** @type {any} */ opts = {}, /** @type {(body: string) => any} */ parse = (body) => body) => inTurn(async () => {
    assertPublicUrl(url);
    const tab = await landOn(url, opts);
    const headers = Object.fromEntries(Object.entries(opts.headers ?? {})
      .filter(([name]) => !BROWSER_OWNED_HEADERS.has(name.toLowerCase())));
    const report = await pace(url);
    const answer = await evaluateIsolated(tab, async (/** @type {any} */ req) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), req.timeoutMs);
      // Filled when the headers arrive, so a body that fails keeps the status.
      /** @type {any} */ let head = {};
      try {
        const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, redirect: req.redirect, signal: controller.signal });
        head = {
          status: res.status,
          ok: res.ok,
          retryAfter: res.headers.get('retry-after'),
          cfMitigated: res.headers.get('cf-mitigated'),
        };
        const limit = res.ok ? req.maxBytes : req.maxErrorBytes;
        const reader = res.body?.getReader();
        const decoder = new TextDecoder();
        let body = '';
        let bytes = 0;
        while (reader) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > limit) {
            reader.cancel().catch(() => {});
            // A cut-off answer is no answer; a cut-off error page still names the error.
            if (res.ok) return { ...head, tooLarge: true };
            body += decoder.decode(value.subarray(0, value.byteLength - (bytes - limit)));
            break;
          }
          body += decoder.decode(value, { stream: true });
        }
        return { ...head, body: body + decoder.decode() };
      } catch (err) {
        return { ...head, failed: String(/** @type {any} */ (err)?.message ?? err), timedOut: controller.signal.aborted };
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
      maxBytes: Math.min(opts.maxBytes ?? MAX_BODY_BYTES, MAX_BODY_BYTES),
      maxErrorBytes: MAX_ERROR_BYTES,
    });
    const requestFailed = () => readError(`browser request failed: ${answer.failed}`, { code: 'request_failed', timedOut: answer.timedOut });
    if (answer.status === undefined) throw requestFailed();
    opts.onResponse?.({ status: answer.status });
    // The header names a challenge whatever the status; a body is read as one
    // only on an error, or when it is not what was asked for: `parse` refuses it.
    /** @type {any} */ let parsed;
    /** @type {unknown} */ let unreadable = null;
    if (answer.ok && !answer.failed && !answer.tooLarge) {
      try { parsed = parse(answer.body); } catch (err) { unreadable = err; }
    }
    const walled = Boolean(answer.cfMitigated) || ((!answer.ok || unreadable !== null) && isChallengeHtml(answer.body));
    report({ status: answer.status, challenged: walled, retryAfter: answer.retryAfter });
    if (!answer.ok || walled) {
      const challenge = answer.cfMitigated ? ` (Cloudflare challenge, cf-mitigated: ${answer.cfMitigated})` : walled ? ' (CAPTCHA page)' : '';
      throw readError(`HTTP ${answer.status} in the browser${challenge}`, {
        status: answer.status,
        body: String(answer.body ?? '').slice(0, 4000),
        retryAfter: answer.retryAfter ?? null,
        ...(answer.cfMitigated ? { cfMitigated: answer.cfMitigated } : {}),
        ...(walled ? { code: 'bot_challenge' } : {}),
      });
    }
    if (answer.failed) throw requestFailed();
    if (answer.tooLarge) {
      throw readError('browser response is larger than the limit', { code: 'response_too_large' });
    }
    if (unreadable) throw unreadable;
    return parsed;
  });

  return {
    /** True once Chromium has been started. */
    get started() { return launched; },
    /** @param {string} url @param {any} [opts] @returns {Promise<string>} */
    fetchText: (url, opts) => request(url, opts),
    /** @param {string} url @param {any} [opts] */
    fetchJson: (url, opts) => request(url, opts, JSON.parse),
    /**
     * Run `read` with the page, for a caller that navigates it itself. Only `read`
     * sees the site's answer, so it passes that to `report`, for the host's budget.
     * @template T
     * @param {string} url
     * @param {(page: any, report: Awaited<ReturnType<typeof pace>>) => Promise<T>} read
     * @returns {Promise<T>}
     */
    withPage: (url, read) => inTurn(async () => {
      assertPublicUrl(url);
      const tab = await currentPage();
      const report = await pace(url);
      // The caller judges what it reads there. A later request must not be judged
      // by it, whether or not the read worked.
      stale = true;
      return offLinkedIn(() => read(tab, report));
    }),
    async close() {
      const [open, proxy] = [browser, filter];
      browser = null;
      filter = null;
      page = null;
      stale = false;
      if (open) await open.close().catch(() => {});
      // Not awaited: a tunnel whose site never hangs up keeps it from settling.
      // It holds nothing open (lib/egress-proxy.mjs).
      if (proxy) void proxy.close();
    },
  };
}
