// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { markKeywordScope, markTruncated } from '../lib/board-truncation.mjs';

// Tencent careers provider — hits the public careers.tencent.com JSON API.
// Zero-token, no browser needed. Verified 2026-07: GET returns structured
// JSON with title, location, BG, category, JD text and last-update time.
//
// portals.yml entry example:
//   - name: 腾讯
//     careers_url: https://careers.tencent.com/search.html   # auto-detected
//     keywords: ["AI", "大模型"]   # each keyword is queried server-side separately, results deduped;
//                                  # omit to pull the whole board (empty-keyword query)
//     max_pages: 100               # per keyword, pageSize 100 → up to 10000 posts/keyword

const API_HOST = 'careers.tencent.com';
const API_PATH = '/tencentcareer/api/post/Query';
const PAGE_SIZE = 100;
const DEFAULT_KEYWORDS = [''];  // empty keyword = the whole board, no topical bias
const DEFAULT_MAX_PAGES = 100;  // whole board is ~2260 postings ≈ 23 pages (2026-10)
// Every request after the first pays it — across pages and keyword switches
// (same idiom as avature/workday).
const INTER_PAGE_DELAY_MS = 250;
// A 200 that is not a board may be the rate limit answering, so it is asked
// again before it counts (same rule as meituan).
const SHAPE_RETRIES = 2;
const RETRY_BACKOFF_MS = 1500;

/** Parse "2026年06月23日" → epoch ms. NaN-safe. */
function parseCnDate(value) {
  if (!value) return undefined;
  const m = String(value).match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
  if (!m) return undefined;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(ts) ? undefined : ts;
}

function buildUrl(keyword, pageIndex) {
  const params = new URLSearchParams({
    timestamp: String(Date.now()),
    keyword,
    pageIndex: String(pageIndex),
    pageSize: String(PAGE_SIZE),
    language: 'zh-cn',
  });
  return `https://${API_HOST}${API_PATH}?${params}`;
}

/**
 * Parse one page of the careers.tencent.com Query API payload.
 * Exported for tests.
 * @param {any} json
 * @param {string} companyName
 * @returns {{ jobs: import('./_types.js').Job[], total: number }}
 */
export function parseTencentResponse(json, companyName) {
  const posts = json?.Data?.Posts;
  const total = Number(json?.Data?.Count) || 0;
  // No matches is `Posts: []`, or `Posts: null` beside a zero `Count` (number
  // or text). Any other shape is a changed or broken API, which must not read
  // as an empty board.
  if (!Array.isArray(posts)) {
    const count = json?.Data?.Count;
    if (posts === null && (count === 0 || count === '0')) return { jobs: [], total };
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
    throw new Error(`tencent: unexpected response — expected Data.Posts[], got: [${got}]`);
  }

  const jobs = [];
  for (const p of posts) {
    if (!p || typeof p !== 'object') continue;
    const title = typeof p.RecruitPostName === 'string' ? p.RecruitPostName.trim() : '';
    let url = '';
    if (typeof p.PostURL === 'string' && p.PostURL.trim()) {
      try {
        const parsed = new URL(p.PostURL.trim());
        if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) {
          url = parsed.href;
        }
      } catch {
        /* invalid PostURL → try PostId fallback below */
      }
    }
    if (!url) {
      const rawId = typeof p.PostId === 'string'
        ? p.PostId.trim()
        : (typeof p.PostId === 'number' && Number.isSafeInteger(p.PostId) ? String(p.PostId) : '');
      if (rawId) {
        const encodedId = safeEncodeURIComponent(rawId);
        if (encodedId !== null) url = `https://careers.tencent.com/jobdesc.html?postId=${encodedId}`;
      }
    }
    if (!title || !url) continue;
    jobs.push({
      title,
      url,
      company: companyName,
      location: [p.CountryName, p.LocationName].filter(Boolean).join('-'),
      description: [
        p.BGName && `BG: ${p.BGName}`,
        p.CategoryName && `类别: ${p.CategoryName}`,
        p.RequireWorkYearsName && `经验: ${p.RequireWorkYearsName}`,
        p.Responsibility,
      ].filter(Boolean).join('\n'),
      postedAt: parseCnDate(p.LastUpdateTime),
    });
  }
  return { jobs, total, rawCount: posts.length };
}

/** @type {Provider} */
export default {
  id: 'tencent',

  detect(entry) {
    // Match the host, not a path segment, to avoid spoofed URLs.
    if (!entry || typeof entry !== 'object') return null;
    const url = entry.careers_url;
    if (typeof url !== 'string') return null;
    let u;
    try { u = new URL(url); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    if (u.port && u.port !== '443') return null;
    const hostname = u.hostname.replace(/\.$/, '').toLowerCase();
    if (hostname !== API_HOST) return null;
    return { url };
  },

  async fetch(entry, ctx) {
    const keywords = Array.isArray(entry.keywords) && entry.keywords.length
      ? entry.keywords
      : DEFAULT_KEYWORDS;
    const entryLimit = Number(entry.max_pages);
    const probeLimit = Number(ctx?.maxPages);
    const entryMaxPages = Number.isSafeInteger(entryLimit) && entryLimit > 0 ? entryLimit : DEFAULT_MAX_PAGES;
    // Honor the ctx.maxPages pagination hint (verify-portals' health probe passes 1).
    const probeMaxPages = Number.isFinite(probeLimit) && probeLimit > 0 ? Math.max(1, Math.floor(probeLimit)) : Infinity;
    const maxPages = Math.min(entryMaxPages, probeMaxPages);

    /** @type {Map<string, import('./_types.js').Job>} */
    const seen = new Map();
    let firstRequest = true;
    // Why part of the board went unread, first cause first; null while it is whole.
    /** @type {'page-cap' | null} */
    let partialReason = null;
    let succeededOnce = false;

    for (const [keywordIndex, keyword] of keywords.entries()) {
      for (let page = 1; page <= maxPages; page++) {
        if (firstRequest) firstRequest = false;
        else await sleep(INTER_PAGE_DELAY_MS, ctx);
        let parsed;
        let badShape = false;
        try {
          for (let attempt = 0; !parsed; attempt++) {
            if (attempt > 0) await sleep(RETRY_BACKOFF_MS * attempt, ctx);
            const json = /** @type {any} */ (
              await ctx.fetchJson(buildUrl(keyword, page), { redirect: 'error' })
            );
            try {
              parsed = parseTencentResponse(json, entry.name || '腾讯');
            } catch (err) {
              if (attempt < SHAPE_RETRIES) continue;
              badShape = true;
              throw err;
            }
          }
        } catch (err) {
          // A dead board should still read as a failure, but a mid-run blip
          // must not discard what's already collected (same idiom as
          // workday/jobstreet/glints). Track successes directly — a keyword
          // can legitimately match 0 jobs, so seen.size is not the signal.
          if (!succeededOnce) throw err;
          console.error(`  ⚠ tencent: keyword "${keyword}" page ${page} ${badShape ? 'was not a board' : 'failed'} (${err.message}) — keeping the ${seen.size} jobs collected so far`);
          // The rest of the board was never read: the result says so, so scan.mjs
          // logs it partial instead of reachable (ADDING_A_PROVIDER.md).
          return markKeywordScope(markTruncated([...seen.values()], partialReason ?? (badShape ? 'unrecognised-page' : 'fetch-error'), { fetched: seen.size }), 'keywords', keywords.slice(0, keywordIndex + 1));
        }
        succeededOnce = true;
        const { jobs, total, rawCount } = parsed;
        if (!rawCount) break;

        for (const job of jobs) {
          if (!seen.has(job.url)) seen.set(job.url, job);
        }

        // Past the end: the reported total says so, or, when the source sent
        // no total, a short page (meituan reads a missing total the same way).
        // A missing total used to end the walk after page 1, unmarked.
        if (total > 0 ? page * PAGE_SIZE >= total : rawCount < PAGE_SIZE) break;
        // The page cap, not the board, ended this keyword. Stay quiet when the
        // cap is the health probe's, not max_pages.
        // A short page is the board's natural end, even at the cap: the cut needs
        // a full page by the source's own row count, not the filtered jobs.
        if (page === maxPages && rawCount >= PAGE_SIZE && probeMaxPages > entryMaxPages) {
          console.error(`  ⚠ tencent: keyword "${keyword}" truncated at ${page * PAGE_SIZE}${total > 0 ? ` of ${total}` : ''} postings — raise max_pages on this entry for complete coverage`);
          partialReason ??= 'page-cap';
        }
      }
    }

    const result = [...seen.values()];
    // A keyword max_pages cut is a page-cap stop: the warning above says so, and
    // the result does too, so scan.mjs logs the board partial (lib/board-truncation.mjs).
    if (partialReason) markTruncated(result, partialReason, { fetched: result.length });
    return markKeywordScope(result, 'keywords', keywords);
  },
};
