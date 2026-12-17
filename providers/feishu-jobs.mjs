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
//     # each keyword is read to its end (providers/_paginate.mjs): a short or
//     # empty page, or a page of already-seen ids; an optional `max_pages` /
//     # `max_jobs` is an explicit per-keyword sample, reported as a partial read
//
//   - name: MiniMax
//     careers_url: https://vrfi1sk8a0.jobs.feishu.cn
//     keywords: ["AI", "大模型"]

import { MACOS_BROWSER_LIKE_USER_AGENT, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { markKeywordScope } from '../lib/board-truncation.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const PAGE_SIZE = 100;
const DEFAULT_KEYWORDS = [''];  // empty keyword = the whole board, no topical bias
// Every request after the first pays it — across pages and keyword switches
// (same idiom as avature/workday/alibaba).
const INTER_PAGE_DELAY_MS = 300;
// Pages fetched in parallel once page 1 has reported the keyword's count. Checked live 2026-10: 8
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
      ].filter(Boolean).join('\n'),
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
    /** @type {Map<string, import('./_types.js').Job>} */
    const seen = new Map();
    const companyName = entry.name || origin;
    /** @param {string} keyword @param {number} offset @param {boolean} firstOfLaterKeyword */
    const fetchPage = async (keyword, offset, firstOfLaterKeyword) => {
      // The walker paces the pages of one keyword (delayMs below; a parallel
      // batch waits it out together). The first page of a later keyword pays
      // the same delay here, so every request after the first is paced.
      if (firstOfLaterKeyword) await sleep(INTER_PAGE_DELAY_MS, ctx);
      // The page number rides on a failure, so a mid-batch error names the page
      // that failed rather than the count of pages read before it.
      const tag = (/** @type {any} */ err) => (err && typeof err === 'object' ? Object.assign(err, { feishuPage: offset / PAGE_SIZE + 1 }) : err);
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
      }).catch((err) => { throw tag(err); }));
      if (json?.code !== 0) {
        throw tag(new Error(`API error: code=${json?.code}`));
      }
      // A response with no job_post_list is a failed page, never the end of the keyword.
      const sourcePage = Array.isArray(json?.data?.job_post_list) ? json.data.job_post_list : null;
      if (!sourcePage) return { rows: null, items: [], next: null };
      const parsed = parseFeishuJobsResponse(json, companyName, origin);
      return {
        // Progress counts every row the API returned, kept or not; a row with no
        // id is keyed by the walker's stable fingerprint, so a full page of
        // id-less rows is neither an empty page nor new on every offset.
        rows: sourcePage,
        items: parsed.jobs,
        total: parsed.total > 0 ? parsed.total : null,
        // A short page is the end of the keyword.
        next: sourcePage.length < PAGE_SIZE ? null : offset + PAGE_SIZE,
      };
    };

    /** @type {Array<import('./_paginate.mjs').WalkTruncation | null>} */
    const walks = [];
    for (const [keywordIndex, keyword] of keywords.entries()) {
      // Page 1 tells us the inventory size; the rest of the keyword's pages are
      // then fetched PAGE_CONCURRENCY at a time. Each request takes ~3s server
      // side, so a 5000-post board was ~150s sequential.
      let walk;
      try {
        walk = await paginate(ctx, entry, {
          start: 0,
          fetchPage: (offset, index) => fetchPage(keyword, offset, index === 0 && keywordIndex > 0),
          idOf: (job) => job.url,
          rowId: (/** @type {any} */ p) => (p && typeof p === 'object' ? p.id : null),
          delayMs: INTER_PAGE_DELAY_MS,
          parallel: { width: PAGE_CONCURRENCY, step: (offset) => offset + PAGE_SIZE },
        });
      } catch (err) {
        // A probe's rejection (verify-portals' page-budget stop included) goes
        // back as it is, never turned into a fetch-error. A keyword with
        // nothing to keep failing: with nothing read yet the board is broken;
        // otherwise keep what earlier keywords collected.
        if (Number(ctx?.maxPages) > 0 || seen.size === 0) throw err;
        walk = { items: [], error: err, truncated: { reason: 'fetch-error', fetched: 0 } };
      }
      for (const job of walk.items) if (!seen.has(job.url)) seen.set(job.url, job);
      walks.push(walk.truncated);
      if (walk.error) {
        const err = /** @type {Error} */ (walk.error);
        console.error(`  ⚠ feishu-jobs: keyword "${keyword}" page ${/** @type {any} */ (err).feishuPage ?? '?'} failed (${err.message}) — keeping the ${seen.size} jobs collected so far`);
        // The rest of the board was never read: the result says so, so scan.mjs
        // logs it partial instead of reachable (ADDING_A_PROVIDER.md), and the
        // keywords after this one are not requested.
        const partial = reportWalks([...seen.values()], 'feishu-jobs', entry.name || origin, walks);
        return markKeywordScope(partial, 'keywords', keywords.slice(0, keywordIndex + 1));
      }
    }

    const result = reportWalks([...seen.values()], 'feishu-jobs', entry.name || origin, walks);
    return markKeywordScope(result, 'keywords', keywords);
  },
};
