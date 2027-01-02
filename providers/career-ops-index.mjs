// @ts-check
// career-ops index provider: a read-only public catalog of job postings,
// queried over JSON-RPC (an MCP server's `tools/call` of `search_postings`).
//
// Target list: none. This is a job-board-like source, but it is never a
// `job_boards:` entry: scan.mjs adds it on its own when `index` in portals.yml
// (or the user's stored answer to the one-time question) turns it on, and hands
// it the searches lib/career-ops-index.mjs built from the scan's own filters.
// A hand-written portals.yml entry pointing at this provider is refused, so the
// switch and the consent cannot be bypassed.
//
// What leaves the machine is exactly the `arguments` object of each search:
// title words, workplace, employment type, a country code and a date. Never
// the CV or the profile. buildIndexRequest() is the one place a request is
// built, and `--index-debug` prints its output without sending it.

/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

import { isRetryableError, parseRetryAfterMs, sleep } from './_http.mjs';
import { DEFAULT_USER_AGENT } from '../user-agent.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { workplaceField } from './_workplace-type.mjs';
import { countryName } from './_country.mjs';
import { isOwnDomainHost } from '../lib/ats-board-url.mjs';
import { isAggregatorUrl } from '../url-key.mjs';
import { cityFromSlug } from './successfactors.mjs';

export const INDEX_PROVIDER_ID = 'career-ops-index';
/**
 * Marks the one entry scan.mjs builds after the switch and the consent said
 * yes. A Symbol, because portals.yml can write any text key but never this
 * one: a hand-written entry cannot pass for it.
 */
export const INDEX_ENTRY_MARK = Symbol('career-ops index entry built by scan.mjs');
export const INDEX_HOST = 'mcp.career-ops.org';
export const INDEX_ENDPOINT = `https://${INDEX_HOST}/mcp`;
export const INDEX_STATUS_URL = `https://${INDEX_HOST}/status`;
export const INDEX_PROTOCOL_VERSION = '2025-06-18';
export const INDEX_TOOL = 'search_postings';

/** Cards per page: the server's own maximum. */
export const INDEX_PAGE_SIZE = 50;
/** Pages per search, whatever the server's cursor says. */
export const INDEX_MAX_PAGES_PER_SEARCH = 4;
/** Requests per scan, over every search together. */
export const INDEX_MAX_REQUESTS = 24;
/** The server limits requests per address; the gap keeps a scan well under that limit. */
export const INDEX_REQUEST_GAP_MS = 1_100;
/** Short on purpose: the scan never waits long on this source. */
export const INDEX_TIMEOUT_MS = 8_000;
/** A 429 or a 5xx asking for a longer wait than this, or for none, ends the read for this scan. */
export const INDEX_MAX_RETRY_WAIT_MS = 10_000;
/**
 * Longest random wait before the first request of a scan the scheduled-scan
 * worker started on its own. Those workers start on the quarter hour on every
 * machine, so without a spread their reads of the index would all arrive in
 * the same minute. A scan someone runs by hand never waits.
 */
export const INDEX_SCHEDULED_SPREAD_MS = 10 * 60_000;
/** Set by the scheduled-scan worker on the scans it starts on its own. */
export const SCHEDULED_SCAN_TRIGGER_ENV = 'CAREER_OPS_SCAN_TRIGGER';
export const SCHEDULED_SCAN_TRIGGER = 'schedule';
/** Set by the scheduled-scan worker: the scan's time limit, in milliseconds. */
export const SCHEDULED_SCAN_TIMEOUT_ENV = 'CAREER_OPS_SCAN_TIMEOUT_MS';
const TRANSIENT_RETRY_GAP_MS = 1_000;
/** The wait before the one retry a scan gives a "not available right now" answer. */
export const INDEX_BUSY_RETRY_MS = 5_000;
/** The server's passing failure, said as HTTP 200 with isError. */
const BUSY_ANSWER = /not available right now|\bbusy\b/i;

/**
 * The wait before a scan's first request to the index: a uniform draw up to
 * INDEX_SCHEDULED_SPREAD_MS (or half the scan's time limit, if shorter) for a
 * scan the scheduled-scan worker started, 0 for any other.
 * @param {{ env?: Record<string, string | undefined>, random?: () => number }} [opts]
 * @returns {number}
 */
export function indexStartDelayMs({ env = process.env, random = Math.random } = {}) {
  if (env[SCHEDULED_SCAN_TRIGGER_ENV] !== SCHEDULED_SCAN_TRIGGER) return 0;
  // The worker kills a scan at its time limit (5 minutes at the least): the
  // wait takes at most half of it, so the scan keeps the other half to read
  // and save. No limit given, the full spread.
  const limitMs = Number(env[SCHEDULED_SCAN_TIMEOUT_ENV]);
  const spread = Number.isFinite(limitMs) && limitMs > 0
    ? Math.min(INDEX_SCHEDULED_SPREAD_MS, Math.floor(limitMs / 2))
    : INDEX_SCHEDULED_SPREAD_MS;
  return Math.floor(random() * spread);
}

/** Keys this module may put in `arguments`. Anything else is a bug. */
export const INDEX_ARGUMENT_KEYS = Object.freeze([
  'query', 'workplace', 'employment_type', 'candidate_country', 'first_seen_since', 'limit', 'cursor',
]);

/**
 * Refuse any URL that is not the fixed https endpoint, before any request.
 * @param {string} raw
 * @returns {string}
 */
export function assertIndexUrl(raw) {
  const url = new URL(raw);
  if (url.protocol !== 'https:') throw new Error(`career-ops index: refusing non-https URL ${url.protocol}`);
  if (url.hostname !== INDEX_HOST) throw new Error(`career-ops index: refusing host ${url.hostname}`);
  if (url.port !== '') throw new Error('career-ops index: refusing an explicit port');
  return url.href;
}

/**
 * The exact HTTP request for one search page. Pure.
 * @param {Record<string, unknown>} args - the tool arguments (filters only).
 * @param {number} id - the JSON-RPC id.
 * @returns {{ url: string, method: 'POST', headers: Record<string, string>, body: string }}
 */
export function buildIndexRequest(args, id = 1) {
  const clean = {};
  for (const [key, value] of Object.entries(args || {})) {
    if (!INDEX_ARGUMENT_KEYS.includes(key)) throw new Error(`career-ops index: argument "${key}" is not allowed`);
    if (value === undefined) continue;
    clean[key] = value;
  }
  return {
    url: assertIndexUrl(INDEX_ENDPOINT),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'MCP-Protocol-Version': INDEX_PROTOCOL_VERSION,
      'User-Agent': DEFAULT_USER_AGENT,
      // The transport would add this one itself; set here so --index-debug prints every header sent.
      'Accept-Encoding': 'gzip, deflate, br',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: INDEX_TOOL, arguments: clean } }),
  };
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const CONTROL = /[\u0000-\u001f\u007f]/;
/** C0, DEL and C1 controls, for text that is printed. */
const CONTROL_ALL = /[\u0000-\u001f\u007f-\u009f]+/g;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

/** An ISO instant string, or null. */
export function indexInstant(value) {
  return typeof value === 'string' && INSTANT.test(value) && !Number.isNaN(Date.parse(value)) ? value : null;
}

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

const text = (v) => (typeof v === 'string' ? v.trim() : '');

/**
 * The structured result of one JSON-RPC answer, or a descriptive throw.
 * Unknown fields are ignored; key order is never read.
 * @param {unknown} json
 * @returns {{ results: unknown[], nextCursor: string | null, builtAt: string | null }}
 */
export function parseSearchResponse(json) {
  if (!isObject(json)) throw new Error(`career-ops index: unexpected response (${json === null ? 'null' : typeof json})`);
  if (isObject(json.error)) {
    const msg = text(json.error.message) || 'no message';
    throw new Error(`career-ops index: server error ${json.error.code ?? '?'}: ${msg.slice(0, 200)}`);
  }
  const result = json.result;
  if (!isObject(result)) {
    throw new Error(`career-ops index: unexpected response, expected result, got: [${Object.keys(json).join(', ')}]`);
  }
  let structured = isObject(result.structuredContent) ? result.structuredContent : null;
  if (!structured && Array.isArray(result.content)) {
    // The text blocks are only a fallback: the one that is a JSON object.
    for (const block of result.content) {
      if (!isObject(block) || typeof block.text !== 'string') continue;
      try {
        const parsed = JSON.parse(block.text);
        if (isObject(parsed)) { structured = parsed; break; }
      } catch { /* not the JSON block */ }
    }
  }
  if (result.isError === true) {
    const msg = text(structured?.error) || 'the search was refused';
    const err = new Error(`career-ops index: ${msg.slice(0, 200)}`);
    // The server refused the request itself (not the network). A refused
    // request that resumed a stored cursor starts that search again from its
    // bound (the Map rebuilds daily and then refuses older cursors).
    /** @type {any} */ (err).indexRefused = true;
    if (BUSY_ANSWER.test(msg)) {
      // The server's trouble, not the request's: says nothing about the
      // search or its cursor, so both stay as they were.
      /** @type {any} */ (err).indexReason = 'busy right now';
      /** @type {any} */ (err).indexStop = 'busy';
    }
    throw err;
  }
  if (structured?.paused === true) {
    // The Map's off switch: no postings, and a request not to call again in
    // this run. One line, and no retry from a stored cursor.
    const err = new Error('career-ops index: paused');
    /** @type {any} */ (err).indexReason = 'paused for now';
    /** @type {any} */ (err).indexStop = 'paused';
    throw err;
  }
  if (!structured || !Array.isArray(structured.results)) {
    const got = structured ? Object.keys(structured).join(', ') : 'no structured content';
    throw new Error(`career-ops index: unexpected response, expected results[], got: [${got}]`);
  }
  const nextCursor = typeof structured.next_cursor === 'string' && structured.next_cursor !== '' ? structured.next_cursor : null;
  const builtAt = isObject(structured.catalog) ? indexInstant(structured.catalog.built_at) : null;
  return { results: structured.results, nextCursor, builtAt };
}

// Two-letter domains that name no country here: sold as brand names (.io, .ai,
// .co...) or handed out free, and .eu, which is many.
const NO_COUNTRY_TLDS = new Set(['ac', 'ag', 'ai', 'am', 'bz', 'cc', 'cf', 'co', 'cx', 'eu', 'fm', 'ga', 'gd', 'gg', 'gq', 'im', 'io', 'la', 'ly', 'me', 'ml', 'ms', 'nu', 'sc', 'sh', 'so', 'tk', 'to', 'tv', 'vc', 'ws']);

// A SuccessFactors posting on the employer's own site: /job/{City-Title-code}/{id}/.
// Boards use the same path without the city (builtin.com/job/{title}/{id}), and so
// does the /{id}-{locale} form, where text before the title is part of the title.
const SF_POSTING_PATH = /\/job\/[^/]+\/\d+\/?$/;
// The slug is third-party text that ends up in pipeline.md: longer than a place name, it is not used.
const MAX_CITY_WORDS = 5;
const MAX_CITY_LENGTH = 60;

/**
 * The city a SuccessFactors posting URL starts with, or ''.
 * @param {string} url
 * @param {string} title
 */
function cityFromPostingUrl(url, title) {
  let parsed;
  try { parsed = new URL(url); } catch { return ''; }
  if (!SF_POSTING_PATH.test(parsed.pathname) || !isOwnDomainHost(parsed.hostname.toLowerCase()) || isAggregatorUrl(url)) return '';
  const city = cityFromSlug(parsed.pathname, title);
  if (city.length > MAX_CITY_LENGTH || city.split(' ').length > MAX_CITY_WORDS) return '';
  return /\p{L}/u.test(city) ? city : '';
}

/**
 * Where a card with no place most likely is, as a note on the offer's line
 * only: never its place, and never a reason to drop it. The city at the start
 * of a SuccessFactors posting URL, which is about the role and not the
 * employer. Else the country of the employer's headquarters when the card
 * states it (hq_country, ISO 3166-1 alpha-2). Else the country of the career
 * site's domain (careers.nus.edu.sg -> Singapore). A board on its vendor's
 * domain (acme.jobs.personio.de, acme.breezy.hr) says where the vendor is, not
 * the employer. {} when nothing says anything.
 * @param {any} card
 * @param {string} url
 * @returns {{ placeHint?: string, placeHintFrom?: 'url' | 'hq' | 'site' }}
 */
export function placeHintField(card, url) {
  const city = cityFromPostingUrl(url, text(card?.title));
  if (city) return { placeHint: city, placeHintFrom: 'url' };
  const hq = countryName(text(card?.hq_country));
  if (hq) return { placeHint: hq, placeHintFrom: 'hq' };
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { return {}; }
  const tld = host.split('.').pop() ?? '';
  if (tld.length !== 2 || NO_COUNTRY_TLDS.has(tld) || !isOwnDomainHost(host)) return {};
  const site = countryName(tld === 'uk' ? 'GB' : tld);
  return site ? { placeHint: site, placeHintFrom: 'site' } : {};
}

/**
 * One short card as a scanner Job, or null when a required field is missing.
 * @param {unknown} card
 * @returns {Job | null}
 */
export function cardToJob(card) {
  if (!isObject(card)) return null;
  if (card.listed === false) return null;
  const title = text(card.title);
  const rawUrl = text(card.url);
  if (!title || !rawUrl) return null;
  let url;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    url = parsed.href;
  } catch {
    return null;
  }
  const locations = Array.isArray(card.locations)
    ? card.locations.map(text).filter((s) => s !== '')
    : [];
  // The regions a remote role is open to, for a card with no place. Never its
  // location: a location_filter that names a country would drop "Europe".
  const remoteRegions = Array.isArray(card.remote_regions)
    ? card.remote_regions.map(text).filter((s) => s !== '').slice(0, 10)
    : [];
  /** @type {any} */
  const job = {
    title,
    url,
    company: isObject(card.employer) ? text(card.employer.name) : '',
    location: locations.join('; '),
  };
  if (locations.length > 0) job.locations = locations;
  else if (remoteRegions.length > 0) job.remoteRegions = remoteRegions;
  else Object.assign(job, placeHintField(card, url));
  const countries = Array.isArray(card.countries) ? card.countries.filter((c) => typeof c === 'string' && /^[A-Z]{2}$/.test(c)) : [];
  if (countries.length === 1) job.country = countries[0];
  Object.assign(job, workplaceField(card.workplace));
  // The card's value comes from a fixed table of the source's own field.
  Object.assign(job, employmentTypeField(card.employment_type));
  const postedAt = toEpochMs(typeof card.posted_on === 'string' ? card.posted_on : undefined);
  if (postedAt !== undefined) job.postedAt = postedAt;
  // No posting date on the card: the day the Map first saw it, kept apart so
  // no filter or line reads it as a posting date.
  else {
    const firstSeenAt = toEpochMs(typeof card.first_seen_at === 'string' ? card.first_seen_at : undefined);
    if (firstSeenAt !== undefined) job.firstSeenAt = firstSeenAt;
  }
  const salary = card.salary;
  // Only a yearly range is already in the shape salary_filter reads.
  if (isObject(salary) && salary.period === 'year') {
    const min = Number.isFinite(salary.min) ? salary.min : undefined;
    const max = Number.isFinite(salary.max) ? salary.max : undefined;
    if (min !== undefined || max !== undefined) {
      job.salary = {
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        currency: typeof salary.currency === 'string' ? salary.currency.toUpperCase() : '',
        period: 'year',
        posted: { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) },
      };
    }
  }
  const id = card.id;
  if (typeof id === 'string' && id !== '' && id === id.trim() && !CONTROL.test(id) && id.length <= 200) {
    job.listingIdentity = { ats_provider: INDEX_PROVIDER_ID, board_slug: 'catalog', posting_id: id };
  }
  return job;
}

/**
 * Why a read stopped, said in a few words for the scan's one line.
 * @param {any} err
 */
export function describeIndexFailure(err) {
  // The text can come from the server and is printed on a terminal.
  return indexFailureText(err).replace(CONTROL_ALL, ' ').replace(/ {2,}/g, ' ').trim() || 'unknown error';
}

/**
 * Whether the Map answered the failed request: 'paused' (its off switch),
 * 'busy' (it asked for less: a 429, or "not available right now"), 'answered' (it replied, with a refusal or an error status), or 'unreached'
 * (no reply: network, timeout). Pure.
 * @param {any} err
 * @returns {'paused' | 'busy' | 'answered' | 'unreached'}
 */
export function indexFailureKind(err) {
  if (err?.indexStop === 'paused') return 'paused';
  if (err?.indexStop === 'busy' || err?.status === 429) return 'busy';
  if (typeof err?.status === 'number' || err?.indexRefused === true || err instanceof SyntaxError) return 'answered';
  if (/^career-ops index: (server error|unexpected response)/.test(String(err?.message))) return 'answered';
  return 'unreached';
}

/** @param {any} err */
function indexFailureText(err) {
  if (err?.indexReason) return err.indexReason;
  if (typeof err?.status === 'number') return `HTTP ${err.status}`;
  if (err?.timedOut === true || err?.name === 'AbortError' || /abort|timed? ?out/i.test(String(err?.message))) return 'timed out';
  if (err?.status === undefined && err instanceof TypeError) return 'network error';
  if (err instanceof SyntaxError) return 'malformed response';
  const msg = String(err?.message || err || 'unknown error').replace(/^career-ops index:\s*/, '');
  return msg.slice(0, 120);
}

/**
 * One request, with a short wait on a 429 or 5xx whose Retry-After is short
 * and one retry of a failure with no response. Anything else ends the read.
 * @param {any} ctx
 * @param {{ url: string, method: string, headers: Record<string, string>, body: string }} request
 */
async function callIndex(ctx, request) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await ctx.fetchJson(assertIndexUrl(request.url), {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: 'error',
        timeoutMs: INDEX_TIMEOUT_MS,
      });
    } catch (err) {
      const status = /** @type {any} */ (err)?.status;
      // A 429 and a 5xx are the server asking for less: a short Retry-After
      // gets one wait and one retry, anything else ends the read with what it
      // has. A failure with no response (network, timeout) still gets the one
      // quick retry below.
      if (status === 429 || (typeof status === 'number' && status >= 500)) {
        const waitMs = parseRetryAfterMs(/** @type {any} */ (err).retryAfter);
        if (attempt === 0 && waitMs !== null && waitMs <= INDEX_MAX_RETRY_WAIT_MS) {
          await sleep(waitMs, ctx);
          continue;
        }
        const e = /** @type {any} */ (err);
        if (status === 429) {
          e.indexReason = waitMs !== null
            ? `rate limited, retry after ${Math.ceil(waitMs / 1000)} s`
            : 'rate limited';
          e.indexStop = 'rate-limited';
        } else if (waitMs !== null) {
          e.indexReason = `HTTP ${status}, retry after ${Math.ceil(waitMs / 1000)} s`;
        }
        throw e;
      }
      if (attempt === 0 && isRetryableError(err)) {
        await sleep(TRANSIENT_RETRY_GAP_MS, ctx);
        continue;
      }
      throw err;
    }
  }
}

/** @type {Provider} */
export default {
  id: INDEX_PROVIDER_ID,
  // Never claims a portals.yml entry: scan.mjs adds this source itself.
  detect() { return null; },
  async fetch(entry, ctx) {
    const searches = entry?.indexSearches;
    if (entry?.[INDEX_ENTRY_MARK] !== true || !Array.isArray(searches)) {
      throw new Error('career-ops index is not a job_boards entry: turn it on with `index: on` in portals.yml');
    }
    const ctxMaxPages = Number(ctx?.maxPages);
    const pageCap = ctxMaxPages > 0 ? Math.min(ctxMaxPages, INDEX_MAX_PAGES_PER_SEARCH) : INDEX_MAX_PAGES_PER_SEARCH;
    // A scheduled scan's spread (scan.mjs sets indexNotBefore): the wait
    // started with the scan, so the user's portals were read meanwhile.
    const notBefore = Number(entry.indexNotBefore);
    if (Number.isFinite(notBefore) && notBefore > Date.now()) await sleep(notBefore - Date.now(), ctx);
    /** @type {Job[]} */
    const jobs = [];
    const seen = new Set();
    let requests = 0;
    // The searches at least one request went out for: the privacy receipt.
    const sent = new Set();
    let rpcId = 0;
    /** @type {string | null} */
    let builtAt = null;
    /** @type {'complete' | 'page-cap' | 'request-cap' | 'rate-limited' | 'busy' | 'paused' | 'fetch-error'} */
    let stop = 'complete';
    let reason = null;
    let busyRetried = false;
    /** @type {unknown} */
    let retryAfter;

    // Breadth first: the first page of every search, then the second page of
    // those with more, and so on. The request ceiling then cuts the deep
    // pages of the first searches, never the first page of the last ones.
    // Where each search stands at the end: read to its end, or the cursor to
    // go on from next scan. A search this read never reached keeps the cursor
    // it came with.
    const resumeList = Array.isArray(entry.indexResume) ? entry.indexResume : [];
    /** @type {{ done: boolean, cursor: string | null }[]} */
    const progress = searches.map((_, i) => ({ done: false, cursor: resumeList[i]?.cursor ?? null }));
    // The searches a first page came back for: a read that stopped early has
    // answered only a leading run of the plan, and the rotation goes on from
    // the first one it did not answer (#10440).
    const answered = new Set();
    /** @type {{ search: Record<string, unknown>, cursor: string | null, i: number, resumed: boolean }[]} */
    let open = searches.map((search, i) => ({ search, cursor: resumeList[i]?.cursor ?? null, i, resumed: Boolean(resumeList[i]?.cursor) }));
    outer:
    for (let page = 0; open.length > 0; page++) {
      if (page >= pageCap) { stop = 'page-cap'; break; }
      /** @type {{ search: Record<string, unknown>, cursor: string | null, i: number, resumed: boolean }[]} */
      const next = [];
      for (let k = 0; k < open.length; k++) {
        const walk = open[k];
        let parsed;
        for (;;) {
          if (requests >= INDEX_MAX_REQUESTS) { stop = 'request-cap'; break outer; }
          if (requests > 0) await sleep(INDEX_REQUEST_GAP_MS, ctx);
          const request = buildIndexRequest({ ...walk.search, ...(walk.cursor ? { cursor: walk.cursor } : {}) }, ++rpcId);
          requests++;
          sent.add(walk.i);
          try {
            parsed = parseSearchResponse(await callIndex(ctx, request));
            break;
          } catch (err) {
            // Busy for a moment: one retry per scan, the same request after a
            // wait, inside the request ceiling. Never read as an empty search
            // nor as a refused cursor.
            const busy = /** @type {any} */ (err)?.indexStop === 'busy';
            if (busy && !busyRetried && !(ctxMaxPages > 0) && requests < INDEX_MAX_REQUESTS) {
              busyRetried = true;
              await sleep(INDEX_BUSY_RETRY_MS, ctx);
              continue;
            }
            // A stored cursor the Map no longer takes (any refusal of a resumed
            // request, so an unknown wording cannot pin the search to it):
            // once, the same search from its bound; what it already gave dedups
            // as seen.
            if (walk.resumed && !busy && /** @type {any} */ (err)?.indexRefused) {
              walk.resumed = false;
              walk.cursor = null;
              progress[walk.i].cursor = null;
              continue;
            }
            // A probe sees the error as it came; nothing read yet means the
            // source is unavailable, and the caller says so in one line.
            if (ctxMaxPages > 0 || jobs.length === 0 && builtAt === null) {
              if (err && typeof err === 'object') /** @type {any} */ (err).indexSent = sent.size;
              throw err;
            }
            stop = /** @type {any} */ (err)?.indexStop || 'fetch-error';
            reason = describeIndexFailure(err);
            retryAfter = /** @type {any} */ (err)?.retryAfter;
            break outer;
          }
        }
        walk.resumed = false;
        answered.add(walk.i);
        if (parsed.builtAt && (builtAt === null || parsed.builtAt < builtAt)) builtAt = parsed.builtAt;
        for (const card of parsed.results) {
          const job = cardToJob(card);
          if (!job || seen.has(job.url)) continue;
          seen.add(job.url);
          jobs.push(job);
        }
        // A search ends on the source's own signal: no cursor, or a short page.
        if (parsed.nextCursor && parsed.results.length >= INDEX_PAGE_SIZE) {
          next.push({ search: walk.search, cursor: parsed.nextCursor, i: walk.i, resumed: false });
          progress[walk.i] = { done: false, cursor: parsed.nextCursor };
        } else {
          progress[walk.i] = { done: true, cursor: null };
        }
      }
      open = next;
    }
    // Read by scan.mjs; not part of the job list.
    let answeredCount = 0;
    while (answeredCount < searches.length && answered.has(answeredCount)) answeredCount += 1;
    Object.defineProperty(jobs, 'indexRead', { value: { builtAt, stop, reason, ...(retryAfter != null ? { retryAfter } : {}), requests, sent: sent.size, answered: answeredCount, searches: progress }, enumerable: false });
    return jobs;
  },
};
