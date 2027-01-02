// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// HireClick provider (→ tracked_companies:). A HireClick job board lives at
// `https://<tenant>.hireclick.com/jobboard/jobboard.aspx`. The board page
// embeds the organisation GUID in a hidden input (`#hdnOrgGuid`) and reads its
// postings from one public JSON call keyed on that GUID:
//
//   GET https://<tenant>.hireclick.com/api/Controllers/JobBoard/GetSettingsAndJobs?orgGUID=<guid>
//   → a JSON string that itself holds the JSON document
//     { Settings: {...}, JobList: [{ JobTitle, JobURL, JobCity, JobDescriptionShort, ... }] }
//
// so the first request is the (large, ~2 MB) board page and the second the
// list. The list holds the whole board in one response, no pagination. The
// tenants' robots.txt states `Crawl-delay: 10`, so the two requests are spaced
// 10 s apart. `JobDescriptionShort` is a teaser (often just a place name), so
// no `description` is set. The payload has no posting id field of its own
// (the id only appears inside `JobURL`), so no `listingIdentity` is returned.
//
// Detection: `<tenant>.hireclick.com`, anchored on the whole host. A board on
// an employer's own domain is not claimed.

import { decodeEntities } from './_html-entities.mjs';
import { fetchTextWithRetry, fetchJsonWithRetry, parseRetryAfterMs, sleep } from './_http.mjs';

const HOST_RE = /^[a-z0-9][a-z0-9-]*\.hireclick\.com$/;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CRAWL_DELAY_MS = 10_000;
// Retries wait the Crawl-delay too (the backoff ceiling is maxDelayMs minus the shared 250 ms jitter).
const RETRY_POLICY = { retries: 2, baseDelayMs: CRAWL_DELAY_MS, maxDelayMs: CRAWL_DELAY_MS + 250 };

/**
 * The shared retry waits a server's `Retry-After` instead of its own backoff, so a short value
 * (`Retry-After: 1`) would undercut the Crawl-delay. Lift any shorter value to the Crawl-delay
 * on the way out of each request; a longer one is kept (the helper still clamps it).
 * @param {any} ctx
 */
function paced(ctx) {
  const lift = (/** @type {(...a: any[]) => Promise<any>} */ call) => async (/** @type {any[]} */ ...args) => {
    try {
      return await call(...args);
    } catch (err) {
      const ms = err && typeof err === 'object' ? parseRetryAfterMs(err.retryAfter) : null;
      if (ms !== null && ms < CRAWL_DELAY_MS) err.retryAfter = String(CRAWL_DELAY_MS / 1000);
      throw err;
    }
  };
  return { ...ctx, fetchText: lift((...a) => ctx.fetchText(...a)), fetchJson: lift((...a) => ctx.fetchJson(...a)) };
}

/** @param {unknown} raw @returns {string | null} the tenant host in a hireclick URL, or null */
function hostFromUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  const host = parsed.hostname.replace(/[.]+$/, '').toLowerCase();
  return HOST_RE.test(host) ? host : null;
}

/** @param {any} entry @returns {string | null} the tenant host, or null */
function resolveHost(entry) {
  if (!entry || typeof entry !== 'object') return null;
  for (const raw of [entry.api, entry.careers_url]) {
    const host = hostFromUrl(raw);
    if (host) return host;
  }
  return null;
}

/**
 * The board's JSON arrives double-encoded in places (UTF-8 read as Latin-1). Repair each mojibake
 * sequence (a UTF-8 lead byte plus its continuation bytes, all read as Latin-1) on its own, and only
 * when it round-trips cleanly: the rest of the string, such as an en dash that was never garbled,
 * is left exactly as it was.
 * @param {string} s
 */
function repairText(s) {
  return s.replace(/[Â-ß][\u0080-¿]|[à-ï][\u0080-¿]{2}|[ð-ô][\u0080-¿]{3}/g, (run) => {
    const fixed = Buffer.from(run, 'latin1').toString('utf8');
    return fixed.includes('�') ? run : fixed;
  });
}

/** @param {any} v */
function clean(v) {
  return typeof v === 'string' ? repairText(decodeEntities(v)).replace(/\s+/g, ' ').trim() : '';
}

/**
 * Parse the GetSettingsAndJobs answer. Exported for unit tests.
 * @param {any} body  the parsed answer (an object, or a string holding the JSON)
 * @param {string} host
 * @param {string} company
 */
export function parseHireClickJobs(body, host, company) {
  let doc = body;
  if (typeof doc === 'string') {
    try {
      doc = JSON.parse(doc);
    } catch {
      throw new Error(`hireclick: unexpected response for ${company} — body is a string that is not JSON`);
    }
  }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.JobList)) {
    const got = doc && typeof doc === 'object' ? Object.keys(doc).join(', ') : doc === null ? 'null' : typeof doc;
    throw new Error(`hireclick: unexpected response for ${company} — expected { JobList: [] }, got: [${got}]`);
  }
  const jobs = [];
  for (const row of doc.JobList) {
    const title = clean(row?.JobTitle);
    let url = '';
    try {
      if (typeof row?.JobURL !== 'string' || !row.JobURL.trim()) throw new Error('no url');
      const u = new URL(row.JobURL.trim(), `https://${host}`);
      // The posting must live on the tenant's own host; rebuild the origin ourselves.
      if (u.protocol === 'https:' && u.hostname.toLowerCase() === host) url = `https://${host}${u.pathname}${u.search}`;
    } catch { /* malformed → drop */ }
    if (!title || !url) continue;
    jobs.push({ title, url, company, location: clean(row?.JobCity) });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'hireclick',

  detect(entry) {
    const host = resolveHost(entry);
    return host ? { url: `https://${host}/jobboard/jobboard.aspx` } : null;
  },

  async fetch(entry, ctx) {
    const host = resolveHost(entry);
    if (!host) throw new Error(`hireclick: cannot derive tenant host for ${entry?.name} — use https://<tenant>.hireclick.com`);
    const company = entry.name || host.split('.')[0];
    const rctx = paced(ctx);

    const page = await fetchTextWithRetry(rctx, `https://${host}/jobboard/jobboard.aspx`, { redirect: 'error', timeoutMs: 30_000 }, RETRY_POLICY);
    const tag = String(page).match(/<input\b[^>]*\bid=["']hdnOrgGuid["'][^>]*>/i)?.[0] ?? '';
    const guid = tag.match(/\bvalue=["']([^"']+)["']/i)?.[1] ?? '';
    if (!GUID_RE.test(guid)) {
      throw new Error(`hireclick: no organisation GUID on the board page for ${company} (board missing, or the page markup changed)`);
    }

    await sleep(CRAWL_DELAY_MS, ctx);
    const body = await fetchJsonWithRetry(rctx, `https://${host}/api/Controllers/JobBoard/GetSettingsAndJobs?orgGUID=${encodeURIComponent(guid)}`, { redirect: 'error', timeoutMs: 30_000 }, RETRY_POLICY);
    return parseHireClickJobs(body, host, company);
  },
};
