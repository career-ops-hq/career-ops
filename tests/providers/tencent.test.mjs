// tests/providers/tencent.test.mjs — Tencent careers provider (careers.tencent.com
// public JSON API). Added with the provider in the same PR; follows the
// discovered-test layout from #1440.
import { pass, fail, ROOT, captureConsoleErrors } from '../helpers.mjs';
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

  if (cappedErrors.some((line) => String(line).includes('truncated at 100 of 500 postings'))) {
    pass('tencent.fetch() warns when max_pages truncates the board instead of stopping silently');
  } else {
    fail(`tencent.fetch() truncation warnings = ${JSON.stringify(cappedErrors)}`);
  }
  // The warned cut is also marked, so scan.mjs logs the board partial, not reachable.
  if (cappedJobs.truncated?.reason === 'page-cap' && cappedJobs.truncated.fetched === 100) {
    pass('tencent.fetch() marks the board page-cap when max_pages truncates it');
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
  // With no Count, a full page cut by max_pages is still a cap, and a short
  // page ends the walk: the stop reason does not depend on a total.
  const noTotalFull = mkCtx((_keyword, page) => ({ Code: 200, Data: { Posts: Array.from({ length: 100 }, (_, i) => mkPost(9500 + page * 100 + i, `岗位N${i}`)) } }));
  const { result: noTotalJobs, errors: noTotalErrors } = await captureConsoleErrors(() =>
    tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'], max_pages: 1 }, noTotalFull.ctx));
  if (noTotalJobs.length === 100 && noTotalJobs.truncated?.reason === 'page-cap' && noTotalErrors.some((line) => String(line).includes('truncated at 100 postings'))) {
    pass('tencent.fetch() marks a full page cut by max_pages page-cap when the source sends no Count');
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

  // A board whose reported total never runs out still stops at the
  // DEFAULT_MAX_PAGES runaway guard, and says so.
  const endless = mkCtx((_kw, page) => ({
    Code: 200,
    Data: {
      Count: 1000000,
      Posts: Array.from({ length: 100 }, (_, i) => mkPost(100000 + page * 100 + i, `岗位H${page}-${i}`)),
    },
  }));
  const { result: endlessJobs, errors: endlessErrors } = await captureConsoleErrors(() =>
    tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL }, endless.ctx));
  if (endless.calls.length === 100 && endlessJobs.length === 10000
      && endlessErrors.some((line) => String(line).includes('truncated at 10000 of 1000000 postings'))) {
    pass('tencent.fetch() stops at the 100-page default when the reported total keeps going, and warns');
  } else {
    fail(`tencent.fetch() default cap: ${endless.calls.length} requests, ${endlessJobs.length} jobs, warnings ${JSON.stringify(endlessErrors)}`);
  }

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

  // A response that is not the documented envelope must not read as an empty
  // board (ADDING_A_PROVIDER.md, "Defensive parsing").
  const notABoard = [{}, null, '', { error: 'Service unavailable' }, { Data: null }, { Data: {} }, { Data: { Count: 5, Posts: null } }, { Data: { Count: 1, Posts: {} } }];
  const accepted = notABoard.filter((body) => {
    try { parseTencentResponse(body, '腾讯'); return true; } catch (e) { return !/^tencent: unexpected response/.test(e.message); }
  });
  if (accepted.length === 0) pass('parseTencentResponse() throws on a response that is not a board');
  else fail(`parseTencentResponse() did not throw for ${JSON.stringify(accepted)}`);

  // A null Posts is an empty board only beside a zero Count, number or
  // string. Number(null) and Number('') are 0 too, so those must still throw.
  let textZero;
  try { textZero = parseTencentResponse({ Data: { Count: '0', Posts: null } }, '腾讯'); } catch (e) { textZero = e.message; }
  if (textZero?.jobs?.length === 0 && textZero.total === 0) pass('parseTencentResponse() reads a text "0" count as an empty board');
  else fail(`parseTencentResponse() on a text "0" count: ${JSON.stringify(textZero)}`);

  const notZero = [1, '5', null, '', false, undefined].filter((count) => {
    try { parseTencentResponse({ Data: { Count: count, Posts: null } }, '腾讯'); return true; } catch (e) { return !/^tencent: unexpected response/.test(e.message); }
  });
  if (notZero.length === 0) pass('parseTencentResponse() throws on a null Posts without a zero count');
  else fail(`parseTencentResponse() read a null Posts as empty for counts ${notZero.map((c) => JSON.stringify(c) ?? 'undefined').join(', ')}`);

  let badFirst;
  try {
    await tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'] }, mkCtx(() => ({})).ctx);
  } catch (e) { badFirst = e.message; }
  if (/^tencent: unexpected response/.test(badFirst || '')) pass('tencent.fetch() fails the board when the first response is not a board');
  else fail(`tencent.fetch() on {}: ${badFirst ?? 'returned a list'}`);

  const badLater = mkCtx((keyword) => (keyword === 'AI' ? { Code: 200, Data: { Count: 1, Posts: [mkPost(77, '保留岗位')] } } : {}));
  const { result: keptJobs } = await captureConsoleErrors(() =>
    tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI', '大模型'] }, badLater.ctx));
  if (keptJobs.length === 1 && keptJobs.truncated?.reason === 'unrecognised-page') pass('tencent.fetch() keeps earlier jobs and marks the board partial on a later bad response');
  else fail(`tencent.fetch() later bad response: ${keptJobs.length} jobs, truncated=${JSON.stringify(keptJobs.truncated)}`);

  let asked = 0;
  const oddThenGood = mkCtx(() => (++asked === 1 ? { code: 429, message: 'too many requests' } : { Code: 200, Data: { Count: 1, Posts: [mkPost(5, '重试岗位')] } }));
  const retriedJobs = await tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'] }, oddThenGood.ctx);
  if (retriedJobs.length === 1 && oddThenGood.calls.length === 2 && oddThenGood.sleeps[0] > 0) {
    pass('tencent.fetch() backs off and retries a response that is not a board before failing');
  } else {
    fail(`tencent.fetch() retry on a bad response: ${retriedJobs.length} jobs, ${oddThenGood.calls.length} requests`);
  }

  // A challenge or rate-limit page in HTML never parses: ctx.fetchJson throws,
  // so it counts as a fetch error, not as a changed board.
  const htmlLater = mkCtx((keyword) => {
    if (keyword !== 'AI') throw new SyntaxError('Unexpected token < in JSON');
    return { Code: 200, Data: { Count: 1, Posts: [mkPost(88, '保留岗位')] } };
  });
  const { result: htmlKept } = await captureConsoleErrors(() =>
    tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI', '大模型'] }, htmlLater.ctx));
  if (htmlKept.length === 1 && htmlKept.truncated?.reason === 'fetch-error') pass('tencent.fetch() marks a later HTML body as a fetch error');
  else fail(`tencent.fetch() later HTML body: ${htmlKept.length} jobs, truncated=${JSON.stringify(htmlKept.truncated)}`);

  let htmlFirst;
  try {
    await tencent.fetch({ name: '腾讯', careers_url: TENCENT_URL, keywords: ['AI'] }, mkCtx(() => { throw new SyntaxError('Unexpected token < in JSON'); }).ctx);
  } catch (e) { htmlFirst = e.name; }
  if (htmlFirst === 'SyntaxError') pass('tencent.fetch() fails the board when the first response is HTML');
  else fail(`tencent.fetch() on a first HTML body: ${htmlFirst ?? 'returned a list'}`);
} catch (e) {
  fail(`tencent provider tests crashed: ${e.message}`);
}

