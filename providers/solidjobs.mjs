// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// SolidJobs provider — hits the public offers API.
// Auto-detects from careers_url pattern `https://solid.jobs/public-api/offers/<division>`.
//
// Available divisions: it, engineering, marketing, sales, hr, logistics, finances, other
// API docs: https://solid.jobs/public-api/offers/{division}?campaign={campaign}
//
// The response carries { jobs, pageIndex, pageSize, totalCount, totalPages } and
// holds at most pageSize (500) offers. Later pages are read with
// `&pageSize=<n>&pageIndex=<k>`; pageIndex is ignored unless pageSize is sent too.

import { sleep, fetchJsonWithRetry } from './_http.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

// The walk ends only on proof the board is done (providers/_paginate.mjs): an
// empty or short page, or a page of offers already seen. An entry `max_pages`
// is an explicit, reported sample; ctx.maxPages (health probe) a silent bound.

const ALLOWED_HOSTS = new Set(['solid.jobs']);
const INTER_PAGE_DELAY_MS = 200;

/**
 * Validates that the provided URL is a trusted SolidJobs API endpoint.
 * Enforces HTTPS protocol, strict hostname matching, and required path prefix.
 * 
 * @param {string} url - The URL string to validate.
 * @returns {string} The validated URL string.
 * @throws {Error} If the URL is malformed, uses non-HTTPS, has an untrusted host, or wrong path.
 */
function assertUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`solidjobs: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`solidjobs: URL must use HTTPS: ${url}`);
  if (!ALLOWED_HOSTS.has(parsed.hostname))
    throw new Error(`solidjobs: untrusted hostname "${parsed.hostname}" — must be solid.jobs`);
  if (!parsed.pathname.startsWith('/public-api/offers/'))
    throw new Error(`solidjobs: URL path must start with /public-api/offers/: ${url}`);
  return url;
}

/** @type {Provider} */
export default {
  id: 'solidjobs',

  /**
   * Attempts to detect if the provider can handle the given entry by checking the careers_url.
   * * @param {{ careers_url?: string, name?: string }} entry - The configuration entry.
   * @returns {{url: string} | null} An object with the matched URL, or null if not matched.
   */
  detect(entry) {
    const url = entry.careers_url || '';
    try {
      const parsed = new URL(url);
      if (parsed.hostname === 'solid.jobs' && parsed.pathname.startsWith('/public-api/offers/'))
        return { url };
    } catch {}
    return null;
  },
  
  /**
   * Fetches and normalizes job offers from the SolidJobs public API.
   * * @param {{ careers_url?: string, name: string }} entry - The configuration entry being processed.
   * @param {{ fetchJson: (url: string, opts?: { redirect?: 'error'|'follow'|'manual' }) => Promise<any> }} ctx - HTTP context.
   * @returns {Promise<Array<{title: string, url: string, company: string, location: string}>>} Array of parsed job offers.
   */
  async fetch(entry, ctx) {
    const url = entry.careers_url;
    if (!url) throw new Error('solidjobs: careers_url required');
    assertUrl(url);
    const probing = Number.isInteger(ctx.maxPages) && ctx.maxPages > 0;

    /** @type {number | null} */
    let pageSize = null;
    const walk = await paginate(ctx, entry, {
      start: 0,
      idOf: (j) => j.url.trim(),
      fetchPage: async (page) => {
        let pageUrl = url;
        if (page > 0) {
          await sleep(INTER_PAGE_DELAY_MS, ctx);
          const next = new URL(url);
          next.searchParams.set('pageSize', String(pageSize));
          next.searchParams.set('pageIndex', String(page));
          pageUrl = assertUrl(next.href);
        }
        // redirect:'error' prevents SSRF via server-side redirects
        // a capped probe makes exactly one list request, so it is not retried
        const json = probing
          ? await ctx.fetchJson(pageUrl, { redirect: 'error' })
          : await fetchJsonWithRetry(ctx, pageUrl, { redirect: 'error' });
        if (!json || !Array.isArray(json.jobs)) {
          throw new Error(`solidjobs: unexpected API response — expected { jobs: [...] }, got keys: [${json ? Object.keys(json).join(', ') : 'null'}]`);
        }
        if (page === 0) pageSize = Number.isInteger(json.pageSize) && json.pageSize > 0 ? json.pageSize : json.jobs.length;
        /** @type {any[]} */
        const rows = json.jobs;
        const items = rows.filter((j) => j && typeof j === 'object' && typeof j.url === 'string' && j.url.trim() !== '');
        // every row counts as progress, a url-less one by its content (not its
        // position: a server that repeats a page must read as "nothing new")
        const kept = new Set(items);
        const ids = rows.map((j) => (kept.has(j) ? j.url.trim() : `#${JSON.stringify(j)}`));
        // a short page is the last one; the reported totals are not trusted
        return { items, ids, next: rows.length < /** @type {number} */ (pageSize) ? null : page + 1 };
      },
    });
    const jobs = walk.items;

    const result = jobs
      .map(j => ({
        title: j.title || '',
        url: /** @type {string} */ (j.url || '').trim(),
        company: j.company || entry.name,
        location: Array.isArray(j.locations) ? j.locations.join(', ') : (typeof j.locations === 'string' ? j.locations : ''),
      }));
    return reportWalks(result, 'solidjobs', entry.name, [walk.truncated]);
  },
};
