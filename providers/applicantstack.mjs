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

import { departmentTeamFields } from './_department-team.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { HTML_TAG_RE } from './_html-to-text.mjs';
import { fetchTextWithRetry, sleep } from './_http.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const HOST_RE = /^[a-z0-9][a-z0-9-]*\.applicantstack\.com$/;
const NON_BOARD_LABELS = new Set(['www', 'app', 'api', 'static', 'cdn', 'help', 'support']);
const DETAIL_ID_RE = /^[A-Za-z0-9]+$/;
const INTER_PAGE_DELAY_MS = 5000; // robots.txt Crawl-delay: 5
const DEFAULT_MAX_PAGES = 20;
const MAX_PAGES_CAP = 100;

/** @param {any} entry */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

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

/** @param {string} html */
const cellText = (html) => decodeEntities(html.replace(HTML_TAG_RE, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Parse one openings page. Exported for unit tests.
 *
 * - No `data-table` and a recognisable ApplicantStack page: an empty board.
 * - Detail links present but no row parsed (markup change): throws.
 * - A page that is not ApplicantStack markup at all: throws.
 * @param {string} html
 * @param {string} host
 * @param {string} companyName
 * @returns {{ jobs: any[], rawRows: number, total: number | undefined }}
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
    return { jobs: [], rawRows: 0, total: Number.isFinite(total) ? total : undefined };
  }
  const jobs = [];
  const seen = new Set();
  let rawRows = 0;
  for (const m of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]);
    if (cells.length === 0) continue; // header row
    rawRows += 1;
    const href = cells[0].match(/<a\b[^>]*\bhref=["']([^"']+)["']/i)?.[1];
    let id = '';
    try {
      const u = new URL(decodeEntities(href || ''), `https://${host}/`);
      const hit = u.hostname.toLowerCase() === host && u.pathname.match(/^\/x\/detail\/([^/]+)\/?$/);
      if (hit && DETAIL_ID_RE.test(hit[1])) id = hit[1];
    } catch { /* unusable href */ }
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
  return { jobs, rawRows, total: Number.isFinite(total) ? total : undefined };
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
    const ctxMax = Number(ctx?.maxPages);
    const maxPages = Math.min(resolveMaxPages(entry), ctxMax > 0 ? ctxMax : Infinity);
    const jobs = [];
    const seen = new Set();
    let stop = 'complete';
    let total;
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const url = `https://${host}/x/openings${page > 1 ? `?pge=${page}` : ''}`;
      let html;
      try {
        html = await fetchTextWithRetry(ctx, url, { redirect: 'error' });
      } catch (err) {
        if (page === 1 || Number.isInteger(ctx?.maxPages)) throw err;
        console.error(`⚠️  applicantstack: ${name} page ${page} failed (${err?.message}); keeping ${jobs.length} postings`);
        stop = 'fetch-error';
        break;
      }
      const parsed = parseOpeningsPage(html, host, name);
      total = parsed.total ?? total;
      let added = 0;
      for (const j of parsed.jobs) {
        if (seen.has(j.url)) continue;
        seen.add(j.url);
        jobs.push(j);
        added += 1;
      }
      // Natural end: no rows, or the pager's total reached. A page that adds nothing new ends the
      // walk only when the board states no total (a clamped page repeats forever); with a total the
      // pager decides, so a repeated page followed by new postings is still read.
      if (parsed.rawRows === 0 || (total !== undefined ? jobs.length >= total : added === 0)) { stop = 'complete'; break; }
      if (page === maxPages) stop = 'cap';
    }
    if (stop === 'cap' && !Number.isInteger(ctx?.maxPages)) {
      console.error(`⚠️  applicantstack: ${name} hit the ${maxPages}-page cap with ${jobs.length} postings; raise max_pages on this entry`);
    }
    if (stop === 'cap' || stop === 'fetch-error') {
      markTruncated(jobs, stop === 'cap' ? 'page-cap' : 'fetch-error', { fetched: jobs.length, ...(total !== undefined ? { total } : {}) });
    }
    return jobs;
  },
};
