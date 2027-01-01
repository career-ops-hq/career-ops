// @ts-check
/**
 * lib/read-jd.mjs — read one job description, or say why not. No LLM tokens.
 *
 *   Pass 1, readJdPlain():       the ATS's public API, then the page's own HTML.
 *   Pass 2, readJdsInBrowser():  one headless browser, for what pass 1 missed.
 *
 * A caller with many postings runs pass 1 on all of them first, so Chromium
 * starts only when something was missed, and only for that. In pass 2 every
 * posting gets its own tries: a refusal is waited out and tried again, and never
 * takes another posting's turn away.
 *
 * Both passes answer `{ ok: true, url, title, text, method }` or
 * `{ ok: false, url, code, reason }`. Codes: `closed`, `ambiguous` (the page
 * lists several jobs), `linkedin` (never opened here, AGENTS.md "LinkedIn JD
 * loading guard"), `automation_refused` (a site that does not allow automated
 * access, never opened either), `rate_limited`, `bot_challenge`, `sign_in_required`,
 * `http_error`, `navigation_error`, `moved`, `empty_text`, `no_browser`,
 * `unreadable` (pass 1 found no JD) and the address guard's own codes.
 */

import { existsSync, readFileSync } from 'node:fs';
import { closesPosting, fetchJdViaKnownApi, namesAnotherPosting, normalizeEightfoldJob, normalizeWorkdayJob, readPostingPage, resolveJdApi, staysOnPosting, withApiTextClosure } from '../browser-extract.mjs';
import { rejectPrivateOrInvalid } from '../liveness-browser.mjs';
import { createBrowserSession } from './browser-session.mjs';
import { isRateLimitedError, rateLimitedItem, resolveBrowserRetry, retryRateLimitedBoards } from './deferred-board-retry.mjs';
import { hasJdHeading, wordCount } from './jd-parse.mjs';
import { MIN_PAGE_JD_WORDS, automationRefused, automationRefusedBy, fetchJdFromPage, isLinkedInHost, markCappedAtsText } from './jd-page-fetch.mjs';
import { loadYaml } from './yaml-document.mjs';
import { isCloudflareChallenge } from '../providers/_http.mjs';

/** @typedef {{ ok: true, url: string, title: string, text: string, method: string }} JdRead */
/** @typedef {{ ok: false, url: string, code: string, reason: string, status?: number, retryAfter?: string | null, captcha?: boolean, unsettled?: boolean }} JdMiss */

/** A saved or evaluated JD is read whole, so the cap is generous. */
export const READ_JD_CAP = 20_000;
const TIMEOUT_MS = 15_000;
// Another try after a wait cannot change these.
const FINAL_CODES = new Set(['closed', 'ambiguous', 'linkedin', 'automation_refused', 'bot_challenge', 'sign_in_required', 'moved', 'no_browser', 'blocked_host', 'invalid_url', 'unsupported_protocol']);
// An API description this short may be a stub beside a full one on the page. Not
// one that `textCap` cut short.
const mayBeStub = (/** @type {string} */ text, /** @type {number} */ textCap) => text.length < textCap && wordCount(text) < MIN_PAGE_JD_WORDS;
// Kept pending instead of saving a short API description: the full one is there,
// behind a wall, or the site no longer opens this posting.
const BLOCKED_CODES = new Set(['bot_challenge', 'sign_in_required', 'linkedin', 'automation_refused', 'moved']);
// 4xx answers about the page itself. A 403, 408, 425 or 429 may wear off.
const isLastingStatus = (/** @type {number | undefined} */ status) => status !== undefined && status >= 400 && status < 500 && ![403, 408, 425, 429].includes(status);

/** @returns {JdMiss} */
const miss = (/** @type {string} */ url, /** @type {string} */ code, /** @type {string} */ reason, extra = {}) => ({ ok: false, url, code, reason, ...extra });

/**
 * Whether the browser should be tried for a posting pass 1 could not read. A
 * `bot_challenge` is: Cloudflare challenges plain HTTP on boards that a browser
 * simply opens (adobe.wd5, visa.wd5), and that is what pass 2 is for. A page that
 * asks for a CAPTCHA is not: only a person can pass it.
 * @param {JdMiss} result
 */
export function worthBrowser(result) {
  return !result.captcha && !['closed', 'ambiguous', 'linkedin', 'automation_refused', 'blocked_host', 'invalid_url', 'unsupported_protocol'].includes(result.code);
}

/** Whether a browser miss is tried again after a wait. @param {JdMiss} result */
export function worthRetry(result) {
  return !FINAL_CODES.has(result.code) && !isLastingStatus(result.status);
}

/** @param {string} url @returns {JdMiss | null} */
function refused(url) {
  const guard = rejectPrivateOrInvalid(url);
  if (guard) return miss(url, guard.code, guard.reason);
  if (isLinkedInHost(new URL(url).hostname)) return miss(url, 'linkedin', 'LinkedIn postings are not read automatically: paste the JD or use the employer URL');
  const site = automationRefusedBy(new URL(url).hostname);
  if (site) return requestMiss(url, automationRefused(site));
  return null;
}

/** @param {string} url @param {any} err @returns {JdMiss} */
function requestMiss(url, err) {
  if (FINAL_CODES.has(err?.code)) return miss(url, err.code, String(err.message), { status: err.status, ...(err.captcha && { captcha: true }) });
  const status = typeof err?.status === 'number' ? err.status : undefined;
  const reason = String(err?.message ?? err).split('\n')[0];
  const code = isCloudflareChallenge(err) ? 'bot_challenge' : isRateLimitedError(err) ? 'rate_limited' : status !== undefined ? 'http_error' : 'navigation_error';
  return miss(url, code, reason, { status, retryAfter: err?.retryAfter ?? null });
}

/**
 * Pass 1: no browser. Never throws: a page that breaks a reader is a miss like
 * any other, and costs no other posting its turn.
 * @param {string} url
 * @param {{ textCap?: number, timeoutMs?: number }} [options]
 * @returns {Promise<JdRead | JdMiss>}
 */
export async function readJdPlain(url, options) {
  try {
    return await readPlain(url, options);
  } catch (err) {
    return miss(url, 'unreadable', `the page could not be parsed: ${String(/** @type {any} */ (err)?.message ?? err).split('\n')[0]}`);
  }
}

/** @param {string} url @returns {Promise<JdRead | JdMiss>} */
async function readPlain(url, { textCap = READ_JD_CAP, timeoutMs = TIMEOUT_MS } = {}) {
  const stop = refused(url);
  if (stop) return stop;
  /** @type {any} */ let failure = null;
  // The first failure is the reason, but a challenge says more than any other, and
  // the two that no browser may be sent to the most: a refusal, then a CAPTCHA.
  const weight = (/** @type {any} */ err) => (err?.captcha ? 3 : err?.code === 'automation_refused' ? 2 : err?.code === 'bot_challenge' ? 1 : 0);
  const onFailure = (/** @type {any} */ err) => { if (!failure || weight(err) > weight(failure)) failure = err; };
  const api = await fetchJdViaKnownApi(url, textCap, timeoutMs, { onFailure });
  if (api?.closed) return miss(url, 'closed', api.evidence ?? 'closed');
  /** @type {JdRead | null} */
  const listed = api ? { ok: true, url, title: api.title, text: markCappedAtsText(api.text, textCap), method: `api:${api.ats}` } : null;
  if (listed && !mayBeStub(api.text, textCap)) return listed;

  /** @type {any} */ let page = null;
  try {
    page = await fetchJdFromPage(url, textCap, timeoutMs, { visibleFallback: true, onFailure });
  } catch (err) {
    if (!listed) throw err;
  }
  if (page?.closed) return miss(url, 'closed', page.evidence ?? 'closed');
  // Its page is behind a challenge that a browser may not get, or on a site that is
  // not opened: not settled yet.
  if (listed && !page && BLOCKED_CODES.has(failure?.code)) return requestMiss(url, failure);
  if (listed && !(page?.text?.length > listed.text.length)) return listed;
  if (page?.ambiguous) return miss(url, 'ambiguous', 'the page lists several jobs');
  // Bare page text can be a menu or a cookie notice. With a browser still to
  // come, it is taken only when it has a section a JD has.
  if (page && (page.method !== 'visible-text' || hasJdHeading(page.text))) {
    return { ok: true, url, title: page.title, text: page.text, method: `page:${page.method}` };
  }
  if (listed) return listed;
  return failure ? requestMiss(url, failure) : miss(url, 'unreadable', 'no job description in the page HTML');
}

/** Pass 2 for one posting, one try. @param {string} url @param {import('./browser-session.mjs').BrowserSession} session @returns {Promise<JdRead | JdMiss>} */
export async function readJdInBrowser(url, session, { textCap = READ_JD_CAP, timeoutMs = TIMEOUT_MS, pageOnly = false } = {}) {
  const stop = refused(url);
  if (stop) return stop;
  // `pageOnly`: the caller already asked the ATS API and wants the page itself.
  const api = pageOnly ? null : resolveJdApi(url);
  /** @type {JdRead | null} */ let listed = null;
  try {
    if (api?.ats === 'workday' || api?.ats === 'eightfold') {
      // The same JSON endpoint pass 1 was refused on, asked from the site's own page.
      const json = await session.fetchJson(api.apiUrl, { headers: { accept: 'application/json' }, landingUrl: url, timeoutMs, redirect: 'error' }); // a redirect would answer for another posting
      const job = withApiTextClosure(api.ats === 'workday'
        ? normalizeWorkdayJob(json, url, textCap)
        : normalizeEightfoldJob(json, /** @type {any} */ (api).parts.id, url, textCap), url, api.ats);
      if (job?.closed) return miss(url, 'closed', job.evidence ?? 'closed');
      if (job?.text) {
        listed = { ok: true, url, title: job.title ?? '', text: markCappedAtsText(job.text, textCap), method: `browser:${api.ats}` };
        if (!mayBeStub(job.text, textCap)) return listed;
      }
      // On another site with an Eightfold-shaped path, go on to the page.
      if (!listed && api.ats === 'workday') return miss(url, 'empty_text', 'Workday returned no description');
    }
  } catch (err) {
    if (api?.ats === 'workday' || isRateLimitedError(err) || FINAL_CODES.has(/** @type {any} */ (err)?.code)) return requestMiss(url, err);
  }
  const page = await readRendered(url, session, { textCap, timeoutMs, pageOnly });
  // A short description from the API stays, unless the page has more, says
  // closed, or is blocked.
  // Nor is it taken for a page whose own text was still arriving.
  if (listed && !(page.ok ? page.text.length > listed.text.length : page.unsettled || page.code === 'closed' || BLOCKED_CODES.has(page.code))) return listed;
  return page;
}

/** The JD as the page shows it. @param {string} url @param {import('./browser-session.mjs').BrowserSession} session @param {{ textCap: number, timeoutMs: number, pageOnly: boolean }} options @returns {Promise<JdRead | JdMiss>} */
async function readRendered(url, session, { textCap, timeoutMs, pageOnly }) {
  try {
    const { result, failure, documentUrl, documentStatus = 0, retryAfter = null, ambiguous } = await session.withPage(url, (page, report) => readPostingPage(page, url, { onAnswer: report, maxChars: textCap, timeout: timeoutMs, settle: true, embeds: !pageOnly }));
    const moved = () => miss(url, 'moved', `the site opened ${documentUrl} instead of the posting`);
    // Another posting being closed, or empty, says nothing about this one.
    const elsewhere = documentUrl && (failure?.code === 'unavailable' ? !closesPosting(url, documentUrl) : failure?.code === 'empty_text' && namesAnotherPosting(url, documentUrl));
    // A closure notice on a 429 or 5xx page is not final, wherever it was read: its
    // wording can be the outage's. The status check below answers for it.
    const outage = failure?.code === 'unavailable' && (failure.status === 429 || failure.status >= 500);
    if (elsewhere && !outage) return moved();
    // Nor does what a page of several jobs says.
    const unclear = ambiguous && (!failure || failure.code === 'unavailable' || failure.code === 'empty_text');
    if (failure && !failure.unsettled && !unclear && !outage) return miss(url, failure.code === 'unavailable' ? 'closed' : failure.code, failure.error, { status: failure.status ?? (failure.code === 'rate_limited' ? documentStatus : undefined), retryAfter });
    // A long maintenance or error page is not the posting, and once saved it
    // would keep the real one from being read.
    if (documentStatus >= 400) return miss(url, documentStatus === 429 ? 'rate_limited' : 'http_error', `HTTP ${documentStatus} instead of the posting`, { status: documentStatus, retryAfter });
    // The text is kept under `url`, so the page it came from must be shown to be
    // that posting: a slug redirected to another job looks like any other page.
    if (documentUrl && !staysOnPosting(url, documentUrl)) return moved();
    if (unclear) return miss(url, 'ambiguous', 'the page describes several jobs, or another one');
    if (failure?.unsettled) return miss(url, failure.code, failure.error, { unsettled: true });
    if (wordCount(result.text) < MIN_PAGE_JD_WORDS) return miss(url, 'empty_text', `only ${wordCount(result.text)} words on the page`);
    return { ok: true, url, title: result.title ?? '', text: markCappedAtsText(result.text, textCap), method: 'browser:page' };
  } catch (err) {
    return requestMiss(url, err);
  }
}

/**
 * Pass 2 for every posting pass 1 missed: a first try for each, then the ones
 * still worth it again after each wait (`browser_retry`). A job marked `oneTry`
 * gets the first try only: Cloudflare already challenged its plain request, and
 * asking again and again is what a challenge is there to stop.
 *
 * @template {{ url: string, oneTry?: boolean }} J
 * @param {J[]} jobs
 * @param {{
 *   policy?: ReturnType<typeof resolveBrowserRetry>,
 *   session?: any,
 *   onResult?: (job: J, result: JdRead | JdMiss) => void | Promise<void>,
 *   onWait?: (job: J, result: JdMiss) => void,
 *   log?: (line: string) => void,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<unknown>,
 *   textCap?: number,
 *   pageOnly?: boolean,
 *   launchProbe?: any,
 * }} [options] `onResult` runs once per posting: when it is read, or given up on.
 *   `onWait` runs each time it is refused and left for another try.
 */
export async function readJdsInBrowser(jobs, { policy = resolveBrowserRetry(undefined), session, onResult = () => {}, onWait = () => {}, log = () => {}, now, sleep, textCap, pageOnly, launchProbe } = {}) {
  if (jobs.length === 0) return;
  const browser = session ?? createBrowserSession({ launchProbe });
  /** @type {Map<J, JdMiss>} */ const waiting = new Map();
  /** @type {any[]} */ const queue = jobs.map((job) => rateLimitedItem(job, null, 0));
  /** @type {JdMiss | null} */ let noBrowser = null;
  try {
    await retryRateLimitedBoards({
      queue,
      policy,
      log,
      ...(now ? { now } : {}),
      ...(sleep ? { sleep } : {}),
      nameOf: (/** @type {J} */ job) => (URL.canParse(job.url) ? new URL(job.url).hostname : job.url),
      describe: (count, round, rounds, waitS, names) => `reading ${count} JD(s) in a headless browser, try ${round} of ${rounds}${waitS > 0 ? ` in ${waitS}s` : ''}: ${names}`,
      runBoard: async (/** @type {J} */ job) => {
        const read = noBrowser ? { ...noBrowser, url: job.url } : await readJdInBrowser(job.url, browser, { textCap, pageOnly });
        // Nothing opened a page because Chromium itself did not start: that is
        // one setup problem, not a verdict on each posting.
        if (!read.ok && !noBrowser && !browser.started && worthRetry(read)) {
          noBrowser = miss(job.url, 'no_browser', `Chromium did not start (npx playwright install chromium): ${read.reason}`);
          return onResult(job, noBrowser);
        }
        if (read.ok || job.oneTry || !worthRetry(read)) {
          waiting.delete(job);
          return onResult(job, read);
        }
        waiting.set(job, read);
        onWait(job, read);
        queue.push(rateLimitedItem(job, read, now ? now() : Date.now()));
      },
    });
    for (const [job, read] of waiting) await onResult(job, read);
  } finally {
    if (!session) await browser.close();
  }
}

/** portals.yml `browser_retry`; the defaults when there is no readable file. */
export function loadBrowserRetry(/** @type {string} */ portalsPath, warn = (/** @type {string} */ _m) => {}) {
  /** @type {any} */ let config = null;
  if (existsSync(portalsPath)) {
    try { config = loadYaml(readFileSync(portalsPath, 'utf-8')); } catch (err) { warn(`${portalsPath} is not readable (${/** @type {any} */ (err).message.split('\n')[0]}); using the browser_retry defaults`); }
  }
  return resolveBrowserRetry(config?.browser_retry, warn);
}
