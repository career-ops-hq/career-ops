// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

// TikTok careers provider. A single-company `tracked_companies:` adapter, like
// goldman.mjs and epam.mjs. TikTok's careers site (lifeattiktok.com; the old
// careers.tiktok.com host 302s there) is a client-side app whose job search
// calls a public, logged-out JSON endpoint on its own API host:
//
//   POST https://api.lifeattiktok.com/api/v1/public/supplier/search/job/posts
//   header  website-path: tiktok          (required: without it the API answers 400)
//   body    { "keyword": "", "limit": 100, "offset": N }
//
//   { code: 0, message: "ok", data: { count, job_post_list: [{ id, code, title,
//     description, requirement, recruit_type: { en_name }, job_category,
//     city_info: { en_name, parent: { en_name, parent: … } }, job_subject,
//     job_post_info: { min_salary, max_salary, currency, … } }] } }
//
// No key, cookie or session. Measured 2026-12-05: count 3,444, and a walk of
// 35 pages of 100 returned 3,444 distinct ids. `description` and
// `requirement` (the qualifications) are plain text and come with the list,
// so `description` costs no extra request. The payload carries no posting
// date, so rows have no postedAt (an absent date reads as unknown, never
// stale). `job_post_info` has salary fields, but they were null on every
// posting in that walk, so this provider does not read them. Each posting's
// page is https://lifeattiktok.com/search/{id}.
//
// portals.yml entry (tracked_companies:):
//   - name: TikTok
//     careers_url: https://lifeattiktok.com/   # auto-detected (lifeattiktok.com, careers.tiktok.com)
//     max_pages: 60          # optional page cap (100 postings/page, default 60, max 200)
//     enabled: true

const ENDPOINT = 'https://api.lifeattiktok.com/api/v1/public/supplier/search/job/posts';
const ENDPOINT_HOST = 'api.lifeattiktok.com';
const SITE_HOSTS = new Set(['lifeattiktok.com', 'careers.tiktok.com']);
const POSTING_BASE = 'https://lifeattiktok.com/search/';
// The `website-path` the API keys the board on; also the listingIdentity board.
const WEBSITE_PATH = 'tiktok';
const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 60; // 6,000 postings: well above the whole board (3,444 on 2026-12-05)
const MAX_PAGES_CAP = 200; // hard ceiling even for a max_pages override
const INTER_PAGE_DELAY_MS = 250;

/** @param {any} entry */
export function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  return Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
}

/** @param {number} offset */
export function buildBody(offset) {
  return JSON.stringify({ keyword: '', limit: PAGE_SIZE, offset });
}

/** @param {unknown} value @returns {string} */
function str(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The city chain (city, state, country) as one place line, each name once:
 * "Seattle, Washington, United States of America", "Singapore".
 * @param {any} city
 * @returns {string}
 */
export function formatPlace(city) {
  /** @type {string[]} */
  const names = [];
  let node = city;
  for (let depth = 0; node && typeof node === 'object' && depth < 4; depth++) {
    const name = str(node.en_name);
    if (name && !names.includes(name)) names.push(name);
    node = node.parent;
  }
  return names.join(', ');
}

/**
 * The posting id as a listingIdentity part, or null when it is unusable there:
 * missing, empty, padded or carrying a control character. Never trimmed, so a
 * padded id falls back to URL dedup instead of becoming a different key.
 * @param {unknown} raw
 * @returns {string|null}
 */
function identityId(raw) {
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw >= 0 ? String(raw) : null;
  if (typeof raw !== 'string' || raw === '' || raw !== raw.trim()) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(raw)) return null;
  return raw;
}

/**
 * Normalize one search page. Throws when the envelope is not the documented
 * shape (an API change, or `code` other than 0); an empty `job_post_list` is
 * an empty board. A row with no title or no usable id is skipped.
 * Exported for tests.
 * @param {any} json
 * @param {string} [entryName]
 * @returns {{ jobs: Job[], rawCount: number, total: number | undefined }}
 */
export function parseTikTokResponse(json, entryName) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error(`tiktok: unexpected response: expected an object, got: ${Array.isArray(json) ? 'array' : typeof json}`);
  }
  if (json.code !== 0) {
    throw new Error(`tiktok: API answered code ${JSON.stringify(json.code)}${json.message ? ` (${String(json.message)})` : ''}`);
  }
  const rows = json.data && Array.isArray(json.data.job_post_list) ? json.data.job_post_list : null;
  if (!rows) {
    const inner = json.data && typeof json.data === 'object' ? json.data : json;
    const got = inner && typeof inner === 'object' ? Object.keys(inner).join(', ') : typeof inner;
    throw new Error(`tiktok: unexpected search response: expected data.job_post_list[], got: [${got}]`);
  }
  const count = json.data.count;
  const total = Number.isSafeInteger(count) && count >= 0 ? count : undefined;

  /** @type {Job[]} */
  const jobs = [];
  for (const row of rows) {
    const r = /** @type {any} */ (row);
    if (!r || typeof r !== 'object') continue;
    const title = str(r.title);
    const rawId = r.id;
    const id = typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId) : '';
    if (!title || !id) continue;
    const seg = safeEncodeURIComponent(id);
    // `.` and `..` survive encoding unchanged and resolve /search/.. off the posting.
    if (seg === null || seg === '.' || seg === '..') continue;

    const location = formatPlace(r.city_info);
    const description = [
      str(r.description),
      str(r.requirement) ? `Qualifications\n${str(r.requirement)}` : '',
    ].filter(Boolean).join('\n\n');
    const postingId = identityId(rawId);

    /** @type {Job} */
    const job = {
      title,
      url: `${POSTING_BASE}${seg}`,
      company: entryName || 'TikTok',
      location,
      ...(location ? { locations: [location] } : {}),
      ...(description ? { description } : {}),
      // recruit_type is Regular, Intern or Third-party Associate; only Intern maps to a type.
      ...employmentTypeField(r.recruit_type?.en_name),
      externalId: id,
      ...(postingId === null ? {} : {
        listingIdentity: { ats_provider: 'tiktok', board_slug: WEBSITE_PATH, posting_id: postingId },
      }),
    };
    jobs.push(job);
  }
  return { jobs, rawCount: rows.length, total };
}

/** @type {Provider} */
export default {
  id: 'tiktok',

  detect(entry) {
    if (entry?.provider === 'tiktok') return { url: ENDPOINT };
    const raw = entry?.careers_url;
    if (typeof raw !== 'string' || !raw) return null;
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' && SITE_HOSTS.has(u.hostname.toLowerCase())) return { url: ENDPOINT };
    } catch {
      // not a URL
    }
    return null;
  },

  async fetch(entry, ctx) {
    const maxPages = resolveMaxPages(entry);
    // verify-portals' liveness probe sets `ctx.maxPages: 1`. Kept apart from maxPages so the
    // probe's cap never reads as a truncated board.
    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const pagesToFetch = Math.min(maxPages, ctxCap);

    /** @type {Map<string, Job>} */
    const out = new Map();
    // Why the walk stopped: 'complete' (an empty or short page), 'cap' (max_pages ran out on a
    // full page) or 'fetch-error' (a later page failed after retries).
    let stopReason = 'complete';
    let page = 0;
    let lastPageFull = false;
    let rawRows = 0;
    /** @type {number | undefined} */
    let total;
    for (; page < pagesToFetch; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, ENDPOINT, {
          method: 'POST',
          redirect: 'error',
          body: buildBody(page * PAGE_SIZE),
          headers: { 'content-type': 'application/json', accept: 'application/json', 'website-path': WEBSITE_PATH },
        });
      } catch (err) {
        // A failed first page is a broken board, not an empty one, and a probe needs the
        // rejection unwrapped (ProbePageBudgetReached). Past page one in a real scan, keep what
        // was collected and say so.
        if (page === 0 || ctxCap !== Infinity) throw err;
        console.error(`⚠️  tiktok: ${entry?.name} truncated at page ${page + 1} of ${maxPages} (${out.size} jobs): ${err.message}`);
        stopReason = 'fetch-error';
        break;
      }

      const parsed = parseTikTokResponse(json, entry?.name);
      for (const job of parsed.jobs) {
        if (!out.has(job.url)) out.set(job.url, job);
      }
      // The source's own row count decides the stop; `count` never ends or extends the walk.
      rawRows += parsed.rawCount;
      lastPageFull = parsed.rawCount >= PAGE_SIZE;
      if (parsed.total !== undefined) total = parsed.total;
      if (!lastPageFull) break;
    }
    const jobs = [...out.values()];
    // Only a full page at the entry's own cap is a truncation, unless a valid `count` equal to
    // the rows read shows the board ended on that page; a probe never reports one.
    const endedAtCap = total !== undefined && rawRows === total;
    if (stopReason === 'complete' && lastPageFull && page === maxPages && ctxCap === Infinity && !endedAtCap) stopReason = 'cap';
    if (stopReason === 'cap') {
      console.error(`⚠️  tiktok: ${entry?.name} truncated at max_pages=${maxPages} (${jobs.length}${total === undefined ? '' : ` of ${total}`} jobs); raise max_pages on this entry for more (up to ${MAX_PAGES_CAP})`);
    }
    if (stopReason !== 'complete') {
      markTruncated(jobs, stopReason === 'cap' ? 'page-cap' : stopReason, {
        fetched: jobs.length,
        ...(total === undefined ? {} : { total }),
      });
    }
    return jobs;
  },
};
