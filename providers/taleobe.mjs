// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Taleo Business Edition provider (Oracle Taleo Business Edition career
// centers on `<host>.tbe.taleo.net`). Single-company ATS adapter for
// `tracked_companies:`. This is NOT the Enterprise Edition that
// `providers/taleo.mjs` reads (`<tenant>.taleo.net/careersection/...`).
//
// Config: the career center's search URL,
// `https://<host>.tbe.taleo.net/<instance>/ats/careers/v2/searchResults?org=<ORG>&cws=<N>`
// (any viewRequisition / searchResults link naming `org` and `cws` works).
// The first answer sets a session cookie; further pages are
// `searchResults?next&rowFrom=<10, 20, ...>` in that session, ten rows a page,
// until a page adds nothing. The list has no description or date.

import { markTruncated } from '../lib/board-truncation.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { visibleText } from './_html-to-text.mjs';
import { fetchResponseWithRetry, sleep } from './_http.mjs';

const HOST_RE = /^(?!static)[a-z0-9][a-z0-9-]*\.tbe\.taleo\.net$/;
const INSTANCE_RE = /^\/([\w-]+)\/ats\/careers\/v2\//;
const ORG_RE = /^[\w-]{1,40}$/;
const CWS_RE = /^\d{1,4}$/;
const PAGE_SIZE = 10;
const DEFAULT_MAX_PAGES = 30;
const MAX_PAGES_CAP = 200;
const INTER_PAGE_DELAY_MS = 500;

/**
 * Resolve the career center from an entry (`api` first, then `careers_url`).
 * The origin is rebuilt from the hostname; org and cws are validated values.
 * @param {any} entry
 * @returns {{ host: string, base: string, org: string, cws: string } | null}
 */
function resolveBoard(entry) {
  if (!entry || typeof entry !== 'object') return null;
  for (const raw of [entry.api, entry.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed;
    try {
      parsed = new URL(decodeEntities(raw.trim()));
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
    if (!HOST_RE.test(host)) continue;
    const instance = parsed.pathname.match(INSTANCE_RE)?.[1];
    const org = parsed.searchParams.get('org') ?? '';
    const cws = parsed.searchParams.get('cws') ?? '';
    if (!instance || !ORG_RE.test(org) || !CWS_RE.test(cws)) continue;
    return { host, base: `https://${host}/${instance}/ats/careers/v2`, org, cws };
  }
  return null;
}

/** @param {any} entry */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  return Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
}

/**
 * Parse one search page. `rawCount` is how many requisition rows the page held.
 * Throws when requisition links are present but no row could be built.
 * Exported for unit tests.
 * @param {string} html
 * @param {{ base: string, org: string, cws: string }} board
 * @param {string} company
 * @returns {{ jobs: any[], rawCount: number }}
 */
export function parseTaleoBePage(html, board, company) {
  const jobs = [];
  let rawCount = 0;
  const re = /<a\b[^>]*\bhref=["'][^"']*viewRequisition\?[^"']*\brid=(\d+)[^"']*["'][^>]*\bclass=["'][^"']*\bviewJobLink\b[^"']*["'][^>]*>([\s\S]*?)<\/a>(?=([\s\S]{0,600}))/gi;
  for (const m of String(html).matchAll(re)) {
    rawCount++;
    const title = visibleText(m[2]);
    if (!title) continue;
    // After the title the head block lists a department div, then the place, as plain divs.
    const head = m[3].split(/<!--|<span\b|<a\b|<h4\b/i)[0];
    const divs = [...head.matchAll(/<div\b[^>]*>([^<]*)<\/div>/gi)].map((d) => visibleText(d[1]));
    jobs.push({
      title,
      url: `${board.base}/viewRequisition?org=${board.org}&cws=${board.cws}&rid=${m[1]}`,
      company,
      location: divs.filter(Boolean).slice(-1)[0] ?? '',
    });
  }
  if (rawCount === 0 && /viewRequisition\?[^"']*rid=\d+/i.test(html)) {
    throw new Error(`taleobe: ${company} has requisition links but no row could be parsed — the page markup changed`);
  }
  return { jobs, rawCount };
}

/** @param {Response} res */
function sessionCookie(res) {
  const set = typeof res.headers?.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return set.map((c) => c.split(';')[0]).filter((c) => c.includes('=')).join('; ');
}

/** @type {Provider} */
export default {
  id: 'taleobe',

  detect(entry) {
    const b = resolveBoard(entry);
    return b ? { url: `${b.base}/searchResults?org=${b.org}&cws=${b.cws}` } : null;
  },

  async fetch(entry, ctx) {
    const board = resolveBoard(entry);
    if (!board) throw new Error(`taleobe: careers_url must be a *.tbe.taleo.net career center link with org and cws for ${entry?.name}`);
    const ctxMax = Number(ctx?.maxPages);
    const probing = Number.isInteger(ctxMax) && ctxMax > 0;
    const entryPages = resolveMaxPages(entry);
    const pages = Math.min(entryPages, probing ? ctxMax : Infinity);

    const jobs = [];
    const seen = new Set();
    let cookie = '';
    let dupPages = 0; // consecutive full pages with nothing new that repeat the page before them
    let lastSig = '';
    /** @type {'complete' | 'cap' | 'fetch-error'} */
    let stop = 'complete';
    for (let page = 0; page < pages; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const url = page === 0
        ? `${board.base}/searchResults?org=${board.org}&cws=${board.cws}`
        : `${board.base}/searchResults?next&rowFrom=${page * PAGE_SIZE}&act=null&sortColumn=null&sortOrder=null`;
      let html;
      try {
        const res = await fetchResponseWithRetry(ctx, url, {
          redirect: 'error',
          headers: { accept: 'text/html', ...(cookie ? { cookie } : {}) },
        });
        if (page === 0) cookie = sessionCookie(res);
        html = await res.text();
      } catch (err) {
        if (page === 0 || probing) throw err;
        console.warn(`taleobe: ${entry.name} stopped at page ${page + 1}: ${/** @type {any} */ (err)?.message}`);
        stop = 'fetch-error';
        break;
      }
      if (/<title>[^<]*Come Back Soon/i.test(html) && !/viewJobLink/.test(html)) {
        throw new Error(`taleobe: ${board.org} answered the maintenance page`);
      }
      if (page === 0 && !/\/ats\/careers\/v2\//.test(html)) {
        throw new Error(`taleobe: ${board.org} did not answer a Taleo career center page`);
      }
      const { jobs: rows, rawCount } = parseTaleoBePage(html, board, entry.name);
      let fresh = 0;
      for (const job of rows) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
        fresh++;
      }
      // The end is a short page (by the rows the source returned, not the rows kept). Offset paging
      // can also overlap while listings change, so one full page of already-seen rows does not end
      // the walk; the source repeats its last page past the end, so two repeats of the same page in a row
      // do. A page of already-seen rows that is NOT a copy of the page before it is overlap from a
      // changing list, not the end, so it neither ends the walk nor counts toward it.
      const sig = rows.map((j) => j.url).join('\n');
      dupPages = fresh === 0 ? (sig === lastSig ? dupPages + 1 : 0) : 0;
      lastSig = sig;
      if (rawCount < PAGE_SIZE || dupPages >= 2) break;
      if (page === pages - 1 && entryPages <= (probing ? ctxMax : Infinity)) stop = 'cap';
    }
    if (stop === 'cap') {
      console.warn(`taleobe: ${entry.name} stopped at the page ceiling (${entryPages}); raise max_pages on this entry`);
      return markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    if (stop === 'fetch-error') return markTruncated(jobs, 'fetch-error', { fetched: jobs.length });
    return jobs;
  },
};
