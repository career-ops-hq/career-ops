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
// The walk ends only on proof the list is done (providers/_paginate.mjs): a page
// whose pager has no link to the next one, or a page with no postings. There is
// no page count: an entry `max_pages`/`max_jobs` is an explicit, reported sample.
//
// A tenant on the employer's own domain (a CNAME onto prospective) is not claimed
// and not read: only `<tenant>.prospective.ch` hosts are. A page without the
// `itemlist` container throws; a container with no postings is an empty board;
// posting markers that yield no row throw (markup change).

import { fetchTextWithRetry } from './_http.mjs';
import { visibleText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { paginate, reportWalks, pageRepeats } from './_paginate.mjs';

const TENANT_HOST_RE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.prospective\.ch$/;
const NOT_TENANTS = new Set(['www', 'direktlink', 'ohws']);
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
 * @returns {{ jobs: import('./_types.js').Job[], rows: { url: string | null, html: string }[], markers: number, nextPage: (n: number) => boolean }}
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
  /** every vacancy row the page carried, kept or not: the walk's progress is judged on these */
  const rows = [];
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
    rows.push({ url, html: win });
    if (!title || !url) continue;
    jobs.push({ title, url, company, location: tidyPlace(place) });
  }
  return {
    jobs,
    rows,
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
    const repeats = pageRepeats();
    /** @param {number} page */
    const fetchPage = async (page) => {
      const html = await fetchTextWithRetry(ctx, `https://${tenant}.prospective.ch/index.cfm?sprCd=en&wlgo=1&seq=${page}`, { redirect: 'error' });
      const { jobs: parsed, rows, markers, nextPage } = parseListPage(html, company);
      if (markers > 0 && parsed.length === 0) {
        throw new Error(`prospective: page ${page} of ${tenant} has vacancy markers but no row could be parsed — the listing markup changed`);
      }
      // The pager decides: a page with no pager link to the next one is the last.
      // A page that repeats earlier postings may still link onward, so the page's
      // own pager position is one of its rows next to every vacancy row it
      // carried (parsed or not); a source whose pager never ends hits the
      // helper's reported safety ceiling, not a silent count.
      // A second copy in a row of pages already served, with the pager still leading on, is a
      // server looping: the rest cannot be paged to (a partial read, not the end).
      if (markers > 0 && repeats(rows.map((row) => row.url ?? row.html)) >= 2 && nextPage(page + 1)) {
        throw Object.assign(new Error(`prospective: page ${page} of ${tenant} repeats pages already read`), { walkReason: 'repeated-page' });
      }
      return {
        items: parsed,
        rows: markers === 0 ? [] : [{ pagerSeq: page }, ...rows],
        next: nextPage(page + 1) ? page + 1 : null,
      };
    };
    const walk = await paginate(ctx, entry, { start: 1, fetchPage, idOf: (job) => job.url, rowId: (row) => row.url ?? (row.pagerSeq === undefined ? null : `seq:${row.pagerSeq}`), delayMs: INTER_PAGE_DELAY_MS });
    return reportWalks(walk.items, 'prospective', entry?.name || tenant, [walk.truncated]);
  },
};
