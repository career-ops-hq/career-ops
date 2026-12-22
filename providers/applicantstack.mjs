// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// ApplicantStack provider (`<board>.applicantstack.com`).
// Target list: `tracked_companies:` — one entry per employer board. A
// single-company ATS adapter that reads the public, server-rendered openings
// table:
//
//   GET https://<board>.applicantstack.com/x/openings[?pge=N]
//   → <table id="data-table"> rows of Title (link to /x/detail/<id>) | Location
//     | Department, and a pager line "Showing 1 - 8 of 8".
//
// robots.txt on a board host asks for `Crawl-delay: 5` and disallows only
// /file/, /reply/, /x/attachment/, /x/questions/, /x/reply/, /o/x/ and similar
// application routes; the openings and detail paths are not listed. The 5 s
// delay is honoured as the inter-page delay (`INTER_PAGE_DELAY_MS`). No detail
// pages are fetched.
//
// The walk goes ?pge=1,2,... until the board proves its end
// (providers/_paginate.mjs): an empty page, or a page of postings already
// seen (a board clamps a ?pge past its last page back to the last page).
// There is no page cap, and the pager's "of N" is not trusted as the end.

import { cellText } from './_cell-text.mjs';
import { departmentTeamFields } from './_department-team.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { fetchTextWithRetry } from './_http.mjs';
import { paginate, reportWalks, parsePage } from './_paginate.mjs';

const HOST_RE = /^[a-z0-9][a-z0-9-]*\.applicantstack\.com$/;
const NON_BOARD_LABELS = new Set(['www', 'app', 'api', 'static', 'cdn', 'help', 'support']);
const DETAIL_ID_RE = /^[A-Za-z0-9]+$/;
const INTER_PAGE_DELAY_MS = 5000; // robots.txt Crawl-delay: 5

/**
 * Board hostname from an entry; the origin is rebuilt from it (path and port
 * on the input are discarded).
 * @param {any} entry
 * @returns {string | null}
 */
function resolveHost(entry) {
  for (const raw of [entry?.api, entry?.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed;
    try { parsed = new URL(raw.trim()); } catch { continue; }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
    if (!HOST_RE.test(host) || NON_BOARD_LABELS.has(host.split('.')[0])) continue;
    return host;
  }
  return null;
}

/**
 * Parse one openings page. Exported for unit tests.
 *
 * - No `data-table` and a recognisable ApplicantStack page: an empty board.
 * - Detail links present but no row parsed (markup change): throws.
 * - A page that is not ApplicantStack markup at all: throws.
 * @param {string} html
 * @param {string} host
 * @param {string} companyName
 * @returns {{ jobs: any[], rawRows: number, rows: string[], total: number | undefined }}
 */
export function parseOpeningsPage(html, host, companyName) {
  if (typeof html !== 'string' || !/applicantstack\.com/i.test(html)) {
    throw new Error(`applicantstack: ${companyName} did not return ApplicantStack markup`);
  }
  const table = html.match(/<table\b[^>]*\bid=["']data-table["'][^>]*>([\s\S]*?)<\/table>/i)?.[1];
  const total = Number(html.match(/class=["']tablepager["'][^>]*>[\s\S]*?\bof\s+(\d+)/i)?.[1]);
  if (table === undefined) {
    // Detail links without the data-table: the table's id changed, not an empty board.
    if (/href=["'][^"']*\/x\/detail\/[^"']+["']/i.test(html)) {
      throw new Error(`applicantstack: ${companyName} has /x/detail/ links but no data-table — markup changed?`);
    }
    return { jobs: [], rawRows: 0, rows: [], total: Number.isFinite(total) ? total : undefined };
  }
  const jobs = [];
  const seen = new Set();
  let rawRows = 0;
  /** @type {string[]} every posting row's markup, kept or not */
  const rows = [];
  for (const m of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]);
    if (cells.length === 0) continue; // header row
    rawRows += 1;
    rows.push(m[1]);
    const id = postingId(cells[0], host);
    const title = cellText(cells[0]);
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    jobs.push({
      title,
      url: `https://${host}/x/detail/${id}`,
      company: companyName,
      location: cells[1] ? cellText(cells[1]) : '',
      ...departmentTeamFields(cells[2] ? cellText(cells[2]) : undefined, undefined),
    });
  }
  if (rawRows > 0 && jobs.length === 0) {
    throw new Error(`applicantstack: ${companyName} listed ${rawRows} rows but none had a /x/detail/<id> link — markup changed?`);
  }
  return { jobs, rawRows, rows, total: Number.isFinite(total) ? total : undefined };
}

/**
 * The posting id in a row's own detail link, decoded, or '' when it has none.
 * The one reading of it: the kept job and the walk's progress use the same id.
 * @param {string} rowHtml
 * @param {string} host
 * @returns {string}
 */
function postingId(rowHtml, host) {
  const href = rowHtml.match(/<a\b[^>]*\bhref=["']([^"']+)["']/i)?.[1];
  try {
    const u = new URL(decodeEntities(href || ''), `https://${host}/`);
    const hit = u.hostname.toLowerCase() === host && u.pathname.match(/^\/x\/detail\/([^/]+)\/?$/);
    return hit && DETAIL_ID_RE.test(hit[1]) ? hit[1] : '';
  } catch {
    return ''; // unusable href
  }
}

/** @type {Provider} */
export default {
  id: 'applicantstack',

  detect(entry) {
    const host = resolveHost(entry);
    return host ? { url: `https://${host}/x/openings` } : null;
  },

  async fetch(entry, ctx) {
    const host = resolveHost(entry);
    if (!host) throw new Error(`applicantstack: cannot derive a <board>.applicantstack.com host for ${entry?.name}`);
    const name = String(entry?.name || '');
    // A first-page failure (and any failure under a health probe) propagates
    // unchanged (paginate). A later page is kept apart by cause: a request that
    // failed is 'fetch-error', a page whose markup no longer parses is
    // 'malformed-page', named in the scan's partly-read line.
    const walk = await paginate(ctx, entry, {
      start: 1,
      idOf: (job) => job.url,
      rowId: (/** @type {string} */ row) => postingId(row, host),
      delayMs: INTER_PAGE_DELAY_MS,
      fetchPage: async (page) => {
        const html = await fetchTextWithRetry(ctx, `https://${host}/x/openings${page > 1 ? `?pge=${page}` : ''}`, { redirect: 'error' });
        const parsed = parsePage(() => parseOpeningsPage(html, host, name));
        return { rows: parsed.rows, items: parsed.jobs, next: page + 1, ...(parsed.total !== undefined ? { total: parsed.total } : {}) };
      },
    });
    if (walk.error) console.error(`⚠️  applicantstack: ${name} page ${walk.pages + 1} failed (${/** @type {any} */ (walk.error)?.message}); keeping ${walk.items.length} postings`);
    return reportWalks(walk.items, 'applicantstack', name, [walk.truncated]);
  },
};
