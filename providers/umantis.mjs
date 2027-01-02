// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Abacus Umantis (Abacus Umantis AG, https://www.abacus-umantis.com) career-site
// provider. Target list: `tracked_companies:`, one entry per employer. Hosted tenants
// live at `recruitingapp-<n>.de.umantis.com` (or `recruitingapp-<n>.umantis.com`) and
// are claimed by `detect()`:
//
//   - name: Example Umantis Co
//     careers_url: https://recruitingapp-1234.de.umantis.com/Jobs/All
//
// Umantis careers pages on the employer's own domain (`jobs.exampleco.com`) have no
// vendor host to recognise, so they are explicit-only: set `provider: umantis` and
// `careers_url` on that host (public named https host: no credentials, port, IP
// address or local name; only the host is used).
//
// The full list is `https://<host>/Jobs/All`: a server-rendered table whose posting
// links are `/Vacancies/<id>/Description/<n>` with class `HSTableLinkSubTitle`. The
// columns are tenant-configured, so only what has a fixed meaning is read: the title,
// the link, a "Location" / "Standort" / "Ort" column when the tenant's markup labels
// one, and an "Online since" / "Online seit" date when the row prints one. No place
// is guessed from unlabelled columns. Pages are 10 rows; the next page is the
// pager's own `NextLink` (`?tc<id>=p<n>&_search_token<id>=...`, read from the
// `table-navigation` element and checked against that shape), never a constructed
// guess, and the walk is bounded by the provider's own page ceiling.
//
// A page with no Umantis table marker throws; a marked page with no postings is an
// empty board; posting links that yield no row throw (markup change).

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { visibleText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { isPublicNamedHost } from './_public-host.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const VENDOR_HOST_RE = /^recruitingapp-\d+\.(?:[a-z]{2}\.)?umantis\.com$/;
const DEFAULT_MAX_PAGES = 50;
const MAX_PAGES_CAP = 200;
const INTER_PAGE_DELAY_MS = 250;
const NEXT_QUERY_RE = /^\?tc\d+=p\d+(?:&_search_token\d+=\d+)?$/;
// Structural listing markup only: the vendor name alone ("Umantis maintenance") is not a job list.
const MARKER_RE = /HSTable|tableaslist|table-as-list|<table-navigation\b/i;

/** @param {unknown} raw @returns {string | null} */
function hostOf(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    return u.hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
}

/** @param {any} entry */
function vendorHost(entry) {
  // Each candidate is validated on its own: a non-Umantis `api` value must not
  // hide a valid Umantis careers_url on the same entry.
  const a = hostOf(entry?.api);
  const c = hostOf(entry?.careers_url);
  const av = a && VENDOR_HOST_RE.test(a) ? a : null;
  const cv = c && VENDOR_HOST_RE.test(c) ? c : null;
  if (av && cv && av !== cv) return null;
  return av ?? cv;
}

/** @param {any} entry */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  return Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
}

const LABELS = /^(?:location|standort|ort|arbeitsort|einsatzort|place of work)$/i;

/**
 * Parse one list page. Exported for unit tests.
 * @param {string} html
 * @param {string} host
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], links: number, next: string | null }}
 */
export function parseListPage(html, host, company) {
  const source = String(html ?? '');
  if (!MARKER_RE.test(source)) throw new Error('umantis: response is not an Umantis job list (no table marker)');
  /** @type {{ at: number, tag: string }[]} */
  const anchors = [];
  const tagRe = /<a\b[^>]*>/gi;
  let m;
  while ((m = tagRe.exec(source)) !== null) {
    if (/\bclass="[^"]*\bHSTableLinkSubTitle\b/i.test(m[0])) anchors.push({ at: m.index, tag: m[0] });
  }
  const links = (source.match(/\/Vacancies\/\d+\/Description\/\d+/g) ?? []).length;
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  for (let i = 0; i < anchors.length; i++) {
    const href = /\bhref="([^"]*)"/i.exec(anchors[i].tag)?.[1];
    const path = href ? decodeEntities(href) : '';
    if (!/^\/Vacancies\/\d+\/Description\/\d+$/.test(path)) continue;
    const win = source.slice(anchors[i].at, anchors[i + 1]?.at ?? source.length);
    const title = visibleText(/<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(win)?.[1] ?? '');
    if (!title) continue;
    let location = '';
    for (const c of win.matchAll(/id="column_label_\d+"[^>]*>([\s\S]*?)<\/span>[\s\S]*?id="column_value_\d+"[^>]*>([\s\S]*?)<\/span>/gi)) {
      if (LABELS.test(visibleText(c[1]))) { location = visibleText(c[2]); break; }
    }
    const d = /Online (?:seit|since)\s*:?\s*(\d{2})\.(\d{2})\.(\d{4})/i.exec(visibleText(win));
    const ms = d ? Date.UTC(Number(d[3]), Number(d[2]) - 1, Number(d[1])) : NaN;
    jobs.push({ title, url: `https://${host}${path}`, company, location, ...(Number.isNaN(ms) ? {} : { postedAt: ms }) });
  }

  /** @type {string | null} */
  let next = null;
  const nav = /<table-navigation\b[^>]*\binitial-data-string="([^"]*)"/i.exec(source)?.[1];
  if (nav !== undefined) { // an empty attribute is a present pager with unreadable data (it throws below), not a last page
    let data;
    try {
      data = JSON.parse(decodeEntities(nav));
    } catch {
      // A present pager we cannot read is not "the last page": stopping here would return a partial board as complete.
      throw new Error('umantis: the table-navigation pager data is not valid JSON — the listing markup changed');
    }
    const link = data?.NextLink;
    // A valid pager whose next link is inactive (or absent) is the normal last page.
    const q = typeof link?.EnhancedUrl === 'string' ? decodeEntities(link.EnhancedUrl).replace(/#.*$/, '') : '';
    if (link?.FieldIsActive !== 0 && NEXT_QUERY_RE.test(q)) next = q; // any other URL is never followed
  }
  return { jobs, links, next };
}

/** @type {Provider} */
export default {
  id: 'umantis',

  detect(entry) {
    const host = vendorHost(entry);
    return host ? { url: `https://${host}/Jobs/All` } : null;
  },

  async fetch(entry, ctx) {
    const host = vendorHost(entry) ?? [entry?.api, entry?.careers_url].map(hostOf).find((h) => h && isPublicNamedHost(h));
    if (!host || !isPublicNamedHost(host)) {
      throw new Error(`umantis: careers_url must be a public named https host (no credentials, port, IP address or local name) for ${entry?.name ?? 'entry'}`);
    }
    const company = String(entry?.name ?? '');
    const ctxMax = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const entryMax = resolveMaxPages(entry);
    const maxPages = Math.min(entryMax, ctxMax);

    /** @type {import('./_types.js').Job[]} */
    const jobs = [];
    const seen = new Set();
    let query = '';
    let capped = false;
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const url = `https://${host}/Jobs/All${query}`;
      const html = await fetchTextWithRetry(ctx, url, { redirect: 'error' });
      const { jobs: parsed, links, next } = parseListPage(html, host, company);
      if (links > 0 && parsed.length === 0) {
        throw new Error(`umantis: ${url} links to vacancies but no row could be parsed — the listing markup changed`);
      }
      for (const job of parsed) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      // The pager decides. A page repeating earlier vacancies may still link onward; the page
      // ceiling bounds a source that keeps linking.
      if (!next) break;
      query = next;
      if (page === maxPages && entryMax <= ctxMax) capped = true;
    }
    if (capped) {
      console.warn(`umantis: ${entry?.name || host}: stopped at max_pages (${maxPages}) with more pages possible; raise max_pages on this entry`);
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    return jobs;
  },
};
