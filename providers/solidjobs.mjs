// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').PortalEntry} PortalEntry */

// SolidJobs provider — hits the public offers API.
// Auto-detects from careers_url pattern `https://solid.jobs/public-api/offers/<division>`.
//
// Available divisions: it, engineering, marketing, sales, hr, logistics, finances, other
// API docs: https://solid.jobs/public-api/offers/{division}?campaign={campaign}
//
// The offers API is paginated: each response reports `pageSize` (default 500),
// `pageIndex` (0-based), `totalCount` and `totalPages`. Later pages are read with
// `pageSize` and `pageIndex` query params (`pageIndex` is ignored unless
// `pageSize` is sent too). `fetch()` walks pages until `totalPages`, a short or
// empty page, or a page with nothing new, bounded by `max_pages` (default 10,
// cap 50) and the scanner's one-page probe budget, marking truncation when the
// cap stops the walk.

const ALLOWED_HOSTS = new Set(['solid.jobs']);

const DEFAULT_MAX_PAGES = 10;
const MAX_PAGES_CAP = 50;
const PAGE_DELAY_MS = 200; // polite pacing between pages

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

/** Resolve the page cap: a positive integer `max_pages` on the entry, capped.
 * @param {PortalEntry} [entry]
 */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (typeof v === 'number' && Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/**
 * Build the URL for a given page index, preserving any existing query params
 * (e.g. `campaign`) and adding `pageSize`/`pageIndex`.
 *
 * @param {string} baseUrl
 * @param {number} pageSize
 * @param {number} pageIndex
 */
function pageUrl(baseUrl, pageSize, pageIndex) {
  const u = new URL(baseUrl);
  u.searchParams.set('pageSize', String(pageSize));
  u.searchParams.set('pageIndex', String(pageIndex));
  return u.href;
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
   * @param {{ fetchJson: (url: string, opts?: { redirect?: 'error'|'follow'|'manual' }) => Promise<any>, sleep?: (ms: number) => Promise<void>, maxPages?: number }} ctx - HTTP context.
   * @returns {Promise<Array<{title: string, url: string, company: string, location: string}>>} Array of parsed job offers.
   */
  async fetch(entry, ctx) {
    const baseUrl = entry.careers_url;
    if (!baseUrl) throw new Error('solidjobs: careers_url required');
    assertUrl(baseUrl);

    const entryMax = resolveMaxPages(entry);
    const ctxMax = typeof ctx?.maxPages === 'number' && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const pages = Math.min(entryMax, ctxMax);

    const first = await ctx.fetchJson(baseUrl, { redirect: 'error' });
    if (!first || !Array.isArray(first.jobs)) {
      throw new Error(`solidjobs: unexpected API response — expected { jobs: [...] }, got keys: [${first ? Object.keys(first).join(', ') : 'null'}]`);
    }

    const pageSize = Number.isInteger(first.pageSize) && first.pageSize > 0 ? first.pageSize : first.jobs.length;
    const totalPages = Number.isInteger(first.totalPages) ? first.totalPages : null;

    const results = [];
    const seen = new Set();
    let pageIndex = Number.isInteger(first.pageIndex) ? first.pageIndex : 0;
    let stoppedAtEnd = false;

    for (let page = 1; page <= pages; page++) {
      const json = page === 1 ? first : await ctx.fetchJson(pageUrl(baseUrl, pageSize, pageIndex), { redirect: 'error' });
      if (!json || !Array.isArray(json.jobs)) {
        throw new Error(`solidjobs: unexpected API response — expected { jobs: [...] }, got keys: [${json ? Object.keys(json).join(', ') : 'null'}]`);
      }

      const jobs = /** @type {Array<{ title?: string, url?: string, company?: string, locations?: string | string[] }>} */ (json.jobs);
      const rows = jobs.filter((/** @type {any} */ j) => j && typeof j === 'object' && typeof j.url === 'string' && j.url.trim() !== '');
      /** @type {Array<{ title?: string, url?: string, company?: string, locations?: string | string[] }>} */
      const fresh = rows.filter((/** @type {any} */ j) => !seen.has(j.url));
      if (fresh.length === 0) {
        stoppedAtEnd = true; // nothing new — end of the board
        break;
      }
      for (const j of fresh) seen.add(j.url);
      results.push(...fresh.map(j => ({
        title: j.title || '',
        url: /** @type {string} */ (j.url || '').trim(),
        company: j.company || entry.name,
        location: Array.isArray(j.locations) ? j.locations.join(', ') : (typeof j.locations === 'string' ? j.locations : ''),
      })));

      // Legacy/non-paginated responses (no totalPages) are a single page.
      if (totalPages === null) break;

      // Stop when we have reached the API-declared last page.
      if (totalPages !== null && pageIndex + 1 >= totalPages) {
        stoppedAtEnd = true;
        break;
      }
      // Stop on a short page (fewer rows than the page size).
      if (jobs.length < pageSize) {
        stoppedAtEnd = true;
        break;
      }

      pageIndex += 1;
      if (page < pages) {
        if (typeof ctx?.sleep === 'function') await ctx.sleep(PAGE_DELAY_MS);
        else await new Promise(r => setTimeout(r, PAGE_DELAY_MS));
      }
    }

    // Truncation is real whenever the page cap stopped the walk with more board
    // available (whether the cap is the default 10 or the hard 50); reaching
    // the API's declared end is a complete scan.
    if (!stoppedAtEnd && pages === entryMax) {
      console.warn(
        `⚠️  solidjobs: ${entry.name} truncated at max_pages=${pages} (${results.length} jobs) — raise max_pages on this entry for more`,
      );
      const { markTruncated } = await import('../lib/board-truncation.mjs');
      markTruncated(results, 'page-cap', { fetched: results.length });
    }

    return results;
  },
};
