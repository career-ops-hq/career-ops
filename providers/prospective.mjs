// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// prospective.ch career-site provider (prospective Software AG, a Swiss ATS).
// Target list: `tracked_companies:`, one entry per employer. A tenant's public
// vacancy list is `https://<tenant>.prospective.ch/index.cfm?sprCd=en&wlgo=1&seq=<page>`.
//
//   - name: Example Prospective Co
//     careers_url: https://exampleco.prospective.ch/
//
// Two server-rendered list layouts exist and both are read:
//   - classic: `div.platform-item` with `itemlist_title` (an `onclick="window.open('<url>')"`
//     link to the posting on `*.prospective.ch`), `itemlist_niederlassung` (the place) and
//     a paged list; page N+1 is read only when the page links to `seq=N+1`;
//   - modern: `div.platform-item` with `itemlist_jobtitle` (an `<a href title>` to the
//     employer's own posting page, which is used as the job URL) and a `#workplace`
//     line; the boards checked list every posting on the one page.
// Each page is bounded by the provider's own page ceiling, whatever the pager says.
//
// A tenant on the employer's own domain (a CNAME onto prospective) is not claimed
// and not read: only `<tenant>.prospective.ch` hosts are. A page without the
// `itemlist` container throws; a container with no postings is an empty board;
// posting markers that yield no row throw (markup change).

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { visibleText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const TENANT_HOST_RE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.prospective\.ch$/;
const NOT_TENANTS = new Set(['www', 'direktlink', 'ohws']);
const DEFAULT_MAX_PAGES = 30;
const MAX_PAGES_CAP = 100;
const INTER_PAGE_DELAY_MS = 250;

/** @param {unknown} raw @returns {string | null} */
function tenantOf(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null; // the port is ignored: only the hostname names the tenant
  const m = TENANT_HOST_RE.exec(u.hostname.toLowerCase().replace(/\.$/, ''));
  return m && !NOT_TENANTS.has(m[1]) ? m[1] : null;
}

/** @param {any} entry */
function resolveTenant(entry) {
  const fromApi = tenantOf(entry?.api);
  const fromCareers = tenantOf(entry?.careers_url);
  if (fromApi && fromCareers && fromApi !== fromCareers) return null;
  return fromApi ?? fromCareers;
}

/** @param {any} entry */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  return Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
}

/** "Stäfa, Switzerland, Switzerland" -> "Stäfa, Switzerland". @param {string} text */
function tidyPlace(text) {
  const parts = text.split(',').map((p) => p.trim()).filter(Boolean);
  return parts.filter((p, i) => i === 0 || p.toLowerCase() !== parts[i - 1].toLowerCase()).join(', ');
}

/** @param {string} raw @param {boolean} vendorHostOnly @returns {string | null} */
function postingUrl(raw, vendorHostOnly) {
  try {
    const u = new URL(decodeEntities(raw).trim());
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (vendorHostOnly && !/(^|\.)prospective\.ch$/i.test(u.hostname)) return null;
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

const ITEMLIST_RE = /\bid="itemlist"/i;
const MARKER_RE = /\bitemlist_(?:title|jobtitle)\b/i;
const CLASSIC_RE = /<div\b[^>]*\bclass="itemlist_title"[^>]*>\s*<a\b[^>]*\bonclick="window\.open\('([^']+)'[^>]*>([\s\S]*?)<\/a>/i;
const MODERN_RE = /<div\b[^>]*\bclass="itemlist_jobtitle"[^>]*>\s*<a\b[^>]*\bhref="([^"]+)"([^>]*)>([\s\S]*?)<\/a>/i;
const PLACE_CLASSIC_RE = /<div\b[^>]*\bclass="itemlist_niederlassung"[^>]*>([\s\S]*?)<\/div>/i;
const PAGER_TAG_RE = /<a\b[^>]*\bclass=["']backfor[\w-]*["'][^>]*>/gi;
const PLACE_MODERN_RE = /<div\b[^>]*\bid="workplace"[^>]*>([\s\S]*?)<\/div>/i;

/**
 * Parse one list page. Exported for unit tests.
 * @param {string} html
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], markers: number, nextPage: (n: number) => boolean }}
 */
export function parseListPage(html, company) {
  const source = String(html ?? '');
  if (!ITEMLIST_RE.test(source)) throw new Error('prospective: response is not a prospective.ch vacancy list (no itemlist container)');
  /** @type {import('./_types.js').Job[]} */
  const pagerSeqs = new Set();
  for (const tag of source.matchAll(PAGER_TAG_RE)) {
    const seq = /[?&;]seq=(\d+)(?!\d)/.exec(tag[0])?.[1];
    if (seq) pagerSeqs.add(Number(seq));
  }
  const jobs = [];
  const windows = source.split(/<div\b[^>]*\bclass="platform-item"[^>]*>/i).slice(1);
  let markers = 0;
  for (const win of windows) {
    if (!MARKER_RE.test(win)) continue;
    markers++;
    const classic = CLASSIC_RE.exec(win);
    const modern = classic ? null : MODERN_RE.exec(win);
    let title = '';
    let url = null;
    let place = '';
    if (classic) {
      title = visibleText(classic[2]);
      url = postingUrl(classic[1], true);
      place = visibleText(PLACE_CLASSIC_RE.exec(win)?.[1] ?? '');
    } else if (modern) {
      const attr = /\btitle="([^"]*)"/i.exec(modern[2])?.[1];
      title = attr ? visibleText(attr) : visibleText(modern[3].replace(/<span\b[\s\S]*?<\/span>/gi, ' '));
      url = postingUrl(modern[1], false);
      place = visibleText((PLACE_MODERN_RE.exec(win)?.[1] ?? '').replace(/<img\b[^>]*>/gi, ' '));
    }
    if (!title || !url) continue;
    jobs.push({ title, url, company, location: tidyPlace(place) });
  }
  return {
    jobs,
    markers,
    // Only the pager's own links (class `backfor...`) advertise another page: an employer posting
    // URL elsewhere on the page that happens to carry `seq=2` must not.
    nextPage: (n) => pagerSeqs.has(n),
  };
}

/** @type {Provider} */
export default {
  id: 'prospective',

  detect(entry) {
    const tenant = resolveTenant(entry);
    return tenant ? { url: `https://${tenant}.prospective.ch/` } : null;
  },

  async fetch(entry, ctx) {
    const tenant = resolveTenant(entry);
    if (!tenant) throw new Error(`prospective: expected an https <tenant>.prospective.ch careers_url for ${entry?.name ?? 'entry'}`);
    const company = String(entry?.name ?? '');
    const ctxMax = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const entryMax = resolveMaxPages(entry);
    const maxPages = Math.min(entryMax, ctxMax);

    /** @type {import('./_types.js').Job[]} */
    const jobs = [];
    const seen = new Set();
    let capped = false;
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const html = await fetchTextWithRetry(ctx, `https://${tenant}.prospective.ch/index.cfm?sprCd=en&wlgo=1&seq=${page}`, { redirect: 'error' });
      const { jobs: parsed, markers, nextPage } = parseListPage(html, company);
      if (markers > 0 && parsed.length === 0) {
        throw new Error(`prospective: page ${page} of ${tenant} has vacancy markers but no row could be parsed — the listing markup changed`);
      }
      for (const job of parsed) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      // The pager decides: a page with no pager link to the next one is the last. A page that
      // repeats earlier postings may still link onward; the page ceiling bounds a source that lies.
      if (markers === 0 || !nextPage(page + 1)) break;
      if (page === maxPages && entryMax <= ctxMax) capped = true;
    }
    if (capped) {
      console.warn(`prospective: ${entry?.name || tenant}: stopped at max_pages (${maxPages}) with more pages possible; raise max_pages on this entry`);
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    return jobs;
  },
};
