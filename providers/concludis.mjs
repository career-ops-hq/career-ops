// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// concludis job-board provider (concludis GmbH, Germany). Target list:
// `tracked_companies:`, one entry per employer. concludis job boards run on the
// employer's own host (`careers.<company>.com`), so there is no vendor host to
// recognise: `detect()` is omitted and the entry names the provider and the
// board's list page,
//
//   - name: Example Concludis Co
//     careers_url: https://careers.exampleco.com/prj/lst/0123456789abcdef0123456789abcdef/List.htm
//     provider: concludis
//
// The path `/prj/lst/<32 hex>/<name>.htm` is the board id and is required; only the
// host and that path are used (any query is dropped). `careers_url` must be a
// public named https host: no credentials, port, IP address or local name.
//
// The list is server-rendered (`cJobboard` markup), 25 postings per page, paged with
// `?page=N`. Each posting is a `div[onclick="cJobboard.openJob('<url>')"]` holding a
// `.stellenlink` title; the list carries no place or date (the place only exists as a
// filter), so `location` is empty and no date is invented. The posting URL must be
// on the board's own host. The number of pages is read from the pager's `page`
// select (a board with no pager is one page) and always bounded by the provider's
// own page ceiling.
//
// A board embedded in the employer's own site answers its list page with a redirect
// to that site. The embed form of the same page (`?v=1&jsinclude=1`, the query the
// employer's site loads it with) answers directly, with the same postings and pager.
// So when the first page is a refused redirect, the read repeats it in the embed form
// and reads every later page in that form too. Posting URLs stay as the board lists
// them.
//
// A page without the `cJobboard` script marker throws; a marked page with no postings
// is an empty board; postings that cannot be parsed throw (markup change).

import { fetchTextWithRetry, isRefusedRedirectError, sleep } from './_http.mjs';
import { visibleText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { isPublicNamedHost } from './_public-host.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const DEFAULT_MAX_PAGES = 20;
const MAX_PAGES_CAP = 100;
const INTER_PAGE_DELAY_MS = 250;
const LIST_PATH_RE = /^\/prj\/lst\/[0-9a-f]{32}\/[\w.-]{1,120}\.htm$/i;
const EMBED_QUERY = 'v=1&jsinclude=1';

/**
 * Board host and list path of one candidate URL, validated before any request.
 * @param {any} raw
 * @returns {{ host: string, path: string }}
 */
function boardFromUrl(raw) {
  let u;
  try {
    u = new URL(String(raw ?? ''));
  } catch {
    throw new Error(`concludis: invalid careers_url: ${raw}`);
  }
  if (u.protocol !== 'https:') throw new Error(`concludis: careers_url must use HTTPS: ${raw}`);
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  if (u.username || u.password || u.port || !isPublicNamedHost(h)) {
    throw new Error(`concludis: careers_url must be a public named https host (no credentials, port, IP address or local name): ${raw}`);
  }
  if (!LIST_PATH_RE.test(u.pathname)) {
    throw new Error(`concludis: careers_url must be the board's list page /prj/lst/<32 hex>/<name>.htm: ${raw}`);
  }
  return { host: u.hostname, path: u.pathname };
}

/**
 * Board host and list path of an entry, validated before any request. `api` and
 * `careers_url` are checked in turn, so an unusable `api` value (malformed, or
 * belonging to another provider on the same entry) does not hide a valid
 * careers_url. When no candidate is usable the first candidate's error is thrown.
 * @param {any} entry
 * @returns {{ host: string, path: string }}
 */
function resolveBoard(entry) {
  let firstError = null;
  for (const raw of [entry?.api, entry?.careers_url]) {
    if (raw === undefined || raw === null) continue;
    try {
      return boardFromUrl(raw);
    } catch (err) {
      if (!firstError) firstError = err;
    }
  }
  throw firstError ?? new Error(`concludis: invalid careers_url: ${entry?.api ?? entry?.careers_url}`);
}

/** @param {any} entry */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  return Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
}

/**
 * Parse one list page. Exported for unit tests.
 * @param {string} html
 * @param {string} host
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], rows: number, pages: number }}
 */
export function parseListPage(html, host, company) {
  const source = String(html ?? '');
  if (!/cJobboard/.test(source)) throw new Error('concludis: response is not a concludis job board (no cJobboard script)');
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  const parts = source.split(/onclick="cJobboard\.openJob\('/).slice(1);
  for (const part of parts) {
    const raw = part.split("'", 1)[0];
    const title = visibleText(/class="[^"]*\bstellenlink\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(part)?.[1] ?? '');
    let url;
    try {
      const u = new URL(decodeEntities(raw));
      if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== host.toLowerCase() || u.username || u.password || u.port) continue;
      u.hash = '';
      url = u.href;
    } catch {
      continue;
    }
    if (!title) continue;
    jobs.push({ title, url, company, location: '' });
  }
  const select = /<select\b[^>]*\bname="page"[^>]*>([\s\S]*?)<\/select>/i.exec(source)?.[1] ?? '';
  // Loop, not Math.max(...nums): a large pager must not exceed the argument limit.
  let pages = 1;
  for (const m of select.matchAll(/<option\b[^>]*\bvalue="(\d+)"/gi)) pages = Math.max(pages, Number(m[1]));
  return { jobs, rows: parts.length, pages };
}

/** @type {Provider} */
export default {
  id: 'concludis',

  async fetch(entry, ctx) {
    const { host, path } = resolveBoard(entry);
    const company = String(entry?.name ?? '');
    const ctxMax = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const entryMax = resolveMaxPages(entry);
    const maxPages = Math.min(entryMax, ctxMax);

    /** @type {import('./_types.js').Job[]} */
    const jobs = [];
    const seen = new Set();
    let capped = false;
    let embed = false;
    /** @param {number} page */
    const pageUrl = (page) => {
      const query = [embed ? EMBED_QUERY : '', page > 1 ? `page=${page}` : ''].filter(Boolean).join('&');
      return `https://${host}${path}${query ? `?${query}` : ''}`;
    };
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      let url = pageUrl(page);
      let html;
      try {
        html = await fetchTextWithRetry(ctx, url, { redirect: 'error' });
      } catch (err) {
        if (page > 1 || !isRefusedRedirectError(err)) throw err;
        embed = true;
        url = pageUrl(page);
        html = await fetchTextWithRetry(ctx, url, { redirect: 'error' });
      }
      const { jobs: parsed, rows, pages } = parseListPage(html, host, company);
      if (rows > 0 && parsed.length === 0) {
        throw new Error(`concludis: ${url} has postings but none could be parsed — the listing markup changed`);
      }
      for (const job of parsed) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      // The pager decides, not the count left after de-duplication: a page that repeats earlier
      // postings may still be followed by new ones. The page ceiling bounds a source that lies.
      if (rows === 0 || page >= pages) break;
      if (page === maxPages && entryMax <= ctxMax) capped = true;
    }
    if (capped) {
      console.warn(`concludis: ${entry?.name || host}: stopped at max_pages (${maxPages}) with more pages possible; raise max_pages on this entry`);
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    return jobs;
  },
};
