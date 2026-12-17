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
//
// Each keyword is walked (pageSize 100) until it proves it is done
// (providers/_paginate.mjs): a short or empty page, or a page of ids already
// seen; never a fixed page count. `totalCount` is reported, never an end rule.
// An entry `max_pages` / `max_jobs` is an explicit sample per keyword, reported
// as a partial read.

import { randomUUID } from 'crypto';
import { sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { markKeywordScope } from '../lib/board-truncation.mjs';
import { paginate, reportWalks, aliasLimits } from './_paginate.mjs';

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
    // One token per run, sent as both cookie and header (see file header).
    const csrfToken = randomUUID();
    const company = entry.name || '阿里巴巴';

    /** @type {Map<string, import('./_types.js').Job>} */
    const seen = new Map();
    let firstRequest = true;
    let succeededOnce = false;
    /** @type {Array<import('./_paginate.mjs').WalkTruncation | null>} */
    const walks = [];

    for (const [keywordIndex, keyword] of keywords.entries()) {
      // One walk per keyword to its proven end. A health probe (ctx.maxPages) is a
      // silent bound the helper applies; an entry max_pages/max_jobs is a reported sample.
      let walk;
      let failure = null;
      // Every request after the first pays the delay, keyword switches included.
      if (firstRequest) firstRequest = false;
      else await sleep(INTER_PAGE_DELAY_MS, ctx);
      try {
        // A max_pages written as any positive number ("1e2", 2.5) was always a
        // sample of that many whole pages here; the helper reads only integers.
        walk = await paginate(ctx, aliasLimits(entry, { pages: Math.floor(Number(entry?.max_pages)) }), {
          start: 1,
          idOf: (job) => job.url,
          rowId: (/** @type {any} */ p) => p?.id,
          delayMs: INTER_PAGE_DELAY_MS,
          fetchPage: async (page) => {
            const json = /** @type {any} */ (await ctx.fetchJson(API, {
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
            // is a failure too: without it there is no row count. `datas: []` is a
            // normal empty page.
            if (json?.success !== false && !Array.isArray(json?.content?.datas)) {
              throw new Error('API error: response does not match the documented envelope (content.datas is not an array)');
            }
            if (json?.success === false) {
              throw new Error(`API error: ${json.errorMsg || json.errorCode || 'success=false'}`);
            }
            succeededOnce = true;
            const { jobs, total } = parseAlibabaResponse(json, company);
            const rows = json.content.datas;
            // Progress is judged on the source's own rows: a page whose rows were
            // all rejected does not end the keyword, since later pages may hold valid ones.
            return { rows, items: jobs, total: total > 0 ? total : null, next: rows.length < PAGE_SIZE ? null : page + 1 };
          },
        });
      } catch (err) {
        // A keyword's first page failed. A dead board still reads as a failure.
        if (!succeededOnce) throw err;
        failure = err;
      }
      if (walk) {
        for (const job of walk.items) if (!seen.has(job.url)) seen.set(job.url, job);
        walks.push(walk.truncated);
        if (walk.error) failure = walk.error;
      }
      if (failure) {
        // A mid-run blip must not discard what's already collected (same idiom
        // as workday/jobstreet/glints), but the rest of the board was never read:
        // the result says so, so scan.mjs logs it partial instead of reachable.
        console.error(`  ⚠ alibaba: keyword "${keyword}" failed (${/** @type {any} */ (failure)?.message}) — keeping the ${seen.size} jobs collected so far`);
        if (!walk) walks.push({ reason: 'fetch-error', fetched: seen.size });
        return markKeywordScope(reportWalks([...seen.values()], 'alibaba', entry.name, walks), 'keywords', keywords.slice(0, keywordIndex + 1));
      }
    }

    const result = reportWalks([...seen.values()], 'alibaba', entry.name, walks);
    return markKeywordScope(result, 'keywords', keywords);
  },
};
