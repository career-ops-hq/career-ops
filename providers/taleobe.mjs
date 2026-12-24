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
// `searchResults?next&rowFrom=<10, 20, ...>` in that session, ten rows a page.
// The list has no description or date.
//
// The walk ends only on proof the board is done (providers/_paginate.mjs): a
// short page, or the source repeating its last page twice past the end. An
// entry max_pages is an explicit, reported sample.

import { paginate, reportWalks, parsePage, pageRepeats } from './_paginate.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { visibleText } from './_html-to-text.mjs';
import { fetchResponseWithRetry } from './_http.mjs';

const HOST_RE = /^(?!static)[a-z0-9][a-z0-9-]*\.tbe\.taleo\.net$/;
const INSTANCE_RE = /^\/([\w-]+)\/ats\/careers\/v2\//;
const ORG_RE = /^[\w-]{1,40}$/;
const CWS_RE = /^\d{1,4}$/;
const PAGE_SIZE = 10;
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

/**
 * Parse one search page. `rawCount` is how many requisition rows the page held.
 * Throws when requisition links are present but no row could be built.
 * Exported for unit tests.
 * @param {string} html
 * @param {{ base: string, org: string, cws: string }} board
 * @param {string} company
 * `rids` is every requisition id the page linked, in order, kept or not.
 * @returns {{ jobs: any[], rawCount: number, rids: string[] }}
 */
export function parseTaleoBePage(html, board, company) {
  const jobs = [];
  /** @type {string[]} */
  const rids = [];
  let rawCount = 0;
  const re = /<a\b[^>]*\bhref=["'][^"']*viewRequisition\?[^"']*\brid=(\d+)[^"']*["'][^>]*\bclass=["'][^"']*\bviewJobLink\b[^"']*["'][^>]*>([\s\S]*?)<\/a>(?=([\s\S]{0,600}))/gi;
  for (const m of String(html).matchAll(re)) {
    rawCount++;
    rids.push(m[1]);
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
  return { jobs, rawCount, rids };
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

    let cookie = '';
    const repeats = pageRepeats();
    /** @param {number} page */
    const fetchPage = async (page) => {
      const url = page === 0
        ? `${board.base}/searchResults?org=${board.org}&cws=${board.cws}`
        : `${board.base}/searchResults?next&rowFrom=${page * PAGE_SIZE}&act=null&sortColumn=null&sortOrder=null`;
      const res = await fetchResponseWithRetry(ctx, url, {
        redirect: 'error',
        headers: { accept: 'text/html', ...(cookie ? { cookie } : {}) },
      });
      if (page === 0) cookie = sessionCookie(res);
      const html = await res.text();
      // A wrong answer (maintenance page, changed markup) fails the board on
      // page one and is a reported 'malformed-page' partial read later.
      const parsed = parsePage(() => {
        if (/<title>[^<]*Come Back Soon/i.test(html) && !/viewJobLink/.test(html)) {
          throw new Error(`taleobe: ${board.org} answered the maintenance page`);
        }
        if (page === 0 && !/\/ats\/careers\/v2\//.test(html)) {
          throw new Error(`taleobe: ${board.org} did not answer a Taleo career center page`);
        }
        return parseTaleoBePage(html, board, entry.name);
      });
      const { jobs: rows, rawCount, rids } = parsed;
      // The repeat test reads the requisitions the source linked, kept or not: a
      // page of title-less rows is a copy only of a page with the same requisition ids.
      // The end is a short page (by the rows the source returned, not the rows kept). Offset paging
      // can also overlap while listings change, so one full page of already-seen rows does not end
      // the walk; the source repeats its last page past the end, so two repeats of served pages in a row
      // do. A page of already-seen rows that is NOT a copy of a page already served is overlap from a
      // changing list, not the end, so it neither ends the walk nor counts toward it. That is why
      // progress ids are row positions, not posting ids: the helper's "page of only seen ids" end would
      // stop at the first overlap page; the repeat rule below is this source's proof of its end, and an
      // endless source still meets the helper's safety ceiling.
      const dupPages = repeats(rids);
      return {
        items: rows,
        rows: rids.map((rid, i) => ({ position: page * PAGE_SIZE + i, rid })),
        next: rawCount < PAGE_SIZE ? null : page + 1,
        ...(dupPages >= 2 ? { end: 'repeats-last-page' } : {}),
      };
    };

    // Progress is a row's position, by design (see above): the repeat rule is
    // this source's proof of its end.
    const walk = await paginate(ctx, entry, { start: 0, fetchPage, idOf: (job) => job.url, rowId: (row) => `row:${row.position}`, delayMs: INTER_PAGE_DELAY_MS });
    if (walk.error) console.warn(`taleobe: ${entry.name} stopped at page ${walk.pages + 1}: ${/** @type {any} */ (walk.error)?.message}`);
    return reportWalks(walk.items, 'taleobe', entry?.name, [walk.truncated]);
  },
};
