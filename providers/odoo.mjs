// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Odoo Recruitment website provider (Odoo S.A., https://www.odoo.com). Target
// list: `tracked_companies:`, one entry per employer. A company's public job
// list is the website's `/jobs` page (the Website + Recruitment apps), paged at
// `/jobs/page/N`.
//
//   - name: Example Odoo Co
//     careers_url: https://exampleco.odoo.com/jobs
//
// `detect()` claims `<tenant>.odoo.com` hosts only. An Odoo website on the
// employer's own domain has no vendor host to recognise: set `provider: odoo`
// and point `careers_url` at it (only the host is used; it must be a public
// named https host: no credentials, port, IP address or local name).
//
// The list is server-rendered. Posting links are `/jobs/<slug>-<id>` (Odoo 17+)
// or `/jobs/detail/<slug>-<id>` (older), each card holding the title (`<h3>`), the
// place (`itemprop="addressLocality"` and `addressCountry`, or `streetAddress` on
// older versions) and the department (the line after the sitemap icon). The same
// link can occur outside the card list (menus), so rows are merged by path. The
// publication date is not read: older versions print it as dd/mm/yyyy or mm/dd/yyyy
// by locale. A further page is requested only when the page links to
// `/jobs/page/<n+1>` (Odoo's own pager), always bounded by the provider's page ceiling.
//
// A page with no Odoo recruitment container throws; a container with no postings
// is an empty board; posting links that yield no card throw (markup change).

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { visibleText } from './_html-to-text.mjs';
import { isPublicNamedHost } from './_public-host.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const TENANT_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.odoo\.com$/;
const DEFAULT_MAX_PAGES = 30;
const MAX_PAGES_CAP = 100;
const INTER_PAGE_DELAY_MS = 250;
const MARKER_RE = /o_website_hr_recruitment|oe_website_jobs/;
const LINK_RE = /<a\b[^>]*\bhref="(\/jobs\/(?:detail\/)?[^"\/?#\s]+-\d+)(?:\?[^"]*)?"[^>]*>/gi;

/**
 * @param {unknown} raw
 * @param {boolean} [ignorePort] - a vendor tenant is resolved by hostname only; the port is dropped
 * @returns {string | null} an https host with no credentials (and no port unless ignored)
 */
function hostOf(raw, ignorePort = false) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' || u.username || u.password || (u.port && !ignorePort)) return null;
    return u.hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
}

/** Tenant host of an auto-detected entry (`*.odoo.com` only). @param {any} entry */
function vendorHost(entry) {
  // Each candidate is validated on its own: a non-Odoo `api` value must not
  // hide a valid Odoo careers_url on the same entry.
  const a = hostOf(entry?.api, true);
  const c = hostOf(entry?.careers_url, true);
  const av = a && TENANT_HOST_RE.test(a) ? a : null;
  const cv = c && TENANT_HOST_RE.test(c) ? c : null;
  if (av && cv && av !== cv) return null;
  return av ?? cv;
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
 * @returns {{ jobs: import('./_types.js').Job[], links: number, hasPage: (n: number) => boolean }}
 */
export function parseListPage(html, host, company) {
  const source = String(html ?? '');
  if (!MARKER_RE.test(source)) throw new Error('odoo: response is not an Odoo recruitment page (no jobs container)');
  /** @type {{ at: number, path: string }[]} */
  const anchors = [];
  LINK_RE.lastIndex = 0;
  let m;
  while ((m = LINK_RE.exec(source)) !== null) anchors.push({ at: m.index, path: m[1] });
  /** @type {Map<string, { title: string, location: string, department: string }>} */
  const byPath = new Map();
  const closeRe = /<\/a>/gi;
  for (let i = 0; i < anchors.length; i++) {
    // The card is the anchor's own content, up to its `</a>`. An anchor with no `</a>` before the
    // next posting link has no card of its own and is skipped: a menu link before an unrelated
    // heading must not borrow that heading as its title. (Offsets stay in `source`.)
    closeRe.lastIndex = anchors[i].at;
    const close = closeRe.exec(source);
    if (!close || close.index > (anchors[i + 1]?.at ?? source.length)) continue;
    const win = source.slice(anchors[i].at, close.index);
    const title = visibleText(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i.exec(win)?.[1] ?? '');
    const locality = visibleText(/itemprop="addressLocality"[^>]*>([\s\S]*?)<\/span>/i.exec(win)?.[1] ?? '');
    const country = visibleText(/itemprop="addressCountry"[^>]*>([\s\S]*?)<\/span>/i.exec(win)?.[1] ?? '');
    const street = visibleText(/itemprop="streetAddress"[^>]*>([\s\S]*?)<\/span>/i.exec(win)?.[1] ?? '');
    const department = visibleText(/fa-sitemap[^>]*><\/i>\s*<span[^>]*>([\s\S]*?)<\/span>/i.exec(win)?.[1] ?? '');
    const location = [locality, country].filter(Boolean).join(', ') || street;
    const prev = byPath.get(anchors[i].path);
    if (!prev || (!prev.title && title)) byPath.set(anchors[i].path, { title, location, department });
  }
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  for (const [path, v] of byPath) {
    if (!v.title) continue;
    jobs.push({ title: v.title, url: `https://${host}${path}`, company, location: v.location, ...(v.department ? { department: v.department } : {}) });
  }
  // `links` counts every matched posting anchor, including one skipped above for having no
  // closing `</a>`: a page whose only posting link is unclosed must read as a markup change
  // (links > 0, no cards), not as an empty board.
  return { jobs, links: new Set(anchors.map((a) => a.path)).size, hasPage: (n) => new RegExp(`href="/jobs/page/${n}(?:[?"#])`).test(source) };
}

/** @type {Provider} */
export default {
  id: 'odoo',

  detect(entry) {
    const host = vendorHost(entry);
    return host ? { url: `https://${host}/jobs` } : null;
  },

  async fetch(entry, ctx) {
    const host = vendorHost(entry) ?? [entry?.api, entry?.careers_url].map((v) => hostOf(v)).find((h) => h && isPublicNamedHost(h));
    if (!host || !isPublicNamedHost(host)) {
      throw new Error(`odoo: careers_url must be a public named https host (no credentials, port, IP address or local name) for ${entry?.name ?? 'entry'}`);
    }
    const company = String(entry?.name ?? '');
    const ctxMax = Number.isFinite(ctx?.maxPages) && ctx.maxPages > 0 ? Math.max(1, Math.floor(ctx.maxPages)) : Infinity;
    const entryMax = resolveMaxPages(entry);
    const maxPages = Math.min(entryMax, ctxMax);

    /** @type {import('./_types.js').Job[]} */
    const jobs = [];
    const seen = new Set();
    let capped = false;
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const url = `https://${host}/jobs${page > 1 ? `/page/${page}` : ''}`;
      const html = await fetchTextWithRetry(ctx, url, { redirect: 'error' });
      const { jobs: parsed, links, hasPage } = parseListPage(html, host, company);
      if (links > 0 && parsed.length === 0) {
        throw new Error(`odoo: ${url} links to postings but no card could be parsed — the listing markup changed`);
      }
      for (const job of parsed) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      // Odoo's own pager decides: a page repeating earlier postings may still link onward. The
      // page ceiling bounds a source that links forever.
      if (!hasPage(page + 1)) break;
      if (page === maxPages && entryMax <= ctxMax) capped = true;
    }
    if (capped) {
      console.warn(`odoo: ${entry?.name || host}: stopped at max_pages (${maxPages}) with more pages possible; raise max_pages on this entry`);
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    return jobs;
  },
};
