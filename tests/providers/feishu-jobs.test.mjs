// tests/providers/feishu-jobs.test.mjs — Feishu Jobs (飞书招聘) careers
// provider. Covers the dedicated host and a fictional shared-platform tenant,
// the UA header this provider always sends, and the
// parse/fetch behaviors shared with the other China-market providers.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — feishu-jobs (Feishu Jobs / ATSX search/job/posts JSON API)');
try {
  const modUrl = pathToFileURL(join(ROOT, 'providers/feishu-jobs.mjs')).href;
  const feishu = (await import(modUrl)).default;
  const { parseFeishuJobsResponse } = await import(modUrl);
  const { MACOS_BROWSER_LIKE_USER_AGENT } = await import(
    pathToFileURL(join(ROOT, 'providers/_http.mjs')).href
  );

  if (feishu.id === 'feishu-jobs') pass('feishu-jobs.id is "feishu-jobs"');
  else fail(`feishu-jobs.id is ${JSON.stringify(feishu.id)}`);

  const bd = feishu.detect({ name: 'Example Dedicated Host', careers_url: 'https://jobs.bytedance.com' });
  if (bd && bd.url === 'https://jobs.bytedance.com') {
    pass('feishu-jobs.detect() claims jobs.bytedance.com');
  } else {
    fail(`feishu-jobs.detect() on jobs.bytedance.com returned ${JSON.stringify(bd)}`);
  }

  const tenant = feishu.detect({ name: 'Example Labs', careers_url: 'https://example-labs.jobs.feishu.cn' });
  if (tenant && tenant.url === 'https://example-labs.jobs.feishu.cn') {
    pass('feishu-jobs.detect() claims any *.jobs.feishu.cn tenant subdomain');
  } else {
    fail(`feishu-jobs.detect() on a shared-platform tenant returned ${JSON.stringify(tenant)}`);
  }

  if (feishu.detect({ name: 'X', careers_url: 'https://example.com/careers' }) === null) {
    pass('feishu-jobs.detect() returns null for unrelated URLs');
  } else {
    fail('feishu-jobs.detect() should return null for unrelated URLs');
  }

  if (feishu.detect({ name: 'X', careers_url: 'https://evil.example/jobs.feishu.cn' }) === null) {
    pass('feishu-jobs.detect() rejects path-spoofed hosts');
  } else {
    fail('feishu-jobs.detect() should reject path-spoofed hosts');
  }

  if (feishu.detect({ name: 'X', careers_url: 'http://jobs.bytedance.com' }) === null) {
    pass('feishu-jobs.detect() is HTTPS-only');
  } else {
    fail('feishu-jobs.detect() should reject http:// URLs');
  }

  if (feishu.detect({ name: 'X', careers_url: 12345 }) === null) {
    pass('feishu-jobs.detect() returns null for a non-string careers_url');
  } else {
    fail('feishu-jobs.detect() should return null for a non-string careers_url');
  }

  if (feishu.detect({ name: 'X', careers_url: 'not a url' }) === null) {
    pass('feishu-jobs.detect() returns null for a malformed URL string');
  } else {
    fail('feishu-jobs.detect() should return null for a malformed URL string');
  }

  // parseFeishuJobsResponse
  const sample = {
    code: 0,
    data: {
      count: 192,
      job_post_list: [
        {
          id: '7669788190274914586',
          title: '国内增长投放专家',
          description: '负责AI产品增长。',
          requirement: '3年以上经验。',
          job_category: { name: '广告投放' },
          recruit_type: { name: '全职' },
          publish_time: 1785762382342,
          city_list: [{ name: '上海' }, { name: '北京' }],
        },
        { id: '2', title: '无城市岗位', description: 'd', requirement: 'r' },
        { id: '3' },       // no title — dropped
        { title: '无ID岗位' }, // no id — dropped
      ],
    },
  };
  const { jobs, total } = parseFeishuJobsResponse(sample, 'Example Labs', 'https://example-labs.jobs.feishu.cn');

  if (total === 192) pass('parseFeishuJobsResponse() reads data.count as total');
  else fail(`parseFeishuJobsResponse() total = ${total}`);

  if (jobs.length === 2) pass('parseFeishuJobsResponse() keeps titled+ID posts, drops incomplete ones');
  else fail(`parseFeishuJobsResponse() returned ${jobs.length} jobs, expected 2`);

  const j1 = jobs[0];
  if (j1 && j1.url === 'https://example-labs.jobs.feishu.cn/index/position/7669788190274914586/detail' && j1.location === '上海/北京') {
    pass('parseFeishuJobsResponse() builds the shared-tenant detail URL and joins city_list');
  } else {
    fail(`parseFeishuJobsResponse() job[0] = ${JSON.stringify(j1)}`);
  }

  const byteDanceJob = parseFeishuJobsResponse(sample, 'Example Dedicated Host', 'https://jobs.bytedance.com').jobs[0];
  if (byteDanceJob?.url === 'https://jobs.bytedance.com/experienced/position/7669788190274914586/detail') {
    pass('parseFeishuJobsResponse() builds the ByteDance experienced-hire detail URL');
  } else {
    fail(`parseFeishuJobsResponse() ByteDance URL = ${JSON.stringify(byteDanceJob?.url)}`);
  }

  if (j1 && j1.description.includes('类别: 广告投放') && j1.description.includes('类型: 全职')
      && j1.description.includes('负责AI产品增长。') && j1.description.includes('3年以上经验。')) {
    pass('parseFeishuJobsResponse() packs category/recruit_type/description/requirement into description');
  } else {
    fail(`parseFeishuJobsResponse() description = ${JSON.stringify(j1 && j1.description)}`);
  }

  if (j1 && j1.postedAt === 1785762382342) {
    pass('parseFeishuJobsResponse() reads publish_time as postedAt');
  } else {
    fail(`parseFeishuJobsResponse() postedAt = ${j1 && j1.postedAt}`);
  }

  const j2 = jobs[1];
  if (j2 && j2.location === '') {
    pass('parseFeishuJobsResponse() handles a missing city_list as empty location');
  } else {
    fail(`parseFeishuJobsResponse() job[1].location = ${JSON.stringify(j2 && j2.location)}`);
  }

  const empty = parseFeishuJobsResponse({ code: 0, data: { count: 0, job_post_list: null } }, 'X', 'https://x.jobs.feishu.cn');
  if (empty.jobs.length === 0 && empty.total === 0) {
    pass('parseFeishuJobsResponse() handles a missing job_post_list array');
  } else {
    fail(`parseFeishuJobsResponse() empty payload → ${JSON.stringify(empty)}`);
  }

  // fetch() — UA/Referer header, pagination, cross-keyword dedup, page caps (mocked ctx)
  const TENANT_URL = 'https://example-labs.jobs.feishu.cn';
  const mkJob = (id, title) => ({ id, title, city_list: [{ name: '北京' }] });
  const mkCtx = (impl) => {
    const calls = [];
    const sleeps = [];
    return {
      calls,
      sleeps,
      ctx: {
        sleep: async (ms) => { sleeps.push(ms); },
        fetchJson: async (_url, opts) => {
          const body = JSON.parse(opts.body);
          const call = {
            keyword: body.keyword,
            offset: body.offset,
            limit: body.limit,
            headers: opts.headers,
            redirect: opts.redirect,
          };
          calls.push(call);
          return impl(call, calls.length);
        },
      },
    };
  };

  const paged = mkCtx(({ offset }) => ({
    code: 0,
    data: {
      count: 150,
      job_post_list: offset === 0
        ? Array.from({ length: 100 }, (_, i) => mkJob(String(1000 + i), `岗位A${i}`))
        : Array.from({ length: 50 }, (_, i) => mkJob(String(2000 + i), `岗位B${i}`)),
    },
  }));
  const pagedJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI'] }, paged.ctx);
  if (JSON.stringify(pagedJobs.queryScope) === JSON.stringify({ config: 'keywords', queries: ['AI'] })) {
    pass('feishu-jobs.fetch() reports a board read through keywords only (1 keyword) as keyword-scoped (#7315)');
  } else {
    fail(`feishu-jobs.fetch() keywords ['AI']: queryScope = ${JSON.stringify(pagedJobs.queryScope)}`);
  }
  if (pagedJobs.length === 150 && paged.calls.length === 2) {
    pass('feishu-jobs.fetch() paginates via offset until count is exhausted (150 posts → 2 requests)');
  } else {
    fail(`feishu-jobs.fetch() pagination: ${pagedJobs.length} jobs, ${paged.calls.length} requests`);
  }

  if (paged.calls[0].offset === 0 && paged.calls[1].offset === 100) {
    pass('feishu-jobs.fetch() advances offset by page size (100) across pages');
  } else {
    fail(`feishu-jobs.fetch() offsets = ${JSON.stringify(paged.calls.map(c => c.offset))}`);
  }

  if (paged.sleeps.length === 1 && paged.sleeps[0] > 0) {
    pass('feishu-jobs.fetch() paces follow-up requests via ctx.sleep (no delay before the first request)');
  } else {
    fail(`feishu-jobs.fetch() ctx.sleep calls: ${JSON.stringify(paged.sleeps)}`);
  }

  const inventoryCount = 2101;
  const deepInventory = mkCtx(({ offset }) => ({
    code: 0,
    data: {
      count: inventoryCount,
      job_post_list: Array.from(
        { length: Math.max(0, Math.min(100, inventoryCount - offset)) },
        (_, i) => mkJob(String(10_000 + offset + i), `全量岗位${offset + i}`),
      ),
    },
  }));
  const deepInventoryJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL }, deepInventory.ctx);
  if (deepInventoryJobs.queryScope === undefined) {
    pass('feishu-jobs.fetch() leaves a whole-board read (no keywords) unscoped');
  } else {
    fail(`feishu-jobs.fetch() no keywords: queryScope = ${JSON.stringify(deepInventoryJobs.queryScope)}`);
  }
  if (deepInventoryJobs.length === inventoryCount && deepInventory.calls.length === 22) {
    pass('feishu-jobs.fetch() default budget covers inventories larger than the old 20-page ceiling');
  } else {
    fail(`feishu-jobs.fetch() default inventory coverage: ${deepInventoryJobs.length} jobs, ${deepInventory.calls.length} requests`);
  }

  // Pagination ends only on proof of the board's end (providers/_paginate.mjs):
  // the old code stopped at DEFAULT_MAX_PAGES = 200 pages (20,000 postings).
  {
    const BIG = 65000; // 650 pages: 3.25x the old 200-page default
    const big = mkCtx(({ offset }) => ({
      code: 0,
      data: { count: BIG, job_post_list: Array.from({ length: Math.max(0, Math.min(100, BIG - offset)) }, (_, i) => mkJob(String(100_000 + offset + i), `大岗位${offset + i}`)) },
    }));
    const lines = [];
    const before = console.error;
    console.error = (...args) => lines.push(args.join(' '));
    let bigJobs = [];
    try {
      bigJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL }, big.ctx);
    } finally {
      console.error = before;
    }
    // 650 full pages, then one empty request past the exact-multiple count.
    if (bigJobs.length === BIG && new Set(bigJobs.map((j) => j.url)).size === BIG && big.calls.length === 651 && bigJobs.truncated === undefined && lines.length === 0) {
      pass('feishu-jobs.fetch() reads a 65,000-posting board whole (old cap 200 pages), unmarked');
    } else {
      fail(`feishu-jobs.fetch() big board: ${bigJobs.length} jobs, ${big.calls.length} requests, truncated = ${JSON.stringify(bigJobs.truncated)}, lines = ${JSON.stringify(lines)}`);
    }
    const probe = mkCtx(({ offset }) => ({
      code: 0,
      data: { count: BIG, job_post_list: Array.from({ length: 100 }, (_, i) => mkJob(String(100_000 + offset + i), `大岗位${offset + i}`)) },
    }));
    const probeJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL }, { ...probe.ctx, maxPages: 1 });
    if (probe.calls.length === 1 && probeJobs.length === 100 && probeJobs.truncated === undefined) pass('feishu-jobs.fetch() reads one page of a big board under a ctx.maxPages: 1 probe, unmarked');
    else fail(`feishu-jobs.fetch() big-board probe: ${probe.calls.length} requests, truncated = ${JSON.stringify(probeJobs.truncated)}`);
  }

  const h = paged.calls[0].headers || {};
  if (h['user-agent'] === MACOS_BROWSER_LIKE_USER_AGENT && h.referer === `${TENANT_URL}/`) {
    pass('feishu-jobs.fetch() uses the shared macOS browser UA + a same-origin Referer');
  } else {
    fail(`feishu-jobs.fetch() headers = ${JSON.stringify(h)}`);
  }

  if (paged.calls.every((call) => call.redirect === 'error')) {
    pass('feishu-jobs.fetch() refuses redirects on every request');
  } else {
    fail(`feishu-jobs.fetch() redirect policy = ${JSON.stringify(paged.calls.map(call => call.redirect))}`);
  }

  const overlap = mkCtx(() => ({
    code: 0,
    data: { count: 1, job_post_list: [mkJob('42', '重复岗位')] },
  }));
  const overlapJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI', '大模型'] }, overlap.ctx);
  if (JSON.stringify(overlapJobs.queryScope) === JSON.stringify({ config: 'keywords', queries: ['AI', '大模型'] })) {
    pass('feishu-jobs.fetch() reports a board read through keywords only (2 keywords) as keyword-scoped (#7315)');
  } else {
    fail(`feishu-jobs.fetch() keywords ['AI', '大模型']: queryScope = ${JSON.stringify(overlapJobs.queryScope)}`);
  }
  if (overlapJobs.length === 1 && overlap.calls.length === 2 && overlap.sleeps.length === 1) {
    pass('feishu-jobs.fetch() dedupes across keywords and paces the keyword switch');
  } else {
    fail(`feishu-jobs.fetch() cross-keyword: ${overlapJobs.length} jobs, ${overlap.calls.length} requests, sleeps ${JSON.stringify(overlap.sleeps)}`);
  }

  const capped = mkCtx(() => ({
    code: 0,
    data: { count: 500, job_post_list: Array.from({ length: 100 }, (_, i) => mkJob(String(5000 + i), `岗位E${i}`)) },
  }));
  const capWarnings = [];
  let cappedJobs = [];
  const originalConsoleError = console.error;
  console.error = (...args) => capWarnings.push(args.join(' '));
  try {
    cappedJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI'], max_pages: 1 }, capped.ctx);
  } finally {
    console.error = originalConsoleError;
  }
  if (capped.calls.length === 1) {
    pass('feishu-jobs.fetch() honors entry.max_pages');
  } else {
    fail(`feishu-jobs.fetch() entry.max_pages=1 made ${capped.calls.length} requests`);
  }
  if (capWarnings.length === 1 && capWarnings[0].includes('Example Labs partly read (entry-limit, 100 of 500)')) {
    pass('feishu-jobs.fetch() warns that entry max_pages sampled a known inventory (entry-limit)');
  } else {
    fail(`feishu-jobs.fetch() truncation warnings = ${JSON.stringify(capWarnings)}`);
  }
  // The sample is also marked, so scan.mjs logs the board partial, not reachable.
  if (cappedJobs.truncated?.reason === 'entry-limit' && cappedJobs.truncated.fetched === 100) {
    pass('feishu-jobs.fetch() marks the board entry-limit when max_pages samples it');
  } else {
    fail(`feishu-jobs.fetch() max_pages cut: truncated = ${JSON.stringify(cappedJobs.truncated)}`);
  }
  // An empty page ends the board even when the planned walk reaches max_pages:
  // no cap warning, no mark.
  const exhaustedAtCap = mkCtx(({ offset }) => ({
    code: 0,
    data: { count: 500, job_post_list: offset === 0 ? Array.from({ length: 100 }, (_, i) => mkJob(String(9000 + i), `岗位S${i}`)) : [] },
  }));
  const exhaustedWarnings = [];
  let exhaustedJobs = [];
  const beforeExhausted = console.error;
  console.error = (...args) => exhaustedWarnings.push(args.join(' '));
  try {
    exhaustedJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI'], max_pages: 2 }, exhaustedAtCap.ctx);
  } finally {
    console.error = beforeExhausted;
  }
  if (exhaustedJobs.length === 100 && exhaustedJobs.truncated === undefined && !exhaustedWarnings.some((line) => line.includes('truncated at'))) {
    pass('feishu-jobs.fetch() treats an empty page at max_pages as the end of the board: no warning, no mark');
  } else {
    fail(`feishu-jobs.fetch() empty page at max_pages: ${exhaustedJobs.length} jobs, truncated = ${JSON.stringify(exhaustedJobs.truncated)}, warnings = ${JSON.stringify(exhaustedWarnings)}`);
  }
  // With no count, full pages are read up to an entry max_pages and the cut is
  // a reported sample (entry-limit); a short page ends the keyword, unmarked.
  const noCountRun = async (rowsFor, max_pages) => {
    const ctx = mkCtx(({ offset }) => ({ code: 0, data: { job_post_list: Array.from({ length: rowsFor(offset / 100 + 1) }, (_, i) => mkJob(String(9500 + offset + i), `岗位N${offset + i}`)) } }));
    const lines = [];
    const before = console.error;
    console.error = (...args) => lines.push(args.join(' '));
    try {
      const jobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI'], max_pages }, ctx.ctx);
      return { jobs, lines, calls: ctx.calls.length };
    } finally {
      console.error = before;
    }
  };
  const noCountFull = await noCountRun(() => 100, 2);
  if (noCountFull.calls === 2 && noCountFull.jobs.length === 200 && noCountFull.jobs.truncated?.reason === 'entry-limit' && noCountFull.lines.some((l) => l.includes('partly read (entry-limit, 200 read)'))) {
    pass('feishu-jobs.fetch() reads full pages up to max_pages without a count and marks the cut entry-limit');
  } else {
    fail(`feishu-jobs.fetch() no count, full pages: ${noCountFull.calls} requests, ${noCountFull.jobs.length} jobs, truncated = ${JSON.stringify(noCountFull.jobs.truncated)}, warnings = ${JSON.stringify(noCountFull.lines)}`);
  }
  const noCountShort = await noCountRun((page) => (page === 1 ? 40 : 100), 3);
  if (noCountShort.calls === 1 && noCountShort.jobs.length === 40 && noCountShort.jobs.truncated === undefined && noCountShort.lines.length === 0) {
    pass('feishu-jobs.fetch() ends a keyword on a short first page without a count, unmarked');
  } else {
    fail(`feishu-jobs.fetch() no count, short page: ${noCountShort.calls} requests, ${noCountShort.jobs.length} jobs, truncated = ${JSON.stringify(noCountShort.jobs.truncated)}`);
  }

  const probe = mkCtx(() => ({
    code: 0,
    data: { count: 500, job_post_list: Array.from({ length: 100 }, (_, i) => mkJob(String(6000 + i), `岗位F${i}`)) },
  }));
  probe.ctx.maxPages = 1;
  const probeJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL }, probe.ctx);
  if (probe.calls.length === 1 && !probe.calls[0].keyword && probeJobs.length === 100) {
    pass('feishu-jobs.fetch() honors the ctx.maxPages probe hint and defaults to a whole-board (no keyword) query');
  } else {
    fail(`feishu-jobs.fetch() ctx.maxPages=1: ${probe.calls.length} requests, keyword=${JSON.stringify(probe.calls[0] && probe.calls[0].keyword)}`);
  }
  if (probeJobs.truncated === undefined) pass('feishu-jobs.fetch() leaves the ctx.maxPages probe unmarked');
  else fail(`feishu-jobs.fetch() probe was marked: ${JSON.stringify(probeJobs.truncated)}`);

  const fractionalEntryLimit = mkCtx(() => ({
    code: 0,
    data: { count: 1, job_post_list: [mkJob('7001', '默认页数岗位')] },
  }));
  const fractionalEntryJobs = await feishu.fetch(
    { name: 'Example Labs', careers_url: TENANT_URL, max_pages: 0.5 },
    fractionalEntryLimit.ctx,
  );
  if (fractionalEntryLimit.calls.length === 1 && fractionalEntryJobs.length === 1) {
    pass('feishu-jobs.fetch() ignores a fractional entry.max_pages instead of making zero requests');
  } else {
    fail(`feishu-jobs.fetch() max_pages=0.5: ${fractionalEntryLimit.calls.length} requests, ${fractionalEntryJobs.length} jobs`);
  }

  const fractionalProbeLimit = mkCtx(() => ({
    code: 0,
    data: { count: 1, job_post_list: [mkJob('7002', '探测页数岗位')] },
  }));
  fractionalProbeLimit.ctx.maxPages = 0.5;
  const fractionalProbeJobs = await feishu.fetch(
    { name: 'Example Labs', careers_url: TENANT_URL },
    fractionalProbeLimit.ctx,
  );
  if (fractionalProbeLimit.calls.length === 1 && fractionalProbeJobs.length === 1) {
    pass('feishu-jobs.fetch() ignores a fractional ctx.maxPages instead of making zero requests');
  } else {
    fail(`feishu-jobs.fetch() ctx.maxPages=0.5: ${fractionalProbeLimit.calls.length} requests, ${fractionalProbeJobs.length} jobs`);
  }

  const malformedFirstPage = mkCtx(({ offset }) => ({
    code: 0,
    data: {
      count: 101,
      job_post_list: offset === 0
        ? Array.from({ length: 100 }, (_, i) => ({ id: String(8000 + i) }))
        : [mkJob('8100', '后续有效岗位')],
    },
  }));
  const jobsAfterMalformedPage = await feishu.fetch(
    { name: 'Example Labs', careers_url: TENANT_URL },
    malformedFirstPage.ctx,
  );
  if (malformedFirstPage.calls.length === 2
      && jobsAfterMalformedPage.length === 1
      && jobsAfterMalformedPage[0].title === '后续有效岗位') {
    pass('feishu-jobs.fetch() continues after a source page whose records are all filtered out');
  } else {
    fail(`feishu-jobs.fetch() stopped after filtered records: ${malformedFirstPage.calls.length} requests, ${JSON.stringify(jobsAfterMalformedPage)}`);
  }

  const emptyThenFail = mkCtx(({ keyword }) => {
    if (keyword === '失败关键词') throw new Error('HTTP 503');
    return { code: 0, data: { count: 0, job_post_list: [] } };
  });
  let emptyThenFailThrew = false;
  try {
    await feishu.fetch(
      { name: 'Example Labs', careers_url: TENANT_URL, keywords: ['空关键词', '失败关键词'] },
      emptyThenFail.ctx,
    );
  } catch {
    emptyThenFailThrew = true;
  }
  if (emptyThenFailThrew && emptyThenFail.calls.length === 2) {
    pass('feishu-jobs.fetch() throws when a later keyword fails before any job is collected');
  } else {
    fail(`feishu-jobs.fetch() swallowed a failure with no partial jobs (threw=${emptyThenFailThrew}, calls=${emptyThenFail.calls.length})`);
  }

  const blip = mkCtx(({ keyword }) => {
    if (keyword === '大模型') throw new Error('HTTP 503');
    return { code: 0, data: { count: 1, job_post_list: [mkJob('7', '幸存岗位')] } };
  });
  const blipJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI', '大模型'] }, blip.ctx);
  // The scope names the keywords the run reached, not the ones a failure kept it from:
  // the blank (whole-board) query after the failure was never sent.
  const reached = mkCtx(({ keyword }) => {
    if (keyword === '大模型') throw new Error('HTTP 503');
    return { code: 0, data: { count: 1, job_post_list: [mkJob('7', '幸存岗位')] } };
  });
  const reachedJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI', '大模型', 'Agent', ''] }, reached.ctx);
  if (reachedJobs.truncated?.reason === 'fetch-error'
      && JSON.stringify(reachedJobs.queryScope) === JSON.stringify({ config: 'keywords', queries: ['AI', '大模型'] })) {
    pass('feishu-jobs.fetch() scopes a partly read board to the keywords it reached');
  } else {
    fail(`feishu-jobs.fetch() partial scope: truncated = ${JSON.stringify(reachedJobs.truncated)}, queryScope = ${JSON.stringify(reachedJobs.queryScope)}`);
  }
  if (blipJobs.length === 1 && blipJobs[0].title === '幸存岗位') {
    pass('feishu-jobs.fetch() keeps already-collected jobs when a later request fails');
  } else {
    fail(`feishu-jobs.fetch() partial results on failure: ${JSON.stringify(blipJobs.map(j => j.title))}`);
  }

  // Read only in part, so the result says so: scan.mjs logs the board partial
  // instead of reachable (ADDING_A_PROVIDER.md, lib/board-truncation.mjs).
  if (blipJobs.truncated?.reason === 'fetch-error' && blipJobs.truncated.fetched === 1) {
    pass('feishu-jobs.fetch() marks the board partial when a later request fails');
  } else {
    fail(`feishu-jobs.fetch() a later request fails: truncated = ${JSON.stringify(blipJobs.truncated)}`);
  }

  const whole = mkCtx(() => ({ code: 0, data: { count: 1, job_post_list: [mkJob('9', '全读岗位')] } }));
  const wholeJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI', '大模型'] }, whole.ctx);
  if (wholeJobs.length === 1 && wholeJobs.truncated === undefined) {
    pass('feishu-jobs.fetch() leaves the board unmarked when every request answers');
  } else {
    fail(`feishu-jobs.fetch() whole board: ${wholeJobs.length} jobs, truncated = ${JSON.stringify(wholeJobs.truncated)}`);
  }

  const softFail = mkCtx(({ keyword }) => (keyword === '大模型'
    ? { code: 1, message: 'rate limited' }
    : { code: 0, data: { count: 1, job_post_list: [mkJob('8', '幸存岗位2')] } }));
  const softFailJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI', '大模型'] }, softFail.ctx);
  if (softFailJobs.length === 1 && softFailJobs[0].title === '幸存岗位2') {
    pass('feishu-jobs.fetch() treats an in-band code!=0 as a blip once jobs are collected');
  } else {
    fail(`feishu-jobs.fetch() code!=0 blip: ${JSON.stringify(softFailJobs.map(j => j.title))}`);
  }

  // Read only in part, so the result says so: scan.mjs logs the board partial
  // instead of reachable (ADDING_A_PROVIDER.md, lib/board-truncation.mjs).
  if (softFailJobs.truncated?.reason === 'fetch-error' && softFailJobs.truncated.fetched === 1) {
    pass('feishu-jobs.fetch() marks the board partial when a later request answers code!=0');
  } else {
    fail(`feishu-jobs.fetch() a later request answers code!=0: truncated = ${JSON.stringify(softFailJobs.truncated)}`);
  }

  const untrusted = mkCtx(() => ({ code: 0, data: { count: 0, job_post_list: [] } }));
  let untrustedThrew = false;
  try {
    await feishu.fetch({ name: 'X', careers_url: 'https://127.0.0.1/internal', provider: 'feishu-jobs' }, untrusted.ctx);
  } catch { untrustedThrew = true; }
  if (untrustedThrew && untrusted.calls.length === 0) {
    pass('feishu-jobs.fetch() rejects an untrusted explicit-provider URL before any request');
  } else {
    fail(`feishu-jobs.fetch() must not request an untrusted explicit-provider URL (threw=${untrustedThrew}, calls=${untrusted.calls.length})`);
  }

  let inFlight = 0;
  let peakInFlight = 0;
  const parallelCalls = [];
  const parallelSleeps = [];
  const parallelJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI'] }, {
    sleep: async (ms) => { parallelSleeps.push(ms); },
    fetchJson: async (_url, opts) => {
      const { offset } = JSON.parse(opts.body);
      parallelCalls.push(offset);
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return {
        code: 0,
        data: {
          count: 950,
          job_post_list: Array.from({ length: Math.min(100, 950 - offset) }, (_, i) => mkJob(String(20_000 + offset + i), `并行岗位${offset + i}`)),
        },
      };
    },
  });
  // The walker pauses once before each batch of four (the same wall-clock wait
  // as each of the four pausing together): batches 2-5, 6-9, 10 = 3 pauses.
  if (parallelJobs.length === 950 && parallelCalls.length === 10 && peakInFlight === 4 && parallelSleeps.length === 3) {
    pass('feishu-jobs.fetch() fetches the pages after the first four at a time, pausing before each batch');
  } else {
    fail(`feishu-jobs.fetch() parallel pages: ${parallelJobs.length} jobs, ${parallelCalls.length} requests, peak ${peakInFlight} in flight, ${parallelSleeps.length} sleeps`);
  }
  if (parallelJobs[0].title === '并行岗位0' && parallelJobs[949].title === '并行岗位949') {
    pass('feishu-jobs.fetch() keeps board order when pages arrive in parallel');
  } else {
    fail(`feishu-jobs.fetch() parallel order: first=${parallelJobs[0]?.title} last=${parallelJobs[949]?.title}`);
  }

  const midBatchFail = mkCtx(({ offset }) => {
    if (offset === 300) throw new Error('HTTP 503');
    return { code: 0, data: { count: 600, job_post_list: Array.from({ length: 100 }, (_, i) => mkJob(String(30_000 + offset + i), `批次岗位${offset + i}`)) } };
  });
  const midBatchWarnings = [];
  const consoleErrorBeforeMidBatch = console.error;
  console.error = (...args) => midBatchWarnings.push(args.join(' '));
  let midBatchJobs;
  try {
    midBatchJobs = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI'] }, midBatchFail.ctx);
  } finally {
    console.error = consoleErrorBeforeMidBatch;
  }
  // Page 4 (offset 300) fails; pages 2, 3 and the already-fetched page 5 of the
  // same batch are kept (providers/_paginate.mjs), and the board is reported partial.
  if (midBatchJobs.length === 400 && midBatchWarnings.some((line) => line.includes('page 4 failed')) && midBatchJobs.truncated?.reason === 'fetch-error') {
    pass('feishu-jobs.fetch() keeps every already-fetched page of a batch with a failed one, and reports it partial');
  } else {
    fail(`feishu-jobs.fetch() mid-batch failure: ${midBatchJobs.length} jobs, warnings ${JSON.stringify(midBatchWarnings)}`);
  }

  let firstFailThrew = false;
  const dead = mkCtx(() => { throw new Error('HTTP 500'); });
  try {
    await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI'] }, dead.ctx);
  } catch { firstFailThrew = true; }
  if (firstFailThrew) {
    pass('feishu-jobs.fetch() still throws when the very first request fails (dead board reads as failure)');
  } else {
    fail('feishu-jobs.fetch() swallowed a first-request failure');
  }
  {
    // Contract (providers/_paginate.mjs): progress on raw rows; probes and
    // empty-handed failures propagate.
    const post = (opts) => JSON.parse(opts.body);
    const idless = Array.from({ length: 100 }, (_, i) => ({ title: `无ID ${i}`, extra: i }));
    let reqs = 0;
    const jobsA = await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI'] }, {
      sleep: async () => {},
      fetchJson: async (_u, opts) => { reqs++; return post(opts).offset === 0 ? { code: 0, data: { count: 0, job_post_list: idless } } : { code: 0, data: { count: 0, job_post_list: [mkJob('9001', '有效岗位')] } }; },
    });
    if (reqs === 2 && jobsA.length === 1) pass('feishu-jobs.fetch() reads on past a full page of id-less rows (not an empty page)');
    else fail(`feishu-jobs id-less full page: ${reqs} requests, ${jobsA.length} jobs`);

    const ProbeStop = class extends Error {};
    let probeErr;
    try {
      await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI', 'ML'] }, {
        maxPages: 1, sleep: async () => {},
        fetchJson: async (_u, opts) => { if (post(opts).keyword === 'ML') throw new ProbeStop('budget'); return { code: 0, data: { count: 1, job_post_list: [mkJob('9100', '岗位')] } }; },
      });
    } catch (e) { probeErr = e; }
    if (probeErr instanceof ProbeStop) pass('feishu-jobs.fetch() propagates a probe rejection on a later keyword unwrapped');
    else fail(`feishu-jobs probe later keyword: ${probeErr}`);

    let emptyErr;
    const quietErr = console.error; console.error = () => {};
    try {
      await feishu.fetch({ name: 'Example Labs', careers_url: TENANT_URL, keywords: ['AI'] }, {
        sleep: async () => {},
        fetchJson: async (_u, opts) => { if (post(opts).offset > 0) throw Object.assign(new Error('HTTP 400'), { status: 400 }); return { code: 0, data: { count: 0, job_post_list: Array.from({ length: 100 }, (_, i) => ({ id: String(9200 + i), title: '' })) } }; },
      });
    } catch (e) { emptyErr = e; } finally { console.error = quietErr; }
    if (emptyErr && /HTTP 400/.test(emptyErr.message)) pass('feishu-jobs.fetch() rethrows a page failure when no job was read to keep');
    else fail(`feishu-jobs empty-handed failure: ${emptyErr}`);
  }
} catch (e) {
  fail(`feishu-jobs provider tests crashed: ${e.message}`);
}
