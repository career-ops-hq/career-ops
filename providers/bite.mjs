// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// BITE provider (b-ite.com "Bewerbermanager" jobs-api, German mid-market ATS).
// Single-company ATS adapter for `tracked_companies:`.
//
// A career page embeds the jobs-api loader with
// `data-bite-jobs-api-listing="<customer>:<listing>"`. The loader reads the
// listing definition `https://cs-assets.b-ite.com/<customer>/jobs-api/<listing>.min.js`,
// which carries a PUBLIC API key (it is served to every visitor's browser),
// and then POSTs `https://jobs.b-ite.com/api/v1/postings/search` with that key.
// This provider does the same two steps: it reads the key out of the listing
// definition at run time (nothing is stored or configured), then pages the
// search. The list has no description. Posting URLs point at the employer's own
// career domain, taken from the response.
//
// The search walk ends only on proof the listing is done
// (providers/_paginate.mjs): a short or empty page, or a page of ids already
// seen. An entry max_pages is an explicit, reported sample.
//
// Configure either the listing definition URL (auto-detected, as `api:` or
// `careers_url:`) or `provider: bite` with `bite: { customer, listing }`.

import { paginate, reportWalks } from './_paginate.mjs';
import { coerceId } from './_ids.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { fetchJsonWithRetry, fetchTextWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const ASSET_HOST = 'cs-assets.b-ite.com';
const API_URL = 'https://jobs.b-ite.com/api/v1/postings/search';
const DEF_PATH_RE = /^\/([\w.-]+)\/jobs-api\/([\w-]+?)(?:\.min)?\.js$/;
const CUSTOMER_RE = /^[\w.-]{1,80}$/;
const LISTING_RE = /^[\w-]{1,80}$/;
const KEY_RE = /\bkey\s*:\s*["']([A-Za-z0-9]{16,})["']/;
const PAGE_SIZE = 100;
const INTER_PAGE_DELAY_MS = 250;

/**
 * Resolve { customer, listing } from the `bite:` block, else from a listing
 * definition URL in `api` / `careers_url`.
 * @param {any} entry
 * @returns {{ customer: string, listing: string } | null}
 */
function resolveListing(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const cfg = entry.bite;
  if (entry.provider === 'bite' && cfg && typeof cfg === 'object'
    && typeof cfg.customer === 'string' && typeof cfg.listing === 'string'
    && CUSTOMER_RE.test(cfg.customer) && LISTING_RE.test(cfg.listing)) {
    return { customer: cfg.customer, listing: cfg.listing };
  }
  for (const raw of [entry.api, entry.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed;
    try {
      parsed = new URL(raw.trim());
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    if (parsed.hostname.replace(/\.$/, '').toLowerCase() !== ASSET_HOST) continue;
    const m = parsed.pathname.match(DEF_PATH_RE);
    if (m && CUSTOMER_RE.test(m[1]) && LISTING_RE.test(m[2])) return { customer: m[1], listing: m[2] };
  }
  return null;
}

/** @param {unknown} value */
function toEpochMs(value) {
  if (!value || typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** @param {unknown} v */
const str = (v) => (typeof v === 'string' ? v.trim() : '');

/**
 * Read the public key out of a listing definition script. Exported for tests.
 * @param {string} js
 * @returns {string | null}
 */
export function extractBiteKey(js) {
  return typeof js === 'string' ? (js.match(KEY_RE)?.[1] ?? null) : null;
}

/**
 * Parse one search answer. `rawCount` is the row count the source returned.
 * Exported for unit tests.
 * @param {any} json
 * @param {{ customer: string, listing: string }} board
 * @param {string} company
 * @returns {{ jobs: any[], rawCount: number }}
 */
export function parseBitePage(json, board, company) {
  const rows = json && Array.isArray(json.jobPostings) ? json.jobPostings : null;
  if (!rows) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`bite: unexpected response for ${company} — expected jobPostings[], got: [${got}]`);
  }
  const jobs = [];
  for (const p of rows) {
    if (!p || typeof p !== 'object') continue;
    const title = str(p.title);
    const id = coerceId(p.id);
    let url = '';
    try {
      const u = new URL(str(p.url));
      if (u.protocol === 'https:' && !u.username && !u.password) url = u.href;
    } catch { /* fall back to the platform's own posting page */ }
    if (!url && id) {
      const seg = safeEncodeURIComponent(id);
      if (seg) url = `https://jobs.b-ite.com/jobposting/${seg}`;
    }
    if (!title || !url) continue;
    const a = p.address && typeof p.address === 'object' ? p.address : {};
    const place = [str(a.city) || str(p.jobSite), str(a.country).toUpperCase()].filter(Boolean).join(', ');
    const postedAt = toEpochMs(p.startsOn) ?? toEpochMs(p.activatedOn) ?? toEpochMs(p.createdOn);
    const type = Array.isArray(p.employmentType) ? p.employmentType.join(' ') : p.employmentType;
    jobs.push({
      title,
      url,
      company,
      location: place,
      ...(place ? { locations: [place] } : {}),
      ...(postedAt !== undefined ? { postedAt } : {}),
      ...(str(p.locale) ? { language: str(p.locale) } : {}),
      ...employmentTypeField(type),
      ...(id && id === String(p.id)
        ? { listingIdentity: { ats_provider: 'bite', board_slug: `${board.customer}:${board.listing}`, posting_id: id } }
        : {}),
    });
  }
  return { jobs, rawCount: rows.length };
}

/** @type {Provider} */
export default {
  id: 'bite',

  detect(entry) {
    const board = resolveListing(entry);
    return board ? { url: `https://${ASSET_HOST}/${board.customer}/jobs-api/${board.listing}.min.js` } : null;
  },

  async fetch(entry, ctx) {
    const board = resolveListing(entry);
    if (!board) throw new Error(`bite: cannot derive a <customer>/<listing> for ${entry?.name}`);
    const ctxMax = Number(ctx?.maxPages);
    const probing = Number.isInteger(ctxMax) && ctxMax > 0;

    // One-shot bootstrap (not a results page): the listing definition's public key.
    const def = await fetchTextWithRetry(
      ctx,
      `https://${ASSET_HOST}/${encodeURIComponent(board.customer)}/jobs-api/${encodeURIComponent(board.listing)}.min.js`,
      { redirect: 'error', headers: { accept: '*/*' } },
    );
    const key = extractBiteKey(def);
    if (!key) throw new Error(`bite: no API key in the listing definition of ${board.customer}:${board.listing}`);

    /** @param {number} page */
    const fetchPage = async (page) => {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const offset = page * PAGE_SIZE;
      const json = await fetchJsonWithRetry(ctx, API_URL, {
        method: 'POST',
        redirect: 'error',
        // The API answers 406 unless the charset is spelled exactly like this.
        headers: { 'content-type': 'application/json;charset=utf-8', accept: 'application/json' },
        body: JSON.stringify({ key, filter: {}, limit: PAGE_SIZE, offset }),
      });
      // Only a failed request is a partial read; a wrong envelope fails the scan
      // loud on any page, as before.
      let parsed;
      try {
        parsed = parseBitePage(json, board, entry.name);
      } catch (err) {
        throw Object.assign(/** @type {Error} */ (err), { fatal: true });
      }
      const { jobs: rows, rawCount } = parsed;
      // Progress ids cover every row the source returned, kept or not.
      const ids = json.jobPostings.map((/** @type {any} */ p, /** @type {number} */ i) => coerceId(p?.id) || `row:${offset + i}`);
      const total = Number.isFinite(json?.page?.total) ? json.page.total : null;
      return { items: rows, ids, next: rawCount < PAGE_SIZE ? null : page + 1, total };
    };

    const walk = await paginate(ctx, entry, { start: 0, fetchPage, idOf: (job) => job.url, onError: probing ? 'throw' : 'partial' });
    if (/** @type {any} */ (walk.error)?.fatal) throw walk.error;
    if (walk.error) console.warn(`bite: ${entry.name} stopped at page ${walk.pages + 1}: ${/** @type {any} */ (walk.error)?.message}`);
    return reportWalks(walk.items, 'bite', entry?.name, [walk.truncated]);
  },
};
