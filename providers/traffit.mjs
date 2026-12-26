// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Traffit provider (Traffit recruitment software, popular in Poland).
// Single-company ATS adapter for `tracked_companies:`. Auto-detects
// `https://<board>.traffit.com/...` career-site URLs.
//
// Every board's public career page is fed by
// `https://<board>.traffit.com/public/an/list/?limit=100&offset=N`, a JSON
// list of the published adverts (title, location, language, start date and
// the HTML description). Pages are walked until a short page.
//
// Learnt from the open-source `freehire` project (MIT,
// https://github.com/strelov1/freehire).

import { markTruncated } from '../lib/board-truncation.mjs';
import { coerceId } from './_ids.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchJsonWithRetry, sleep } from './_http.mjs';

const HOST_RE = /^(?!(?:www|api|app|cdn\d*|knowledge|help|status)\.)[a-z0-9][a-z0-9-]*\.traffit\.com$/;
const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 20;
const MAX_PAGES_CAP = 100;
const INTER_PAGE_DELAY_MS = 250;
// A 100-advert page with full descriptions is ~1 MB and can take longer than the 10 s default.
const LIST_TIMEOUT_MS = 30_000;

/**
 * Resolve the board host from an entry (`api` first, then `careers_url`).
 * @param {any} entry
 * @returns {string | null}
 */
function resolveHost(entry) {
  if (!entry || typeof entry !== 'object') return null;
  for (const raw of [entry.api, entry.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed;
    try {
      parsed = new URL(raw.trim());
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
    if (HOST_RE.test(host)) return host;
  }
  return null;
}

/** @param {any} entry */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  return Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
}

/** @param {unknown} v */
const str = (v) => (typeof v === 'string' ? v.trim() : '');

/**
 * Parse one page of the advert list. Exported for unit tests.
 * `rawCount` is what the source returned, before malformed rows are dropped.
 * @param {any} json
 * @param {string} host
 * @param {string} company
 * @returns {{ jobs: any[], rawCount: number }}
 */
export function parseTraffitPage(json, host, company) {
  const rows = json && Array.isArray(json.items) ? json.items : null;
  if (!rows) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`traffit: unexpected response for ${company} — expected items[], got: [${got}]`);
  }
  const jobs = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const title = htmlToText(str(r.title) || str(r.name));
    let url = '';
    try {
      const u = new URL(str(r.url));
      if (u.protocol === 'https:' && u.hostname.toLowerCase() === host && !u.username) url = u.href;
    } catch { /* unusable link: drop the row */ }
    if (!title || !url) continue;
    // `job_location` is the primary place; newer adverts list theirs in `locations[]`.
    const geos = [r.job_location, ...(Array.isArray(r.locations) ? r.locations : [])].filter((g) => g && typeof g === 'object');
    const places = [...new Set(geos.map((g) => [g.locality, g.region1, g.country].map(str).filter(Boolean).join(', ')).filter(Boolean))];
    const place = places.join(' | ');
    // Some boards keep only an intro in `description` and the rest of the advert
    // in the other three, in this order on the page.
    const description = htmlToText(
      [r.description, r.requirements, r.responsibilities, r.benefits].map(str).filter(Boolean).join('<br>'),
    );
    const startSec = typeof r.validStart === 'number' ? r.validStart : Number(r.validStart);
    const postedAt = Number.isFinite(startSec) && startSec > 0 ? startSec * 1000 : undefined;
    const advertId = coerceId(r.advertId);
    const requisition = coerceId(r.nrRef);
    const language = str(r.language);
    jobs.push({
      title,
      url,
      company,
      location: place,
      ...(places.length ? { locations: places } : {}),
      ...(description ? { description } : {}),
      ...(postedAt !== undefined ? { postedAt } : {}),
      ...(requisition ? { requisitionId: requisition } : {}),
      ...(language ? { language } : {}),
      ...(advertId && advertId === String(r.advertId)
        ? { listingIdentity: { ats_provider: 'traffit', board_slug: host.split('.')[0], posting_id: advertId } }
        : {}),
    });
  }
  return { jobs, rawCount: rows.length };
}

/** @type {Provider} */
export default {
  id: 'traffit',

  detect(entry) {
    const host = resolveHost(entry);
    return host ? { url: `https://${host}/public/an/list/` } : null;
  },

  async fetch(entry, ctx) {
    const host = resolveHost(entry);
    if (!host) throw new Error(`traffit: cannot derive a <board>.traffit.com host for ${entry?.name}`);
    const ctxMax = Number(ctx?.maxPages);
    const probing = Number.isInteger(ctxMax) && ctxMax > 0;
    const entryPages = resolveMaxPages(entry);
    const pages = Math.min(entryPages, probing ? ctxMax : Infinity);

    const jobs = [];
    const seen = new Set();
    /** @type {'complete' | 'cap' | 'fetch-error'} */
    let stop = 'complete';
    for (let page = 0; page < pages; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, `https://${host}/public/an/list/?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`, {
          redirect: 'error',
          timeoutMs: LIST_TIMEOUT_MS,
          headers: { accept: 'application/json' },
        });
      } catch (err) {
        // Page one failing is a broken board; a probe must see the rejection unwrapped.
        if (page === 0 || probing) throw err;
        console.warn(`traffit: ${entry.name} stopped at page ${page + 1}: ${/** @type {any} */ (err)?.message}`);
        stop = 'fetch-error';
        break;
      }
      const { jobs: rows, rawCount } = parseTraffitPage(json, host, entry.name);
      for (const job of rows) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      if (rawCount < PAGE_SIZE) break;
      if (page === pages - 1 && entryPages <= (probing ? ctxMax : Infinity)) stop = 'cap';
    }
    if (stop === 'cap') {
      console.warn(`traffit: ${entry.name} stopped at the page ceiling (${entryPages}); raise max_pages on this entry`);
      return markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    if (stop === 'fetch-error') return markTruncated(jobs, 'fetch-error', { fetched: jobs.length });
    return jobs;
  },
};
