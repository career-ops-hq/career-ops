// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Alibaba Group careers provider — posts to the public talent.alibaba.com
// JSON API (no auth, no login, no browser). Verified 2026-07 by capturing the
// site's own XHR:
//   POST /position/search
//   { "channel": "group_official_site", "language": "zh",
//     "key": "大模型", "pageIndex": 1, "pageSize": 100,
//     "batchId": "", "categories": "", "deptCodes": [], "regions": "", "subCategories": "" }
//
// The endpoint sits behind a stateless double-submit-cookie CSRF filter, not
// an auth wall: it accepts any request whose XSRF-TOKEN cookie matches the
// x-xsrf-token header, and 403s on a mismatch (verified live — a self-minted
// UUID pair is accepted, no server-side session involved). So each run mints
// one random token and sends it both ways; there is no login, cookie jar, or
// bootstrap request.
//
// portals.yml entry example:
//   - name: 阿里巴巴
//     careers_url: https://talent.alibaba.com/off-campus/position-list   # auto-detected
//     keywords: ["AI", "大模型"]   # each keyword is a separate server-side query, results deduped;
//                                  # omit to pull the whole board (~4100 postings)
//     max_pages: 100               # per keyword, pageSize 100

import { randomUUID } from 'crypto';
import { sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { markKeywordScope, markTruncated } from '../lib/board-truncation.mjs';

const API_HOST = 'talent.alibaba.com';
const API = `https://${API_HOST}/position/search`;
// Detail URL built from the numeric position id. The API's own positionUrl
// field is NOT used: it embeds a per-request track_id, which would make the
// dedup key (the URL) unstable across scans. Note the site doesn't deep-link:
// cold-navigating to a position-detail URL (this one or positionUrl alike)
// bounces to the home page, so the URL is primarily a stable identifier.
const DETAIL = `https://${API_HOST}/off-campus/position-detail?positionId=`;
const PAGE_SIZE = 100;
const DEFAULT_KEYWORDS = [''];  // empty keyword = the whole board, no topical bias
const DEFAULT_MAX_PAGES = 100;  // whole board is ~4100 postings ≈ 42 pages
// Every request after the first pays it — across pages and keyword switches
// (same idiom as avature/workday). No rate-limiting observed live, but a
// whole-board pull is 40+ requests, so pace politely.
const INTER_PAGE_DELAY_MS = 300;

/** experience is {from, to} in years; either side may be null/absent. */
function formatExperience(exp) {
  if (!exp || typeof exp !== 'object') return '';
  const from = Number.isFinite(exp.from) ? exp.from : null;
  const to = Number.isFinite(exp.to) ? exp.to : null;
  if (from != null && to != null) return `${from}-${to}年`;
  if (from != null) return `${from}年以上`;
  if (to != null) return `${to}年以下`;
  return '';
}

function buildBody(key, pageIndex) {
  return JSON.stringify({
    channel: 'group_official_site',
    language: 'zh',
    batchId: '',
    categories: '',
    deptCodes: [],
    key,
    pageIndex,
    pageSize: PAGE_SIZE,
    regions: '',
    subCategories: '',
  });
}

/**
 * Parse one page of the position/search payload.
 * Exported for tests.
 * @param {any} json
 * @param {string} companyName
 * @returns {{ jobs: import('./_types.js').Job[], total: number }}
 */
export function parseAlibabaResponse(json, companyName) {
  const list = json?.content?.datas;
  const total = Number(json?.content?.totalCount) || 0;
  if (!Array.isArray(list)) return { jobs: [], total };

  const jobs = [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const title = typeof p.name === 'string' ? p.name : '';
    const id = p.id;
    if (!title || id == null) continue;
    // A lone surrogate in id throws URIError out of encodeURIComponent and
    // aborts this loop, losing every job on the page. Drop just this one.
    const encodedId = safeEncodeURIComponent(id);
    if (encodedId === null) continue;
    const experience = formatExperience(p.experience);
    jobs.push({
      title,
      url: DETAIL + encodedId,
      company: companyName,
      location: Array.isArray(p.workLocations) ? p.workLocations.filter(Boolean).join('/') : '',
      description: [
        Array.isArray(p.categories) && p.categories.length && `类别: ${p.categories.filter(Boolean).join('/')}`,
        experience && `经验: ${experience}`,
        p.description,
        p.requirement,
      ].filter(Boolean).join('\n'),
      postedAt: Number(p.publishTime) || Number(p.modifyTime) || undefined,
    });
  }
  return { jobs, total, rawCount: list.length };
}

/** @type {Provider} */
export default {
  id: 'alibaba',

  detect(entry) {
    if (!entry || typeof entry !== 'object') return null;
    // Match the host, not a path segment, to avoid spoofed URLs.
    const url = entry.careers_url;
    if (typeof url !== 'string') return null;
    let u;
    try { u = new URL(url); } catch { return null; }
    const host = u.hostname.replace(/\.$/, '').toLowerCase();
    if (u.protocol !== 'https:' || u.username || u.password || host !== API_HOST) return null;
    return { url };
  },

  async fetch(entry, ctx) {
    const keywords = Array.isArray(entry?.keywords) && entry.keywords.length
      ? entry.keywords
      : DEFAULT_KEYWORDS;
    const entryMaxPages = Number(entry?.max_pages) > 0 ? Number(entry.max_pages) : DEFAULT_MAX_PAGES;
    // Honor the ctx.maxPages pagination hint (verify-portals' health probe passes 1).
    // A positive fractional bound (0.5) is the narrowest walk there is: one page
    // (floored to at least 1, as tkms/dassault do), never zero pages.
    const probeMaxPages = Number(ctx?.maxPages) > 0 ? Math.max(1, Math.floor(Number(ctx.maxPages))) : Infinity;
    const maxPages = Math.min(entryMaxPages, probeMaxPages);

    // One token per run, sent as both cookie and header (see file header).
    const csrfToken = randomUUID();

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
        let json;
        try {
          json = /** @type {any} */ (await ctx.fetchJson(API, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'cookie': `XSRF-TOKEN=${csrfToken}`,
              'x-xsrf-token': csrfToken,
            },
            body: buildBody(keyword, page),
            redirect: 'error',
          }));
          // The API reports failures in-band with HTTP 200; surface them so a
          // dead board doesn't read as an empty-but-alive one.
          // A response that is not the documented envelope (no content.datas array)
          // is a failure too: without it there is no row count, and the walk would
          // run to the page cap on an empty body. `datas: []` is a normal empty page.
          if (json?.success !== false && !Array.isArray(json?.content?.datas)) {
            throw new Error('API error: response does not match the documented envelope (content.datas is not an array)');
          }
          if (json?.success === false) {
            throw new Error(`API error: ${json.errorMsg || json.errorCode || 'success=false'}`);
          }
        } catch (err) {
          // A dead board should still read as a failure, but a mid-run blip
          // must not discard what's already collected (same idiom as
          // workday/jobstreet/glints). Track successes directly — a keyword
          // can legitimately match 0 jobs, so seen.size is not the signal.
          if (!succeededOnce) throw err;
          console.error(`  ⚠ alibaba: keyword "${keyword}" page ${page} failed (${err.message}) — keeping the ${seen.size} jobs collected so far`);
          // The rest of the board was never read: the result says so, so scan.mjs
          // logs it partial instead of reachable (ADDING_A_PROVIDER.md).
          return markKeywordScope(markTruncated([...seen.values()], partialReason ?? 'fetch-error', { fetched: seen.size }), 'keywords', keywords.slice(0, keywordIndex + 1));
        }
        succeededOnce = true;
        const { jobs, total, rawCount } = parseAlibabaResponse(json, entry.name || '阿里巴巴');
        // An empty page by the source's own row count ends the keyword; a page whose
        // rows were all rejected does not, since later pages may hold valid ones.
        if (rawCount === 0) break;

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
          console.error(`  ⚠ alibaba: keyword "${keyword}" truncated at ${page * PAGE_SIZE}${total > 0 ? ` of ${total}` : ''} postings — raise max_pages on this entry for complete coverage`);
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
