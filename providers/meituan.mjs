// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { markKeywordScope, markTruncated } from '../lib/board-truncation.mjs';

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
//     max_pages: 100               # per keyword, pageSize 100

const API_HOST = 'zhaopin.meituan.com';
const API = `https://${API_HOST}/api/official/job/getJobList`;
const DETAIL = `https://${API_HOST}/web/position/detail?jobUnionId=`;
const PAGE_SIZE = 100;
const DEFAULT_KEYWORDS = [''];  // empty keyword = the whole board, no topical bias
const DEFAULT_MAX_PAGES = 100;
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
  // No rows is `list: []`, or `list: null` beside a zero `page.totalCount`
  // (number or text). Any other shape is a changed or broken API, which must
  // not read as empty. Number() alone would not do: null and '' are 0 too.
  if (!Array.isArray(list)) {
    const count = json?.data?.page?.totalCount;
    if (list === null && (count === 0 || count === '0')) return { jobs: [], total };
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
    throw new Error(`meituan: unexpected response — expected data.list[], got: [${got}]`);
  }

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
    const entryLimit = Number(entry.max_pages);
    const probeLimit = Number(ctx?.maxPages);
    const entryMaxPages = Number.isSafeInteger(entryLimit) && entryLimit > 0 ? entryLimit : DEFAULT_MAX_PAGES;
    // Honor the ctx.maxPages pagination hint (verify-portals' health probe passes 1).
    const probeMaxPages = Number.isFinite(probeLimit) && probeLimit > 0 ? Math.max(1, Math.floor(probeLimit)) : Infinity;
    const maxPages = Math.min(entryMaxPages, probeMaxPages);

    /** @type {Map<string, import('./_types.js').Job>} */
    const seen = new Map();
    let firstRequest = true;
    let succeededOnce = false;
    // Why part of the board went unread, first cause first; null while it is whole.
    /** @type {'source-reports-more' | 'page-cap' | null} */
    let partialReason = null;

    for (const [keywordIndex, keyword] of keywords.entries()) {
      let total = 0;

      for (let pageNo = 1; pageNo <= maxPages; pageNo++) {
        /** @type {import('./_types.js').Job[]|null} */
        let jobs = null;
        let rawCount = 0;

        for (let attempt = 0; attempt <= EMPTY_RETRIES; attempt++) {
          if (firstRequest) firstRequest = false;
          else await sleep(attempt > 0 ? RETRY_BACKOFF_MS * attempt : INTER_PAGE_DELAY_MS, ctx);

          let parsed;
          let badShape = false;
          try {
            const json = await ctx.fetchJson(API, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: buildBody(keyword, pageNo),
              redirect: 'error',
            });
            try {
              parsed = parseMeituanResponse(json, entry.name || '美团');
            } catch (err) {
              // A 200 that is not a board may be the rate limit answering, so
              // it gets the same retries as an empty page before it fails.
              if (attempt < EMPTY_RETRIES) continue;
              badShape = true;
              throw err;
            }
          } catch (err) {
            // A dead board should still read as a failure, but a mid-run blip
            // must not discard what's already collected (same idiom as
            // workday/jobstreet/glints). Track successes directly — a keyword
            // can legitimately match 0 jobs, so seen.size is not the signal.
            if (!succeededOnce) throw err;
            console.error(`  ⚠ meituan: keyword "${keyword}" page ${pageNo} ${badShape ? 'was not a board' : 'failed'} (${err.message}) — keeping the ${seen.size} jobs collected so far`);
            // The rest of the board was never read: the result says so, so scan.mjs
            // logs it partial instead of reachable (ADDING_A_PROVIDER.md).
            return markKeywordScope(markTruncated([...seen.values()], partialReason ?? (badShape ? 'unrecognised-page' : 'fetch-error'), { fetched: seen.size }), 'keywords', keywords.slice(0, keywordIndex + 1));
          }
          succeededOnce = true;
          if (parsed.total) total = parsed.total;
          if (parsed.jobs.length > 0) { jobs = parsed.jobs; rawCount = parsed.rawCount; break; }
          if (total && (pageNo - 1) * PAGE_SIZE >= total) break; // legitimately past the end
        }

        if (!jobs) {
          if (total && (pageNo - 1) * PAGE_SIZE < total) {
            console.error(`  ⚠ meituan: keyword "${keyword}" page ${pageNo} still empty after ${EMPTY_RETRIES} retries — keeping the ${seen.size} jobs collected so far`);
            partialReason ??= 'source-reports-more';
          }
          break;
        }

        for (const job of jobs) {
          if (!seen.has(job.url)) seen.set(job.url, job);
        }

        if (total && pageNo * PAGE_SIZE >= total) break;
        // The page cap, not the board, ended this keyword. Stay quiet when the
        // cap is the health probe's, not max_pages.
        // A short page is the board's natural end, even at the cap and with no
        // totalCount: the cut needs a full page by the source's own row count.
        if (pageNo === maxPages && rawCount >= PAGE_SIZE && probeMaxPages > entryMaxPages) {
          console.error(`  ⚠ meituan: keyword "${keyword}" truncated at ${pageNo * PAGE_SIZE}${total ? ` of ${total}` : ''} postings — raise max_pages on this entry for complete coverage`);
          partialReason ??= 'page-cap';
        }
      }
    }

    const result = [...seen.values()];
    if (partialReason) markTruncated(result, partialReason, { fetched: result.length });
    return markKeywordScope(result, 'keywords', keywords);
  },
};
