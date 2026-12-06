// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Feishu Jobs (飞书招聘, internal codename "ATSX"/"atsx-throne") careers
// provider — hits the public `/api/v1/search/job/posts` JSON endpoint that
// every tenant's own careers-site frontend calls. No login, no CSRF token,
// no signature. Verified 2026-08 by capturing live tenant sites:
//   POST /api/v1/search/job/posts
//   { "limit": N, "offset": N, "keyword": "AI" }
//
// Two tenants confirmed live: ByteDance's own site (jobs.bytedance.com) and
// a third-party tenant on the platform's shared domain (MiniMax, at
// vrfi1sk8a0.jobs.feishu.cn) — same API shape, same response schema. Any
// other company running its careers site on Feishu Jobs should work with
// the same provider; only the `careers_url` host changes per portals.yml entry.
//
// Quirks (both verified live):
//   - ByteDance's own domain (jobs.bytedance.com) runs a lightweight
//     UA-sniffing WAF rule: a macOS Chrome UA string passes (200), a Windows
//     Chrome UA on the *same* endpoint gets rejected (405) — no cookie, no
//     token involved, purely UA-string pattern matching. The third-party
//     tenant subdomain (*.jobs.feishu.cn) has no such rule. This provider
//     always sends a macOS Chrome UA + a same-origin Referer to satisfy the
//     strictest case; it is a no-op on tenants without the rule.
//   - The list payload already carries full `description` + `requirement`
//     text — no per-job detail request needed (same idiom as
//     alibaba/tencent/meituan).
//   - Detail routes differ by host class: ByteDance uses
//     `/experienced/position/{id}/detail`, while shared Feishu tenants use
//     `/index/position/{id}/detail`. Both routes cold-load the selected job and
//     expose its application control; the SPA root's `?position_id=` query does
//     not reliably select the posting.
//
// portals.yml entry example:
//   - name: 字节跳动
//     careers_url: https://jobs.bytedance.com
//     keywords: ["AI", "大模型", "Agent"]
//     max_pages: 200               # optional safety bound; pageSize 100
//
//   - name: MiniMax
//     careers_url: https://vrfi1sk8a0.jobs.feishu.cn
//     keywords: ["AI", "大模型"]
//     max_pages: 5

import { MACOS_BROWSER_LIKE_USER_AGENT, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { markKeywordScope, markTruncated } from '../lib/board-truncation.mjs';

const PAGE_SIZE = 100;
const DEFAULT_KEYWORDS = [''];  // empty keyword = the whole board, no topical bias
const DEFAULT_MAX_PAGES = 200;
// Every request after the first pays it — across pages and keyword switches
// (same idiom as avature/workday/alibaba).
const INTER_PAGE_DELAY_MS = 300;
// Pages fetched in parallel after the first one. Checked live 2026-10: 8
// concurrent requests on jobs.bytedance.com and three rounds of 4 on the
// vrfi1sk8a0.jobs.feishu.cn tenant all returned code 0.
const PAGE_CONCURRENCY = 4;
// Sent unconditionally: a no-op on tenants without ByteDance's own domain's
// UA-sniffing rule, required on jobs.bytedance.com itself (see header).
// NOT the shared Windows BROWSER_LIKE_USER_AGENT from _http.mjs — that one is a
// Windows Chrome UA, and jobs.bytedance.com's rule rejects it (405, verified
// live) while accepting the shared macOS variant. The distinction is
// load-bearing, not cosmetic.

/**
 * Keep host validation shared by detect() and fetch(): an explicit provider
 * selection bypasses detect(), so fetch() must enforce the same SSRF boundary.
 * @param {unknown} value
 * @returns {string|null}
 */
function resolveFeishuOrigin(value) {
  if (typeof value !== 'string') return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (url.port && url.port !== '443') return null;
  const hostname = url.hostname.replace(/\.$/, '').toLowerCase();
  const isByteDanceOwn = hostname === 'jobs.bytedance.com';
  const isSharedTenant = hostname.endsWith('.jobs.feishu.cn') && hostname.length > '.jobs.feishu.cn'.length && !hostname.startsWith('.');
  return isByteDanceOwn || isSharedTenant ? `https://${hostname}` : null;
}

/**
 * @param {any} json
 * @param {string} companyName
 * @param {string} origin
 * @returns {{ jobs: import('./_types.js').Job[], total: number }}
 */
export function parseFeishuJobsResponse(json, companyName, origin) {
  const list = json?.data?.job_post_list;
  const total = Number(json?.data?.count) || 0;
  if (!Array.isArray(list)) return { jobs: [], total };

  const jobs = [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const title = typeof p.title === 'string' ? p.title.trim() : '';
    const id = p.id;
    if (!title || id == null) continue;
    // A lone surrogate in id throws URIError out of encodeURIComponent and
    // aborts this loop, losing every job on the page. Drop just this one.
    const encodedId = safeEncodeURIComponent(id);
    if (encodedId === null) continue;
    const cities = Array.isArray(p.city_list)
      ? p.city_list.map((c) => c?.name).filter(Boolean).join('/')
      : '';
    const category = p?.job_category?.name || '';
    const recruitType = p?.recruit_type?.name || '';
    jobs.push({
      title,
      url: origin === 'https://jobs.bytedance.com'
        ? `${origin}/experienced/position/${encodedId}/detail`
        : `${origin}/index/position/${encodedId}/detail`,
      company: companyName,
      location: cities,
      description: [
        category && `类别: ${category}`,
        recruitType && `类型: ${recruitType}`,
        p.description,
        p.requirement,
      ].filter(Boolean).join('\n').slice(0, 4000),
      postedAt: Number.isFinite(p.publish_time) ? p.publish_time : undefined,
    });
  }
  return { jobs, total };
}

/** @type {Provider} */
export default {
  id: 'feishu-jobs',

  detect(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const origin = resolveFeishuOrigin(entry.careers_url);
    return origin ? { url: origin } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveFeishuOrigin(entry.careers_url);
    if (!origin) {
      throw new Error('feishu-jobs: careers_url must use HTTPS on jobs.bytedance.com or a *.jobs.feishu.cn tenant');
    }
    const api = `${origin}/api/v1/search/job/posts`;

    const keywords = Array.isArray(entry.keywords) && entry.keywords.length
      ? entry.keywords
      : DEFAULT_KEYWORDS;
    const entryLimit = Number(entry.max_pages);
    const probeLimit = Number(ctx?.maxPages);
    const entryMaxPages = Number.isSafeInteger(entryLimit) && entryLimit > 0
      ? entryLimit
      : DEFAULT_MAX_PAGES;
    const probeMaxPages = Number.isSafeInteger(probeLimit) && probeLimit > 0
      ? probeLimit
      : Infinity;
    const maxPages = Math.min(entryMaxPages, probeMaxPages);

    /** @type {Map<string, import('./_types.js').Job>} */
    const seen = new Map();
    const companyName = entry.name || origin;
    const fetchPage = async (keyword, page) => {
      const offset = (page - 1) * PAGE_SIZE;
      const json = /** @type {any} */ (await ctx.fetchJson(api, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'accept': 'application/json',
          'user-agent': MACOS_BROWSER_LIKE_USER_AGENT,
          'referer': `${origin}/`,
        },
        body: JSON.stringify(keyword ? { limit: PAGE_SIZE, offset, keyword } : { limit: PAGE_SIZE, offset }),
        redirect: 'error',
      }));
      if (json?.code !== 0) {
        throw new Error(`API error: code=${json?.code}`);
      }
      return json;
    };
    let firstRequest = true;
    // Why part of the board went unread, first cause first; null while it is whole.
    /** @type {'page-cap' | null} */
    let partialReason = null;

    for (const [keywordIndex, keyword] of keywords.entries()) {
      // Page 1 tells us the inventory size; the rest of the keyword's pages are
      // then fetched PAGE_CONCURRENCY at a time. Each request takes ~3s server
      // side, so a 5000-post board was ~150s sequential.
      let page = 1;
      let lastPage = 1;
      let total = 0;
      // Raw rows of the last page read: an empty or short page is the end of
      // the board, not a cap stop.
      let lastRawRows = 0;
      while (page <= lastPage) {
        const batch = page === 1
          ? [1]
          : Array.from({ length: Math.min(PAGE_CONCURRENCY, lastPage - page + 1) }, (_, i) => page + i);
        if (firstRequest) firstRequest = false;
        else await sleep(INTER_PAGE_DELAY_MS, ctx);
        const results = await Promise.allSettled(batch.map((p) => fetchPage(keyword, p)));
        let exhausted = false;
        for (let i = 0; i < batch.length; i++) {
          const result = results[i];
          if (result.status === 'rejected') {
            const err = result.reason;
            if (seen.size === 0) throw err;
            console.error(`  ⚠ feishu-jobs: keyword "${keyword}" page ${batch[i]} failed (${err.message}) — keeping the ${seen.size} jobs collected so far`);
            // The rest of the board was never read: the result says so, so scan.mjs
            // logs it partial instead of reachable (ADDING_A_PROVIDER.md).
            return markKeywordScope(markTruncated([...seen.values()], partialReason ?? 'fetch-error', { fetched: seen.size }), 'keywords', keywords.slice(0, keywordIndex + 1));
          }
          const json = result.value;
          const sourcePage = Array.isArray(json?.data?.job_post_list) ? json.data.job_post_list : [];
          const parsed = parseFeishuJobsResponse(json, companyName, origin);
          lastRawRows = sourcePage.length;
          if (sourcePage.length === 0) { exhausted = true; break; }
          for (const job of parsed.jobs) {
            if (!seen.has(job.url)) seen.set(job.url, job);
          }
          if (batch[i] === 1) {
            total = parsed.total;
            // With no count the page budget stands; a short page then ends the
            // keyword below. A missing count used to leave a budget of zero pages.
            lastPage = total > 0 ? Math.min(maxPages, Math.ceil(total / PAGE_SIZE)) : maxPages;
          }
          if (total <= 0 && sourcePage.length < PAGE_SIZE) { exhausted = true; break; }
        }
        if (exhausted) break;
        page = batch[batch.length - 1] + 1;
      }
      // Postings left: the reported count says so, or, with no count, the page
      // budget ran out on a full page.
      const covered = Math.min(lastPage * PAGE_SIZE, total);
      const moreLeft = total > 0 ? covered < total : true;
      if (moreLeft && lastPage === maxPages && lastRawRows >= PAGE_SIZE && probeMaxPages > entryMaxPages) {
        console.error(`  ⚠ feishu-jobs: keyword "${keyword}" truncated at ${total > 0 ? `${covered} of ${total}` : lastPage * PAGE_SIZE} postings — raise max_pages for complete coverage`);
        partialReason ??= 'page-cap';
      }
    }

    const result = [...seen.values()];
    // A keyword max_pages cut is a page-cap stop: the warning above says so, and
    // the result does too, so scan.mjs logs the board partial (lib/board-truncation.mjs).
    if (partialReason) markTruncated(result, partialReason, { fetched: result.length });
    return markKeywordScope(result, 'keywords', keywords);
  },
};
