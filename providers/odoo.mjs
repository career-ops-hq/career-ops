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
// `/jobs/page/<n+1>` (Odoo's own pager). The walk ends only on proof the board is
// done (providers/_paginate.mjs): no link onward, or an empty page. A page that
// repeats postings but links onward is followed (the pager is the proof). An entry
// `max_pages` is an explicit, reported sample; ctx.maxPages a silent probe bound.
//
// A page with no Odoo recruitment container throws; a container with no postings
// is an empty board; posting links that yield no card throw (markup change).

import { fetchTextWithRetry } from './_http.mjs';
import { visibleText } from './_html-to-text.mjs';
import { paginate, reportWalks, pageRepeats } from './_paginate.mjs';

const TENANT_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.odoo\.com$/;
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

/** @param {string} h */
function isPublicNamedHost(h) {
  return h.includes('.') && !h.startsWith('[') && !/^\d+(?:\.\d+){0,3}$/.test(h) && !/^0x[0-9a-f]+$/i.test(h)
    && !/(^|\.)(localhost|local|internal|localdomain|home\.arpa|lan)$/.test(h);
}

/** Tenant host of an auto-detected entry (`*.odoo.com` only). @param {any} entry */
function vendorHost(entry) {
  const a = hostOf(entry?.api, true);
  const c = hostOf(entry?.careers_url, true);
  if (a && c && a !== c) return null;
  const h = a ?? c;
  return h && TENANT_HOST_RE.test(h) ? h : null;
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
  return { jobs, paths: [...new Set(anchors.map((a) => a.path))], links: new Set(anchors.map((a) => a.path)).size, hasPage: (n) => new RegExp(`href="/jobs/page/${n}(?:[?"#])`).test(source) };
}

/** @type {Provider} */
export default {
  id: 'odoo',

  detect(entry) {
    const host = vendorHost(entry);
    return host ? { url: `https://${host}/jobs` } : null;
  },

  async fetch(entry, ctx) {
    const host = vendorHost(entry) ?? hostOf(entry?.api || entry?.careers_url);
    if (!host || !isPublicNamedHost(host)) {
      throw new Error(`odoo: careers_url must be a public named https host (no credentials, port, IP address or local name) for ${entry?.name ?? 'entry'}`);
    }
    const company = String(entry?.name ?? '');
    const repeats = pageRepeats();
    const walk = await paginate(ctx, entry, {
      start: 1,
      idOf: (job) => job.url,
      // Odoo's own pager is the proof of progress: a page that repeats earlier
      // postings but links onward is still followed, so a row is keyed by its
      // page as well as its posting path. A pager that never ends meets the
      // shared safety ceiling.
      rowId: (/** @type {{ page: number, path: string }} */ row) => `${row.page}:${row.path}`,
      delayMs: INTER_PAGE_DELAY_MS,
      fetchPage: async (page) => {
        const url = `https://${host}/jobs${page > 1 ? `/page/${page}` : ''}`;
        const html = await fetchTextWithRetry(ctx, url, { redirect: 'error' });
        const { jobs: parsed, paths, links, hasPage } = parseListPage(html, host, company);
        if (links > 0 && parsed.length === 0) {
          throw new Error(`odoo: ${url} links to postings but no card could be parsed — the listing markup changed`);
        }
        // Odoo's own pager decides whether there is a next page. A second copy in
        // a row of pages already served, while the pager still leads on, is a server
        // looping, so the rest cannot be paged to: a partial read, not the end.
        if (repeats(paths) >= 2 && hasPage(page + 1)) {
          throw Object.assign(new Error(`odoo: ${url} repeats pages already read`), { walkReason: 'repeated-page' });
        }
        return { rows: paths.map((path) => ({ page, path })), items: parsed, next: hasPage(page + 1) ? page + 1 : null };
      },
    });
    return reportWalks(walk.items, 'odoo', entry?.name || host, [walk.truncated]);
  },
};
