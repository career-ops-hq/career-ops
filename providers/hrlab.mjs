// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// HRlab (HRlab GmbH, https://www.hrlab.de) career-page provider. Target list:
// `tracked_companies:`, one entry per employer. Every tenant's public vacancy
// list is `https://app.hrlab.de/<lang>/jobs/<tenant>`.
//
//   - name: Example HRlab Co
//     careers_url: https://app.hrlab.de/en/jobs/exampleco
//
// The list page is server-rendered: one card per vacancy, an `<a>` to
// `/<lang>/jobs/<tenant>/<id>` holding the title in an `<h3>` and a free-text
// line in a `<span>` ("Full-time - City - Hybrid" on one tenant, a sentence on
// another). That line has no fixed grammar, so it is never read as a place:
// `location` is empty on the default path and no place is ever guessed. There
// is no pagination on the boards checked on 2026-12-09 (the heading reads
// "N Vacancies" and every card is on the one page).
//
// Opt-in enrichment (`hrlab: { fetchDetails: true, detailLimit: 25 }` on the
// entry) fetches each posting page, in order, to fill `location` (the "Location"
// entry of the page's about-list), `postedAt` ("Online since dd/mm/yyyy") and
// `description`. It is paced and retried like any detail loop, skipped while a
// health probe runs (`ctx.maxPages`), and a posting page that fails keeps the
// card row as it is. The page's JSON-LD is not read: it is invalid JSON.
//
// A page without an HRlab marker throws; a marked page with no vacancy links is
// an empty board; vacancy links with no parseable card throw (markup change).

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { visibleText, htmlToText } from './_html-to-text.mjs';

const HOST = 'app.hrlab.de';
const SLUG_RE = /^[\w-]{1,100}$/;
const DETAIL_PACE_MS = 500;
const DEFAULT_DETAIL_LIMIT = 25;
const MAX_DETAIL_LIMIT = 100;

/** The board slug from `/<lang>/jobs/<slug>[/...]` (the language segment is optional). @param {unknown} raw */
function slugOf(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  if (u.hostname.toLowerCase().replace(/\.$/, '') !== HOST) return null;
  const m = /^\/(?:[a-z]{2}\/)?jobs\/([^/]+)/i.exec(u.pathname);
  return m && SLUG_RE.test(m[1]) ? m[1] : null;
}

/** @param {any} entry */
function resolveSlug(entry) {
  const fromApi = slugOf(entry?.api);
  const fromCareers = slugOf(entry?.careers_url);
  if (fromApi && fromCareers && fromApi !== fromCareers) return null;
  return fromApi ?? fromCareers;
}

/** @param {any} entry */
function detailConfig(entry) {
  const cfg = entry?.hrlab ?? {};
  const n = cfg.detailLimit;
  return {
    fetchDetails: cfg.fetchDetails === true,
    detailLimit: Number.isInteger(n) && n > 0 ? Math.min(n, MAX_DETAIL_LIMIT) : DEFAULT_DETAIL_LIMIT,
  };
}

const MARKER_RE = /hrlab/i;
const VACANCY_LINK_RE = /\bhref="\/(?:[a-z]{2}\/)?jobs\/[\w-]+\/\d+"/i;

/**
 * Cards of a list page. Exported for unit tests.
 * @param {string} html
 * @param {string} slug
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseListPage(html, slug, company) {
  const source = String(html ?? '');
  if (!MARKER_RE.test(source)) throw new Error('hrlab: response is not an HRlab page');
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  const seen = new Set();
  const re = /<a\b[^>]*\bhref="\/(?:[a-z]{2}\/)?jobs\/([\w-]+)\/(\d+)"[^>]*>\s*<h3\b[^>]*>([\s\S]*?)<\/h3>/gi;
  let m;
  while ((m = re.exec(source)) !== null) {
    if (m[1] !== slug || seen.has(m[2])) continue;
    const title = visibleText(m[3]);
    if (!title) continue;
    seen.add(m[2]);
    jobs.push({ title, url: `https://${HOST}/en/jobs/${slug}/${m[2]}`, company, location: '' });
  }
  if (jobs.length === 0 && VACANCY_LINK_RE.test(source)) {
    throw new Error('hrlab: the page links to vacancies but no card could be parsed — the listing markup changed');
  }
  return jobs;
}

/**
 * Place, date and text of a posting page. Exported for unit tests.
 * @param {string} html
 * @returns {{ location: string, postedAt?: number, description: string }}
 */
export function parsePostingPage(html) {
  const source = String(html ?? '');
  const article = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(source)?.[1] ?? '';
  const about = (/** @type {string} */ label) =>
    visibleText(new RegExp(`<b>\\s*(?:${label})\\s*</b>\\s*<span[^>]*>([\\s\\S]*?)</span>`, 'i').exec(article)?.[1] ?? '');
  const d = /Online since\s+(\d{2})\/(\d{2})\/(\d{4})/i.exec(article) ?? /Online seit\s+(\d{2})\.(\d{2})\.(\d{4})/i.exec(article);
  let postedAt;
  if (d) {
    const ms = Date.UTC(Number(d[3]), Number(d[2]) - 1, Number(d[1]));
    if (!Number.isNaN(ms)) postedAt = ms;
  }
  // The text starts at the first block element after the about-list.
  const afterAbout = Math.max(article.lastIndexOf('about-text'), 0);
  const body = article.slice(afterAbout).replace(/^[\s\S]*?(?=<(?:p|ul|ol|h[2-6]|table)\b)/i, '')
    .replace(/<a\b[^>]*\/apply[\s\S]*?<\/a>/gi, '');
  return {
    location: about('Location|Standort|Ort'),
    ...(postedAt !== undefined ? { postedAt } : {}),
    description: /<(?:p|ul|ol|h[2-6]|table)\b/i.test(article.slice(afterAbout)) ? htmlToText(body) : '',
  };
}

/** @type {Provider} */
export default {
  id: 'hrlab',

  detect(entry) {
    const slug = resolveSlug(entry);
    return slug ? { url: `https://${HOST}/en/jobs/${slug}` } : null;
  },

  async fetch(entry, ctx) {
    const slug = resolveSlug(entry);
    if (!slug) throw new Error(`hrlab: expected an https://${HOST}/<lang>/jobs/<tenant> careers_url for ${entry?.name ?? 'entry'}`);
    const html = await fetchTextWithRetry(ctx, `https://${HOST}/en/jobs/${encodeURIComponent(slug)}`, { redirect: 'error' });
    const jobs = parseListPage(html, slug, String(entry?.name ?? ''));

    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;
    const { fetchDetails, detailLimit } = detailConfig(entry);
    if (!fetchDetails || probing) return jobs;

    const candidates = jobs.slice(0, detailLimit);
    for (let i = 0; i < candidates.length; i++) {
      if (i > 0) await sleep(DETAIL_PACE_MS, ctx);
      const job = candidates[i];
      try {
        const detail = parsePostingPage(await fetchTextWithRetry(ctx, job.url, { redirect: 'error' }));
        if (detail.location) job.location = detail.location;
        if (detail.postedAt !== undefined) job.postedAt = detail.postedAt;
        if (detail.description) job.description = detail.description;
      } catch {
        // Enrichment is best-effort: the card row stands.
      }
    }
    return jobs;
  },
};
