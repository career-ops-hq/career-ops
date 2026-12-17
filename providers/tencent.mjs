// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { markKeywordScope } from '../lib/board-truncation.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

// Tencent careers provider — hits the public careers.tencent.com JSON API.
// Zero-token, no browser needed. Verified 2026-07: GET returns structured
// JSON with title, location, BG, category, JD text and last-update time.
//
// portals.yml entry example:
//   - name: 腾讯
//     careers_url: https://careers.tencent.com/search.html   # auto-detected
//     keywords: ["AI", "大模型"]   # each keyword is queried server-side separately, results deduped;
//                                  # omit to pull the whole board (empty-keyword query)
//
// Each keyword is one walk that ends only on proof the board is done
// (providers/_paginate.mjs): a short or empty page, or a page of ids already
// seen. `Data.Count` is not an end rule (a reported total can understate the
// board). No page cap: an entry `max_pages` is an explicit sample per keyword,
// reported as a partial read.

const API_HOST = 'careers.tencent.com';
const API_PATH = '/tencentcareer/api/post/Query';
const PAGE_SIZE = 100;
const DEFAULT_KEYWORDS = [''];  // empty keyword = the whole board, no topical bias
// Every request after the first pays it — across pages and keyword switches
// (same idiom as avature/workday).
const INTER_PAGE_DELAY_MS = 250;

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
  if (!Array.isArray(posts)) return { jobs: [], total };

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
    /** @type {Map<string, import('./_types.js').Job>} */
    const seen = new Map();
    let succeededOnce = false;
    /** @type {Array<import('./_paginate.mjs').WalkTruncation | null>} */
    const walks = [];

    for (const [keywordIndex, keyword] of keywords.entries()) {
      // paginate() paces pages within a keyword; this paces the step between keywords.
      if (keywordIndex > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      /** @param {number} page */
      const fetchPage = async (page) => {
        const json = /** @type {any} */ (await ctx.fetchJson(buildUrl(keyword, page), { redirect: 'error' }));
        succeededOnce = true;
        const { jobs, total, rawCount = 0 } = parseTencentResponse(json, entry.name || '腾讯');
        // The raw posts the API returned, kept or not: progress and the end are
        // judged on these, so a page of unusable posts is not read as the end.
        // No Posts array is a page that could not be read, not an empty one.
        const rows = Array.isArray(json?.Data?.Posts) ? json.Data.Posts : null;
        // A short page is the last page (with or without a reported Count).
        return { rows, items: jobs, next: rawCount < PAGE_SIZE ? null : page + 1, ...(total > 0 ? { total } : {}) };
      };
      let walk;
      try {
        walk = await paginate(ctx, entry, {
          start: 1, fetchPage, idOf: (job) => job.url, rowId: (p) => p?.PostId ?? p?.PostURL, delayMs: INTER_PAGE_DELAY_MS,
        });
      } catch (err) {
        // The first page of a keyword failed. A dead board (no request has
        // ever answered) still reads as a failure; a mid-run blip must not
        // discard what's already collected. A keyword can legitimately match 0
        // jobs, so seen.size is not the signal.
        if (!succeededOnce) throw err;
        walk = { items: [], error: err, truncated: { reason: 'fetch-error', fetched: 0 } };
      }
      for (const job of walk.items) {
        if (!seen.has(job.url)) seen.set(job.url, job);
      }
      walks.push(walk.truncated);
      if (walk.error) {
        console.error(`  ⚠ tencent: keyword "${keyword}" failed (${/** @type {any} */ (walk.error)?.message}) — keeping the ${seen.size} jobs collected so far`);
        // The rest of the board was never read: the result says so, so scan.mjs
        // logs it partial instead of reachable, scoped to the keywords reached.
        return markKeywordScope(reportWalks([...seen.values()], 'tencent', entry.name, walks), 'keywords', keywords.slice(0, keywordIndex + 1));
      }
    }

    return markKeywordScope(reportWalks([...seen.values()], 'tencent', entry.name, walks), 'keywords', keywords);
  },
};
