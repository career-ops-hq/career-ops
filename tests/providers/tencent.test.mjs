// tests/providers/tencent.test.mjs — Tencent careers provider (careers.tencent.com
// public JSON API). Added with the provider in the same PR; follows the
// discovered-test layout from #1440.
import { pass, fail, ROOT, captureConsoleErrors } from '../helpers.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — tencent (careers.tencent.com JSON API)');
try {
  const tencent = (await import(pathToFileURL(join(ROOT, 'providers/tencent.mjs')).href)).default;
  const { parseTencentResponse } = await import(pathToFileURL(join(ROOT, 'providers/tencent.mjs')).href);

  if (tencent.id === 'tencent') pass('tencent.id is "tencent"');
  else fail(`tencent.id is ${JSON.stringify(tencent.id)}`);

  const hit = tencent.detect({ name: '腾讯', careers_url: 'https://careers.tencent.com/search.html' });
  if (hit && hit.url === 'https://careers.tencent.com/search.html') {
    pass('tencent.detect() claims careers.tencent.com URLs');
  } else {
    fail(`tencent.detect() returned ${JSON.stringify(hit)}`);
  }

  if (tencent.detect({ name: 'X', careers_url: 'https://example.com/careers' }) === null) {
    pass('tencent.detect() returns null for non-Tencent URLs');
  } else {
    fail('tencent.detect() should return null for non-Tencent URLs');
  }

  if (tencent.detect({ name: 'X', careers_url: 'https://evil.example/careers.tencent.com' }) === null) {
    pass('tencent.detect() rejects path-spoofed hosts');
  } else {
    fail('tencent.detect() should reject path-spoofed hosts');
  }

  if (tencent.detect({ name: 'X', careers_url: 'http://careers.tencent.com/search.html' }) === null) {
    pass('tencent.detect() is HTTPS-only');
  } else {
    fail('tencent.detect() should reject http:// URLs');
  }

  if (tencent.detect({ name: 'X', careers_url: 12345 }) === null) {
    pass('tencent.detect() returns null for a non-string careers_url');
  } else {
    fail('tencent.detect() should return null for a non-string careers_url');
  }

  // parseTencentResponse
  const sample = {
    Data: {
      Count: 42,
      Posts: [
        {
          PostId: '1001',
          RecruitPostName: '大模型算法工程师',
          PostURL: 'http://careers.tencent.com/jobdesc.html?postId=1001',
          CountryName: '中国',
          LocationName: '深圳',
          BGName: 'TEG',
          CategoryName: '技术',
          RequireWorkYearsName: '3年',
          Responsibility: '负责大模型训练与推理优化。',
          LastUpdateTime: '2026年06月23日',
        },
        {
          PostId: '1002',
          RecruitPostName: 'AI产品经理',
          CountryName: '中国',
          LocationName: '北京',
          LastUpdateTime: 'not a date',
        },
        { PostId: '1003' },
      ],
    },
  };
  const { jobs, total } = parseTencentResponse(sample, '腾讯');

  if (total === 42) pass('parseTencentResponse() reads Data.Count as total');
  else fail(`parseTencentResponse() total = ${total}`);

  if (jobs.length === 2) pass('parseTencentResponse() keeps titled posts, drops title-less ones');
  else fail(`parseTencentResponse() returned ${jobs.length} jobs, expected 2`);

  const j1 = jobs[0];
  if (j1 && j1.url === 'http://careers.tencent.com/jobdesc.html?postId=1001' && j1.location === '中国-深圳') {
    pass('parseTencentResponse() maps PostURL and joins country-city location');
  } else {
    fail(`parseTencentResponse() job[0] = ${JSON.stringify(j1)}`);
  }

  if (j1 && j1.description.includes('BG: TEG') && j1.description.includes('负责大模型')) {
    pass('parseTencentResponse() packs BG/category/JD text into description');
  } else {
    fail(`parseTencentResponse() description = ${JSON.stringify(j1 && j1.description)}`);
  }

  if (j1 && j1.postedAt === Date.UTC(2026, 5, 23)) {
    pass('parseTencentResponse() parses 年月日 dates to epoch ms');
  } else {
    fail(`parseTencentResponse() postedAt = ${j1 && j1.postedAt}`);
  }

  const j2 = jobs[1];
  if (j2 && j2.url === 'https://careers.tencent.com/jobdesc.html?postId=1002' && j2.postedAt === undefined) {
    pass('parseTencentResponse() falls back to PostId URL, undefined postedAt on bad dates');
  } else {
    fail(`parseTencentResponse() job[1] = ${JSON.stringify(j2)}`);
  }

  const empty = parseTencentResponse({ Data: { Count: 0, Posts: null } }, '腾讯');
  if (empty.jobs.length === 0 && empty.total === 0) {
    pass('parseTencentResponse() handles a missing Posts array');
  } else {
    fail(`parseTencentResponse() empty payload → ${JSON.stringify(empty)}`);
  }

  // fetch() — pagination, cross-keyword dedup, page caps (mocked ctx)
  const TENCENT_URL = 'https://careers.tencent.com/search.html';
  const mkPost = (id, title) => ({
    PostId: String(id),
    RecruitPostName: title,
    CountryName: '中国',
    LocationName: '深圳',
    LastUpdateTime: '2026年07月01日',
  });
  const mkCtx = (impl) => {
    const calls = [];
    const sleeps = [];
    return {
      calls,
      sleeps,
      ctx: {
        sleep: async (ms) => { sleeps.push(ms); },
        fetchJson: async (url) => {
          const u = new URL(url);
          const keyword = u.searchParams.get('keyword');
          const page = Number(u.searchParams.get('pageIndex'));
          calls.push({ keyword, page });
          return impl(keyword, page);
        },
      },
    };
  };

  const paged = mkCtx((_kw, page) => ({
    Code: 200,
    Data: {
      Count: 150,
      Posts: page === 1
        ? Array.from({ length: 100 }, (_, i) => mkPost(1000 + i, `岗位A${i}`))
        : Array.from({ length: 50 }, (_, i) => mkPost(2000 + i, `岗位B${i}`)),
    },
  }));
  const pagedJobs = await tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'] }, paged.ctx);
  if (JSON.stringify(pagedJobs.queryScope) === JSON.stringify({ config: 'keywords', queries: ['AI'] })) {
    pass('tencent.fetch() reports a board read through keywords only (1 keyword) as keyword-scoped (#7315)');
  } else {
    fail(`tencent.fetch() keywords ['AI']: queryScope = ${JSON.stringify(pagedJobs.queryScope)}`);
  }
  if (pagedJobs.length === 150 && paged.calls.length === 2) {
    pass('tencent.fetch() paginates until Data.Count is exhausted (150 posts → 2 requests)');
  } else {
    fail(`tencent.fetch() pagination: ${pagedJobs.length} jobs, ${paged.calls.length} requests`);
  }

  if (paged.sleeps.length === 1 && paged.sleeps[0] > 0) {
    pass('tencent.fetch() paces follow-up pages via ctx.sleep (no delay before the first request)');
  } else {
    fail(`tencent.fetch() ctx.sleep calls: ${JSON.stringify(paged.sleeps)}`);
  }

  const overlap = mkCtx(() => ({
    Code: 200,
    Data: { Count: 1, Posts: [mkPost(42, '重复岗位')] },
  }));
  const overlapJobs = await tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI', '大模型'] }, overlap.ctx);
  if (JSON.stringify(overlapJobs.queryScope) === JSON.stringify({ config: 'keywords', queries: ['AI', '大模型'] })) {
    pass('tencent.fetch() reports a board read through keywords only (2 keywords) as keyword-scoped (#7315)');
  } else {
    fail(`tencent.fetch() keywords ['AI', '大模型']: queryScope = ${JSON.stringify(overlapJobs.queryScope)}`);
  }
  if (overlapJobs.length === 1 && overlap.calls.length === 2) {
    pass('tencent.fetch() dedupes the same job URL across keywords');
  } else {
    fail(`tencent.fetch() cross-keyword dedup: ${overlapJobs.length} jobs, ${overlap.calls.length} requests`);
  }

  if (overlap.sleeps.length === 1) {
    pass('tencent.fetch() also paces keyword switches (page 1 of keyword 2 pays the delay)');
  } else {
    fail(`tencent.fetch() keyword-switch pacing: ${JSON.stringify(overlap.sleeps)}`);
  }

  const capped = mkCtx(() => ({
    Code: 200,
    Data: { Count: 500, Posts: Array.from({ length: 100 }, (_, i) => mkPost(3000 + i, `岗位C${i}`)) },
  }));
  const { result: cappedJobs, errors: cappedErrors } = await captureConsoleErrors(() =>
    tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'], max_pages: 1 }, capped.ctx));
  if (capped.calls.length === 1) {
    pass('tencent.fetch() honors entry.max_pages');
  } else {
    fail(`tencent.fetch() entry.max_pages=1 made ${capped.calls.length} requests`);
  }

  if (cappedErrors.some((line) => /腾讯 partly read \(entry-limit, 100 of 500\)/.test(String(line)))) {
    pass('tencent.fetch() warns when an entry max_pages cuts the board instead of stopping silently');
  } else {
    fail(`tencent.fetch() truncation warnings = ${JSON.stringify(cappedErrors)}`);
  }
  // The warned cut is also marked, so scan.mjs logs the board partial, not reachable.
  if (boardTruncation(cappedJobs)?.reason === 'entry-limit' && boardTruncation(cappedJobs).fetched === 100) {
    pass('tencent.fetch() marks the board partial (entry-limit) when an entry max_pages cuts it');
  } else {
    fail(`tencent.fetch() max_pages cut: truncated = ${JSON.stringify(cappedJobs.truncated)}`);
  }
  // A short page is the board's natural end, even at max_pages and whatever the
  // reported total says: no cap warning, no mark.
  const shortAtCap = mkCtx(() => ({ Code: 200, Data: { Count: 500, Posts: Array.from({ length: 50 }, (_, i) => mkPost(9000 + i, `岗位S${i}`)) } }));
  const { result: shortJobs, errors: shortErrors } = await captureConsoleErrors(() =>
    tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'], max_pages: 1 }, shortAtCap.ctx));
  if (shortJobs.truncated === undefined && !shortErrors.some((line) => String(line).includes('truncated at'))) {
    pass('tencent.fetch() treats a short page at max_pages as the end of the board: no warning, no mark');
  } else {
    fail(`tencent.fetch() short page at max_pages: truncated = ${JSON.stringify(shortJobs.truncated)}, warnings = ${JSON.stringify(shortErrors)}`);
  }
  // With no Count, a full page cut by max_pages is still a reported limit, and a short
  // page ends the walk: the stop reason does not depend on a total.
  const noTotalFull = mkCtx((_keyword, page) => ({ Code: 200, Data: { Posts: Array.from({ length: 100 }, (_, i) => mkPost(9500 + page * 100 + i, `岗位N${i}`)) } }));
  const { result: noTotalJobs, errors: noTotalErrors } = await captureConsoleErrors(() =>
    tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'], max_pages: 1 }, noTotalFull.ctx));
  if (noTotalJobs.length === 100 && boardTruncation(noTotalJobs)?.reason === 'entry-limit' && noTotalErrors.some((line) => /partly read \(entry-limit, 100 read\)/.test(String(line)))) {
    pass('tencent.fetch() reports a full page cut by max_pages as entry-limit when the source sends no Count');
  } else {
    fail(`tencent.fetch() no Count, full page at max_pages: ${noTotalJobs.length} jobs, truncated = ${JSON.stringify(noTotalJobs.truncated)}, warnings = ${JSON.stringify(noTotalErrors)}`);
  }
  const noTotalShort = mkCtx((_keyword, page) => ({ Code: 200, Data: { Posts: Array.from({ length: page === 1 ? 100 : 30 }, (_, i) => mkPost(9800 + page * 100 + i, `岗位T${i}`)) } }));
  const { result: noTotalShortJobs } = await captureConsoleErrors(() =>
    tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'], max_pages: 5 }, noTotalShort.ctx));
  if (noTotalShort.calls.length === 2 && noTotalShortJobs.length === 130 && noTotalShortJobs.truncated === undefined) {
    pass('tencent.fetch() walks past page 1 without a Count and ends on the first short page, unmarked');
  } else {
    fail(`tencent.fetch() no Count walk: ${noTotalShort.calls.length} requests, ${noTotalShortJobs.length} jobs, truncated = ${JSON.stringify(noTotalShortJobs.truncated)}`);
  }

  const probe = mkCtx(() => ({
    Code: 200,
    Data: { Count: 500, Posts: Array.from({ length: 100 }, (_, i) => mkPost(4000 + i, `岗位D${i}`)) },
  }));
  probe.ctx.maxPages = 1;
  const { result: probeJobs, errors: probeErrors } = await captureConsoleErrors(() =>
    tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL }, probe.ctx));
  if (probe.calls.length === 1 && probe.calls[0].keyword === '' && probeJobs.length === 100) {
    pass('tencent.fetch() honors the ctx.maxPages probe hint and defaults to a whole-board (empty keyword) query');
  } else {
    fail(`tencent.fetch() ctx.maxPages=1: ${probe.calls.length} requests, keyword=${JSON.stringify(probe.calls[0] && probe.calls[0].keyword)}`);
  }

  if (probeErrors.length === 0) {
    pass('tencent.fetch() stays quiet when the ctx.maxPages probe, not max_pages, stops pagination');
  } else {
    fail(`tencent.fetch() ctx.maxPages=1 warned: ${JSON.stringify(probeErrors)}`);
  }
  if (probeJobs.truncated === undefined) pass('tencent.fetch() leaves the ctx.maxPages probe unmarked');
  else fail(`tencent.fetch() probe was marked: ${JSON.stringify(probeJobs.truncated)}`);

  // The live whole board (2257 postings on 2026-10-12) outgrew the old 20-page default.
  const BOARD_SIZE = 2257;
  const wholeBoard = mkCtx((_kw, page) => ({
    Code: 200,
    Data: {
      Count: BOARD_SIZE,
      Posts: Array.from(
        { length: Math.min(100, BOARD_SIZE - (page - 1) * 100) },
        (_, i) => mkPost(10000 + (page - 1) * 100 + i, `岗位G${page}-${i}`),
      ),
    },
  }));
  const { result: wholeBoardJobs, errors: wholeBoardErrors } = await captureConsoleErrors(() =>
    tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL }, wholeBoard.ctx));
  if (wholeBoardJobs.length === BOARD_SIZE && wholeBoard.calls.length === 23 && wholeBoardErrors.length === 0) {
    pass('tencent.fetch() pulls a whole board past the old 20-page default (2257 posts → 23 requests, no warning)');
  } else {
    fail(`tencent.fetch() whole board: ${wholeBoardJobs.length} jobs, ${wholeBoard.calls.length} requests, warnings ${JSON.stringify(wholeBoardErrors)}`);
  }

  // Pagination ends only on proof of the board's end (providers/_paginate.mjs):
  // no page cap. The old 100-page default cut any keyword at 10,000 postings;
  // a 35,000-post board (350 pages) is read whole and ends on its short last page.
  const BIG = 35_050;
  const big = mkCtx((_kw, page) => ({
    Code: 200,
    Data: {
      Count: BIG,
      Posts: Array.from({ length: Math.max(0, Math.min(100, BIG - (page - 1) * 100)) }, (_, i) => mkPost(200000 + (page - 1) * 100 + i, `岗位H${page}-${i}`)),
    },
  }));
  const { result: bigJobs, errors: bigErrors } = await captureConsoleErrors(() =>
    tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL }, big.ctx));
  if (big.calls.length === 351 && bigJobs.length === BIG && bigErrors.length === 0 && !boardTruncation(bigJobs)) {
    pass('tencent.fetch() reads a 35,050-post board (3.5x the old 100-page default) whole, no warning, unmarked');
  } else {
    fail(`tencent.fetch() big board: ${big.calls.length} requests, ${bigJobs.length} jobs, warnings ${JSON.stringify(bigErrors)}`);
  }
  // A reported Count that understates the board does not end the walk: only the short page does.
  const under = mkCtx((_kw, page) => ({ Code: 200, Data: { Count: 100, Posts: Array.from({ length: page <= 3 ? 100 : 7 }, (_, i) => mkPost(300000 + page * 100 + i, `岗位U${i}`)) } }));
  const underJobs = await tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'] }, under.ctx);
  if (underJobs.length === 307 && under.calls.length === 4) pass('tencent.fetch() reads past an understated Data.Count to the short last page');
  else fail(`tencent.fetch() understated Count: ${underJobs.length} jobs, ${under.calls.length} requests`);
  // A server that ignores pageIndex (same full page forever) ends on the page of seen ids.
  const loop = mkCtx(() => ({ Code: 200, Data: { Count: 1000000, Posts: Array.from({ length: 100 }, (_, i) => mkPost(400000 + i, `岗位L${i}`)) } }));
  const loopJobs = await tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'] }, loop.ctx);
  if (loopJobs.length === 100 && loop.calls.length === 2 && boardTruncation(loopJobs)?.reason === 'repeated-page') pass('tencent.fetch() stops on a page of already-seen posts when the server ignores pageIndex, reported partial while Count says more');
  else fail(`tencent.fetch() looping server: ${loopJobs.length} jobs, ${loop.calls.length} requests`);

  const blip = mkCtx((keyword) => {
    if (keyword === '大模型') throw new Error('HTTP 503');
    return { Code: 200, Data: { Count: 1, Posts: [mkPost(7, '幸存岗位')] } };
  });
  const blipJobs = await tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI', '大模型'] }, blip.ctx);
  // The scope names the keywords the run reached, not the ones a failure kept it from:
  // the blank (whole-board) query after the failure was never sent.
  const reached = mkCtx((keyword) => {
    if (keyword === '大模型') throw new Error('HTTP 503');
    return { Code: 200, Data: { Count: 1, Posts: [mkPost(7, '幸存岗位')] } };
  });
  const { result: reachedJobs } = await captureConsoleErrors(() =>
    tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI', '大模型', 'Agent', ''] }, reached.ctx));
  if (reachedJobs.truncated?.reason === 'fetch-error'
      && JSON.stringify(reachedJobs.queryScope) === JSON.stringify({ config: 'keywords', queries: ['AI', '大模型'] })) {
    pass('tencent.fetch() scopes a partly read board to the keywords it reached');
  } else {
    fail(`tencent.fetch() partial scope: truncated = ${JSON.stringify(reachedJobs.truncated)}, queryScope = ${JSON.stringify(reachedJobs.queryScope)}`);
  }
  if (blipJobs.length === 1 && blipJobs[0].title === '幸存岗位') {
    pass('tencent.fetch() keeps already-collected jobs when a later request fails');
  } else {
    fail(`tencent.fetch() partial results on failure: ${JSON.stringify(blipJobs.map(j => j.title))}`);
  }

  // Read only in part, so the result says so: scan.mjs logs the board partial
  // instead of reachable (ADDING_A_PROVIDER.md, lib/board-truncation.mjs).
  if (blipJobs.truncated?.reason === 'fetch-error' && blipJobs.truncated.fetched === 1) {
    pass('tencent.fetch() marks the board partial when a later request fails');
  } else {
    fail(`tencent.fetch() a later request fails: truncated = ${JSON.stringify(blipJobs.truncated)}`);
  }

  const whole = mkCtx(() => ({ Code: 200, Data: { Count: 1, Posts: [mkPost(9, '全读岗位')] } }));
  const wholeJobs = await tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI', '大模型'] }, whole.ctx);
  if (wholeJobs.length === 1 && wholeJobs.truncated === undefined) {
    pass('tencent.fetch() leaves the board unmarked when every request answers');
  } else {
    fail(`tencent.fetch() whole board: ${wholeJobs.length} jobs, truncated = ${JSON.stringify(wholeJobs.truncated)}`);
  }

  const zeroThenBlip = mkCtx((keyword) => {
    if (keyword === '大模型') throw new Error('HTTP 503');
    return { Code: 200, Data: { Count: 0, Posts: [] } };
  });
  let zeroThenBlipJobs;
  let zeroThenBlipThrew = false;
  try {
    zeroThenBlipJobs = await tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI', '大模型'] }, zeroThenBlip.ctx);
  } catch { zeroThenBlipThrew = true; }
  if (!zeroThenBlipThrew && Array.isArray(zeroThenBlipJobs) && zeroThenBlipJobs.length === 0) {
    pass('tencent.fetch() treats a later failure as a blip even when earlier keywords matched 0 jobs (board is alive)');
  } else {
    fail(`tencent.fetch() 0-result keyword then 503: ${zeroThenBlipThrew ? 'threw' : JSON.stringify(zeroThenBlipJobs)}`);
  }

  // A row whose PostId cannot be coerced (an object that throws on String())
  // costs only that row: the page's other posts are kept and the walk goes on.
  const badId = mkCtx((_kw, page) => ({ Code: 200, Data: { Count: 2, Posts: page === 1 ? [{ ...mkPost(500001, '岗位B1'), PostId: { toString: null } }, mkPost(500002, '岗位B2')] : [] } }));
  const badIdJobs = await tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'] }, badId.ctx);
  if (badIdJobs.length >= 1 && badIdJobs.some((j) => j.title === '岗位B2') && !boardTruncation(badIdJobs)) pass('tencent.fetch() keeps the page when one PostId is malformed');
  else fail(`tencent.fetch() malformed PostId: ${JSON.stringify(badIdJobs.map((j) => j.title))}`);

  // A later page without a Posts array is a page that could not be read: the
  // board is reported partial (malformed-page), never read as its end.
  const noEnv = mkCtx((_kw, page) => (page === 1
    ? { Code: 200, Data: { Count: 300, Posts: Array.from({ length: 100 }, (_, i) => mkPost(600000 + i, `岗位E${i}`)) } }
    : { Code: 200, Data: {} }));
  const { result: noEnvJobs } = await captureConsoleErrors(() => tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'] }, noEnv.ctx));
  if (noEnvJobs.length === 100 && boardTruncation(noEnvJobs)?.reason === 'malformed-page') pass('tencent.fetch() reports a later page with no Posts envelope as partial, not the end');
  else fail(`tencent.fetch() missing envelope: ${noEnvJobs.length} jobs, ${JSON.stringify(boardTruncation(noEnvJobs))}`);

  let firstFailThrew = false;
  const dead = mkCtx(() => { throw new Error('HTTP 500'); });
  try {
    await tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'] }, dead.ctx);
  } catch { firstFailThrew = true; }
  if (firstFailThrew) {
    pass('tencent.fetch() still throws when the very first request fails (dead board reads as failure)');
  } else {
    fail('tencent.fetch() swallowed a first-request failure');
  }
} catch (e) {
  fail(`tencent provider tests crashed: ${e.message}`);
}

