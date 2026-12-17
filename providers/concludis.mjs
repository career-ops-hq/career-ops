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
// `.stellenlink` title; the list carries no place or date (the place only exists as
// a filter), so `location` is empty and no date is invented. The posting URL must be
// on the board's own host. The number of pages is read from the pager's `page`
// select (a board with no pager is one page) and always bounded by the provider's
// own page ceiling.
//
// A page without the `cJobboard` script marker throws; a marked page with no postings
// is an empty board; postings that cannot be parsed throw (markup change).

import { fetchTextWithRetry } from './_http.mjs';
import { visibleText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const INTER_PAGE_DELAY_MS = 250;
const LIST_PATH_RE = /^\/prj\/lst\/[0-9a-f]{32}\/[\w.-]{1,120}\.htm$/i;

/**
 * Board host and list path of an entry, validated before any request.
 * @param {any} entry
 * @returns {{ host: string, path: string }}
 */
function resolveBoard(entry) {
  const raw = entry?.api || entry?.careers_url;
  let u;
  try {
    u = new URL(String(raw ?? ''));
  } catch {
    throw new Error(`concludis: invalid careers_url: ${raw}`);
  }
  if (u.protocol !== 'https:') throw new Error(`concludis: careers_url must use HTTPS: ${raw}`);
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  if (
    u.username || u.password || u.port || !h.includes('.') || h.startsWith('[') ||
    /^\d+(?:\.\d+){0,3}$/.test(h) || /^0x[0-9a-f]+$/i.test(h) ||
    /(^|\.)(localhost|local|internal|localdomain|home\.arpa|lan)$/.test(h)
  ) {
    throw new Error(`concludis: careers_url must be a public named https host (no credentials, port, IP address or local name): ${raw}`);
  }
  if (!LIST_PATH_RE.test(u.pathname)) {
    throw new Error(`concludis: careers_url must be the board's list page /prj/lst/<32 hex>/<name>.htm: ${raw}`);
  }
  return { host: u.hostname, path: u.pathname };
}

/**
 * Parse one list page. Exported for unit tests.
 * @param {string} html
 * @param {string} host
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], rows: number, links: string[], pages: number }}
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
  return { jobs, rows: parts.length, links: parts.map((part) => part.split("'", 1)[0]), pages };
}

/** @type {Provider} */
export default {
  id: 'concludis',

  async fetch(entry, ctx) {
    const { host, path } = resolveBoard(entry);
    const company = String(entry?.name ?? '');

    // One walk to the board's proven end. A health probe (ctx.maxPages) is a
    // silent bound the helper applies; an entry max_pages/max_jobs is a reported sample.
    const walk = await paginate(ctx, entry, {
      start: 1,
      idOf: (job) => job.url,
      // The pager is this source's proof of progress: each advertised page is a
      // page of its own even when it re-lists a posting an earlier page showed
      // (concludis pages overlap), and a ?page= the server ignored still ends on
      // the pager's last option. So a raw row is keyed by its page and link.
      rowId: (row) => row.key,
      delayMs: INTER_PAGE_DELAY_MS,
      fetchPage: async (page) => {
        const url = `https://${host}${path}${page > 1 ? `?page=${page}` : ''}`;
        const html = await fetchTextWithRetry(ctx, url, { redirect: 'error' });
        const { jobs: parsed, rows, links, pages } = parseListPage(html, host, company);
        if (rows > 0 && parsed.length === 0) {
          throw new Error(`concludis: ${url} has postings but none could be parsed — the listing markup changed`);
        }
        // The pager is the source's own end: no page after its last option.
        return { rows: links.map((link) => ({ key: `${page}#${link}` })), items: parsed, next: page < pages ? page + 1 : null };
      },
    });
    return reportWalks(walk.items, 'concludis', entry?.name || host, [walk.truncated]);
  },
};
