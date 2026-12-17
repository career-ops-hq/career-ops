// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { markKeywordScope } from '../lib/board-truncation.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

// Meituan careers provider — posts to the public zhaopin.meituan.com JSON API
// (no auth, no browser, no special headers). Verified 2026-07 by capturing the
// site's own XHR:
//   POST /api/official/job/getJobList
//   { "page": {"pageNo": N, "pageSize": 100},   ← nested pagination (a flat
//     "keywords": "大模型",                        {pageNo} is silently ignored
//     "jobShareType": "1",                         and always returns page 1)
//     "jobType": [{"code": "3", "subCode": []}], ← 3 = social hiring (社招)
//     "cityList": [], "department": [], "jfJgList": [], "typeCode": [], "specialCode": [] }
//
// portals.yml entry example:
//   - name: 美团
//     careers_url: https://zhaopin.meituan.com/web/social   # auto-detected
//     keywords: ["AI", "大模型"]   # each keyword is a separate server-side query, results deduped;
//                                  # omit to pull the whole board (~2500 postings)
//
// Each keyword walk (pageSize 100) ends only on proof it is done
// (providers/_paginate.mjs): a short page, an empty page the total agrees with,
// or a page of postings already seen. The reported totalCount is not an end; it
// only decides whether an empty page is a rate-limit flake worth retrying. An
// entry `max_pages` (per keyword) is an explicit, reported sample; ctx.maxPages a
// silent probe bound.

const API_HOST = 'zhaopin.meituan.com';
const API = `https://${API_HOST}/api/official/job/getJobList`;
const DETAIL = `https://${API_HOST}/web/position/detail?jobUnionId=`;
const PAGE_SIZE = 100;
const DEFAULT_KEYWORDS = [''];  // empty keyword = the whole board, no topical bias
// Every request after the first pays it — across pages and keyword switches
// (same idiom as avature/workday); 400ms instead of their 150 because this
// board rate-limits harder (see EMPTY_RETRIES below).
const INTER_PAGE_DELAY_MS = 400;
// The board sporadically answers a mid-pagination request with an empty list
// (observed live; reads as rate-limiting) — retry with backoff before
// concluding a keyword is exhausted.
const EMPTY_RETRIES = 2;
const RETRY_BACKOFF_MS = 1500;

function toEpochMs(v) {
  if (v == null) return undefined;
  if (typeof v === 'number') return v > 1e12 ? v : v * 1000;
  const parsed = Date.parse(v);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** cityList/department items are objects like {name: "北京市"} */
function names(arr) {
  if (!Array.isArray(arr)) return '';
  return arr.map(x => (typeof x === 'string' ? x : x?.name)).filter(Boolean).join('/');
}

function buildBody(keywords, pageNo) {
  return JSON.stringify({
    page: { pageNo, pageSize: PAGE_SIZE },
    keywords,
    jobShareType: '1',
    jobType: [{ code: '3', subCode: [] }],
    cityList: [], department: [], jfJgList: [], typeCode: [], specialCode: [],
  });
}

/**
 * Parse one page of the getJobList payload.
 * Exported for tests.
 * @param {any} json
 * @param {string} companyName
 * @returns {{ jobs: import('./_types.js').Job[], total: number }}
 */
export function parseMeituanResponse(json, companyName) {
  const list = json?.data?.list;
  const total = Number(json?.data?.page?.totalCount) || 0;
  if (!Array.isArray(list)) return { jobs: [], total };

  const jobs = [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const title = typeof p.name === 'string' ? p.name.trim() : '';
    const id = p.jobUnionId;
    if (!title || id == null || id === '') continue;
    // A lone surrogate in id throws URIError out of encodeURIComponent and
    // aborts this loop, losing every job on the page. Drop just this one.
    const encodedId = safeEncodeURIComponent(id);
    if (encodedId === null) continue;
    jobs.push({
      title,
      url: DETAIL + encodedId,
      company: companyName,
      location: names(p.cityList),
      description: [
        names(p.department) && `部门: ${names(p.department)}`,
        p.jobFamily && `序列: ${p.jobFamily}`,
        p.workYear && `经验: ${p.workYear}`,
        p.jobDuty,
        p.jobRequirement,
      ].filter(Boolean).join('\n'),
      postedAt: toEpochMs(p.refreshTime ?? p.firstPostTime),
    });
  }
  return { jobs, total, rawCount: list.length };
}

/** @type {Provider} */
export default {
  id: 'meituan',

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
    let firstRequest = true;
    let succeededOnce = false;
    /** @type {Array<import('./_paginate.mjs').WalkTruncation | null>} */
    const walks = [];
    const finish = (/** @type {unknown[]} */ reached) => markKeywordScope(
      reportWalks([...seen.values()], 'meituan', entry.name || '美团', walks), 'keywords', reached);

    for (const [keywordIndex, keyword] of keywords.entries()) {
      /** @param {number} pageNo */
      const fetchPage = async (pageNo) => {
        let total = 0;
        /** @type {unknown[] | null} */
        let list = null;
        for (let attempt = 0; attempt <= EMPTY_RETRIES; attempt++) {
          // Pages after a keyword's first are paced by paginate() (delayMs);
          // here only the pause before a keyword's first request and the
          // backoff before an empty-page retry.
          if (firstRequest) firstRequest = false;
          else if (attempt > 0) await sleep(RETRY_BACKOFF_MS * attempt, ctx);
          else if (pageNo === 1) await sleep(INTER_PAGE_DELAY_MS, ctx);

          const json = await ctx.fetchJson(API, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: buildBody(keyword, pageNo),
            redirect: 'error',
          });
          const parsed = parseMeituanResponse(json, entry.name || '美团');
          succeededOnce = true;
          if (parsed.total) total = parsed.total;
          list = Array.isArray(json?.data?.list) ? json.data.list : null;
          // A page is judged on the rows the source returned, not on the jobs
          // that normalized: a full page of title-less rows is a page, not the end.
          if (list && list.length > 0) {
            // A short page (by the source's own row count) is the keyword's end.
            return { rows: list, items: parsed.jobs, total: total || null, next: list.length < PAGE_SIZE ? null : pageNo + 1 };
          }
          if (!total || (pageNo - 1) * PAGE_SIZE >= total) break; // legitimately past the end
        }
        if (total && (pageNo - 1) * PAGE_SIZE < total) {
          // Still empty after the retries while the total reports more: the rest
          // of this keyword went unread, for a different reason than a failed request.
          throw Object.assign(new Error(`meituan: page ${pageNo} empty under totalCount ${total}`), {
            walkReason: 'source-reports-more',
            walkDetail: `keyword "${keyword}" page ${pageNo} still empty after ${EMPTY_RETRIES} retries while totalCount ${total} reports more`,
          });
        }
        // No row list at all is a changed envelope (a failed page), not an empty keyword.
        return { rows: list, items: [], total: total || null, next: null };
      };

      let walk;
      try {
        walk = await paginate(ctx, entry, { start: 1, fetchPage, idOf: (job) => job.url, rowId: (/** @type {any} */ r) => r?.jobUnionId, delayMs: INTER_PAGE_DELAY_MS });
      } catch (err) {
        // paginate() rethrows only a first-page failure. A dead board should still
        // read as a failure, but a mid-run blip must not discard what's already
        // collected (same idiom as workday/jobstreet/glints). Track successes
        // directly — a keyword can legitimately match 0 jobs, so seen.size is not
        // the signal.
        if (!succeededOnce) throw err;
        walk = { items: [], error: err, truncated: { reason: /** @type {any} */ (err)?.walkReason ?? 'fetch-error', fetched: 0 } };
      }
      for (const job of walk.items) {
        if (!seen.has(job.url)) seen.set(job.url, job);
      }
      walks.push(walk.truncated);
      if (walk.error && /** @type {any} */ (walk.error)?.walkReason !== 'source-reports-more') {
        const message = walk.error instanceof Error ? walk.error.message : String(walk.error);
        console.error(`  ⚠ meituan: keyword "${keyword}" failed (${message}) — keeping the ${seen.size} jobs collected so far`);
        // The rest of the board was never read: the result says so, and names
        // only the keywords the run reached.
        return finish(keywords.slice(0, keywordIndex + 1));
      }
    }

    return finish(keywords);
  },
};
