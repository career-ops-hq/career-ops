// tests/providers/beisen-zhiye.test.mjs — offline contract tests for the
// Beisen (zhiye.com) ATS provider.
//
// Run:  node --test tests/providers/beisen-zhiye.test.mjs

import assert from 'node:assert/strict';
import test from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const mod = await import(pathToFileURL(join(ROOT, 'providers/beisen-zhiye.mjs')).href);
const { resolveProvider } = await import(pathToFileURL(join(ROOT, 'providers/_registry.mjs')).href);
const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
const { markOfferSeen, isOfferSeen } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
const beisen = mod.default;

const ENTRY = { name: 'Example Co', careers_url: 'https://exampleco.zhiye.com/social' };
const guid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

function listRow(n, extra = {}) {
  return {
    JobAdId: n,
    Id: guid(n),
    CategoryId: '1',
    JobAdName: `Role ${n}`,
    LocNames: ['Shanghai'],
    PostDate: '2026-12-20T00:00:00',
    EndTime: '0001-01-01T00:00:00',
    Duty: `Duties for ${n}`,
    Require: `Requirements for ${n}`,
    ...extra,
  };
}

function ctxWith(answer, extra = {}) {
  const calls = [];
  return {
    calls,
    ctx: {
      sleep: async () => {},
      fetchJson: async (url, opts) => {
        calls.push({ url, opts });
        return answer(url, opts, calls.length);
      },
      ...extra,
    },
  };
}

async function captureErrors(fn) {
  const original = console.error;
  const lines = [];
  console.error = (...args) => { lines.push(args.join(' ')); };
  try {
    return { result: await fn(), lines };
  } finally {
    console.error = original;
  }
}

test('provider id and detect() claim only strict HTTPS {tenant}.zhiye.com hosts', () => {
  assert.equal(beisen.id, 'beisen-zhiye');
  for (const entry of [
    { name: 'X', careers_url: 'https://exampleco.zhiye.com/social' },
    { name: 'X', careers_url: 'https://example-co.zhiye.com:8443/campus/detail?jobAdId=1' },
    { name: 'X', api: 'https://exampleco.zhiye.com/api/Jobad/GetJobAdPageList' },
  ]) {
    const hit = beisen.detect(entry);
    assert.match(hit?.url ?? '', /^https:\/\/[a-z0-9-]+\.zhiye\.com$/);
    assert.equal(hit?.url?.includes(':8443'), false, 'input port must be discarded');
  }

  for (const careers_url of [
    'http://exampleco.zhiye.com/social',
    'https://exampleco.zhiye.com.evil.example/social',
    'https://evilzhiye.com/social',
    'https://a.b.zhiye.com/social',
    'https://zhiye.com/social',
    ['https://u', ':p', '@exampleco.zhiye.com/social'].join(''),
    'https://example.com/social',
    'not a url',
    '',
    null,
    42,
  ]) {
    assert.equal(beisen.detect({ name: 'X', careers_url }), null, String(careers_url));
  }
  assert.equal(beisen.detect({ name: 'X' }), null);
  assert.equal(beisen.detect(null), null);
});

test('the registry routes a zhiye.com entry to beisen-zhiye', () => {
  const routed = resolveProvider(ENTRY, new Map([['beisen-zhiye', beisen]]));
  assert.equal(routed?.provider, beisen);
});

test('host allowlist rejects invalid/foreign domains before any transport call', async () => {
  const { ctx, calls } = ctxWith(() => { throw new Error('must not fetch'); });
  for (const entry of [
    { name: 'X', careers_url: 'https://exampleco.zhiye.com.invalid/social' },
    { name: 'X', careers_url: 'http://exampleco.zhiye.com/social' },
    { name: 'X', careers_url: 'https://a.b.zhiye.com/social' },
    { name: 'X', careers_url: ['https://u', ':p', '@exampleco.zhiye.com/social'].join('') },
    { name: 'X' },
  ]) {
    await assert.rejects(() => beisen.fetch(entry, ctx), /beisen-zhiye: expected an HTTPS tenant on zhiye\.com/);
  }
  assert.equal(calls.length, 0);
});

test('fetch() normalizes fields, filters expired and malformed rows, strips ports, and passes redirect: error', async () => {
  const { ctx, calls } = ctxWith(() => ({
    Code: 200,
    Count: 8,
    Data: [
      {
        JobAdId: 2,
        Id: '84f53e0f-f52e-4e8f-a732-198b0fb9372c',
        CategoryId: '2',
        JobAdName: 'Data Analyst',
        LocNames: ['Shanghai', 'Nanjing', 'Shanghai'],
        PostDate: '2026-12-20T00:00:00',
        EndTime: '3000-02-04',
        Duty: 'Analyze data',
        Require: 'SQL proficiency',
      },
      {
        JobAdId: 'legacy_9',
        JobAdName: 'Legacy Board Role',
        LocNames: 'Beijing,Hangzhou;Beijing',
        PostDate: '0001-01-01T00:00:00',
        EndTime: '0001-01-01T00:00:00',
      },
      { JobAdId: 1, Id: guid(1), JobAdName: 'Expired Role', EndTime: '2001-01-01' },
      { JobAdId: '/bad', JobAdName: 'Bad ID' },
      { JobAdId: 3, Id: guid(3), JobAdName: '   ' },
      {
        JobAdId: 2,
        Id: '84f53e0f-f52e-4e8f-a732-198b0fb9372c',
        CategoryId: '2',
        JobAdName: 'Duplicate URL',
      },
      { JobAdId: ' padded ', JobAdName: 'Padded Legacy ID' },
      null,
    ],
  }));

  const jobs = await beisen.fetch({ name: 'Example Co', careers_url: 'https://exampleco.zhiye.com:8000/social' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://exampleco.zhiye.com/api/Jobad/GetJobAdPageList');
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(calls[0].opts.redirect, 'error');
  assert.deepEqual(JSON.parse(calls[0].opts.body), {
    PageIndex: 0,
    PageSize: 50,
    KeyWords: '',
    SpecialType: 0,
    PortalId: '',
    DisplayFields: ['LocId'],
  });

  assert.equal(jobs.length, 3);
  assert.deepEqual(jobs[0], {
    title: 'Data Analyst',
    url: 'https://exampleco.zhiye.com/campus/detail?jobAdId=84f53e0f-f52e-4e8f-a732-198b0fb9372c',
    company: 'Example Co',
    location: 'Shanghai · Nanjing',
    locations: ['Shanghai', 'Nanjing'],
    postedAt: Date.UTC(2026, 11, 20),
    description: 'Analyze data\n\nSQL proficiency',
    note: 'closes 3000-02-04',
    listingIdentity: { ats_provider: 'beisen-zhiye', board_slug: 'exampleco', posting_id: '2' },
  });
  assert.equal(jobs[1].url, 'https://exampleco.zhiye.com/zpdetail/legacy_9');
  assert.deepEqual(jobs[1].locations, ['Beijing', 'Hangzhou']);
  assert.equal('postedAt' in jobs[1], false, 'year 0001 placeholder date is ignored');
  assert.equal('note' in jobs[1], false, 'year 0001 EndTime emits no closing note');
  assert.deepEqual(jobs[1].listingIdentity, { ats_provider: 'beisen-zhiye', board_slug: 'exampleco', posting_id: 'legacy_9' });
  assert.equal('listingIdentity' in jobs[2], false, 'padded id omits listingIdentity and falls back to URL dedup');
  assert.equal(boardTruncation(jobs), null);
});

test('listingIdentity deduplicates the same posting reached at two distinct URLs', async () => {
  const { ctx } = ctxWith(() => ({
    Code: 200,
    Count: 1,
    Data: [listRow(42, { CategoryId: '1' })],
  }));
  const [socialJob] = await beisen.fetch(ENTRY, ctx);
  const seen = new Set();
  markOfferSeen(socialJob, seen);

  const alternateRow = { ...socialJob, url: 'https://exampleco.zhiye.com/zpdetail/42' };
  const withoutIdentity = { title: socialJob.title, company: socialJob.company, url: alternateRow.url };
  assert.equal(isOfferSeen(alternateRow, seen), true);
  assert.equal(isOfferSeen(withoutIdentity, seen), false, 'URL dedup alone would treat the alternate path as new');
});

test('empty board returns [] and malformed envelopes throw descriptively', async () => {
  assert.deepEqual(await beisen.fetch(ENTRY, ctxWith(() => ({ Code: 200, Count: 0, Data: [] })).ctx), []);
  for (const body of [
    null,
    'oops',
    {},
    { Code: 500, Data: [] },
    { Code: 200, Data: null },
    { Code: 200, Data: {} },
    { results: [] },
  ]) {
    await assert.rejects(
      () => beisen.fetch(ENTRY, ctxWith(() => body).ctx),
      /beisen-zhiye: unexpected response/,
      JSON.stringify(body),
    );
  }
  await assert.rejects(
    () => beisen.fetch(ENTRY, ctxWith(() => ({ results: [] })).ctx),
    /keys=\[results\]/,
  );
});

test('impossible calendar dates are rejected safely without NaN', () => {
  assert.equal(mod.parseBeisenPostedAt('2026-02-30'), undefined);
  assert.equal(mod.parseBeisenPostedAt('0001-01-01T00:00:00'), undefined);
  assert.deepEqual(mod.closingNote('2026-02-30'), {});
});

test('pagination walks 0-based PageIndex with 2100ms spacing, respects page caps, and handles repeated pages', async () => {
  const sleeps = [];
  const pages = [
    Array.from({ length: 50 }, (_, i) => listRow(i + 1)),
    Array.from({ length: 12 }, (_, i) => listRow(51 + i)),
  ];
  const walk = ctxWith(
    (_url, opts) => {
      const idx = JSON.parse(opts.body).PageIndex;
      return { Code: 200, Count: 62, Data: pages[idx] ?? [] };
    },
    { sleep: async (ms) => { sleeps.push(ms); } },
  );
  const full = await beisen.fetch(ENTRY, walk.ctx);
  assert.equal(full.length, 62);
  assert.deepEqual(walk.calls.map((c) => JSON.parse(c.opts.body).PageIndex), [0, 1]);
  assert.deepEqual(sleeps, [2100]);
  assert.equal(boardTruncation(full), null);

  // Page cap stops an endless board and warns to raise max_pages.
  const endless = (_url, opts) => {
    const idx = JSON.parse(opts.body).PageIndex;
    return { Code: 200, Count: 9999, Data: Array.from({ length: 50 }, (_, i) => listRow(idx * 100 + i + 1)) };
  };
  const capRun = ctxWith(endless);
  const { result: cappedJobs, lines: capLines } = await captureErrors(() => beisen.fetch({ ...ENTRY, max_pages: 3 }, capRun.ctx));
  assert.equal(capRun.calls.length, 3);
  assert.equal(cappedJobs.length, 150);
  assert.equal(boardTruncation(cappedJobs)?.reason, 'page-cap');
  assert.ok(capLines.some((line) => /raise max_pages/.test(line)));

  // Hard ceiling clamps excessive max_pages.
  const hardCap = ctxWith(endless);
  await captureErrors(() => beisen.fetch({ ...ENTRY, max_pages: 9999 }, hardCap.ctx));
  assert.equal(hardCap.calls.length, 100);

  // Repeated page breaks out and marks partial.
  const repeated = ctxWith(() => ({ Code: 200, Count: 500, Data: Array.from({ length: 50 }, (_, i) => listRow(i + 1)) }));
  const { result: repJobs } = await captureErrors(() => beisen.fetch(ENTRY, repeated.ctx));
  assert.equal(repeated.calls.length, 2);
  assert.equal(boardTruncation(repJobs)?.reason, 'repeated-page');
});

test('transient failure on a later page retries via fetchJsonWithRetry, keeps earlier pages, and does not blame max_pages', async () => {
  // Recovers on retry when page 2 has one 503 blip.
  let p2Attempts = 0;
  const recovering = ctxWith((_url, opts) => {
    const idx = JSON.parse(opts.body).PageIndex;
    if (idx === 1 && ++p2Attempts === 1) throw Object.assign(new Error('HTTP 503'), { status: 503 });
    return {
      Code: 200,
      Count: 55,
      Data: idx === 0
        ? Array.from({ length: 50 }, (_, i) => listRow(i + 1))
        : Array.from({ length: 5 }, (_, i) => listRow(51 + i)),
    };
  });
  const recovered = await beisen.fetch(ENTRY, recovering.ctx);
  assert.equal(p2Attempts, 2);
  assert.equal(recovered.length, 55);
  assert.equal(boardTruncation(recovered), null);

  // Persistent 429 on page 2 exhausts retry, keeps page 1, marks rate-limited, and never mentions max_pages.
  const limited = ctxWith((_url, opts) => {
    const idx = JSON.parse(opts.body).PageIndex;
    if (idx === 1) throw Object.assign(new Error('HTTP 429'), { status: 429 });
    return { Code: 200, Count: 200, Data: Array.from({ length: 50 }, (_, i) => listRow(i + 1)) };
  });
  const { result: partial, lines } = await captureErrors(() => beisen.fetch(ENTRY, limited.ctx));
  assert.equal(partial.length, 50);
  assert.equal(boardTruncation(partial)?.reason, 'rate-limited');
  assert.equal(lines.some((line) => /raise max_pages/.test(line)), false);

  // First-page failure propagates unwrapped.
  const firstFail = ctxWith(() => { throw Object.assign(new Error('HTTP 404'), { status: 404 }); });
  await assert.rejects(() => beisen.fetch(ENTRY, firstFail.ctx), /HTTP 404/);
});

test('ctx.maxPages health probe makes one list request without DisplayFields, skips detail backfill, and propagates ProbePageBudgetReached unwrapped', async () => {
  const probe = ctxWith(
    () => ({ Code: 200, Count: 200, Data: [listRow(1, { LocNames: [] })] }),
    { maxPages: 1, titleWanted: () => true },
  );
  const jobs = await beisen.fetch(ENTRY, probe.ctx);
  assert.equal(probe.calls.length, 1);
  assert.equal('DisplayFields' in JSON.parse(probe.calls[0].opts.body), false);
  assert.equal(jobs.length, 1);
  assert.equal(boardTruncation(jobs), null, 'probe cap does not mark board truncated');

  class ProbePageBudgetReached extends Error {}
  const sentinel = new ProbePageBudgetReached('budget');
  const budgeted = ctxWith(
    (_url, opts) => {
      if (JSON.parse(opts.body).PageIndex === 1) throw sentinel;
      return { Code: 200, Count: 200, Data: Array.from({ length: 50 }, (_, i) => listRow(i + 1)) };
    },
    { maxPages: 3 },
  );
  await assert.rejects(() => beisen.fetch(ENTRY, budgeted.ctx), (err) => err === sentinel);
});

test('missing-location backfill filters by titleWanted, caps at 30 with 1s spacing, and keeps rows on single detail error', async () => {
  const events = [];
  const { ctx, calls } = ctxWith(
    (url, opts) => {
      if (url.endsWith('/GetJobAdPageList')) {
        return {
          Code: 200,
          Count: 35,
          Data: [
            listRow(0, { JobAdName: 'Data Engineer', LocNames: ['Shenzhen'] }),
            listRow(1, { JobAdName: 'Mechanical Engineer', LocNames: [] }),
            { JobAdId: 2, JobAdName: 'Data Engineer' },
            ...Array.from({ length: 32 }, (_, i) => listRow(i + 3, {
              CategoryId: 2,
              JobAdName: 'Data Engineer',
              LocNames: [],
            })),
          ],
        };
      }
      const detail = new URL(url);
      const id = Number(detail.searchParams.get('jobAdId').slice(-12));
      events.push(id);
      assert.equal(detail.origin, 'https://exampleco.zhiye.com');
      assert.equal(detail.pathname, '/api/JobAd/GetJobAdInfo');
      assert.equal(detail.searchParams.get('category'), '2');
      assert.equal(detail.searchParams.get('displayFields'), '["LocId"]');
      assert.equal(opts.redirect, 'error');
      if (id === 3) throw Object.assign(new Error('HTTP 404'), { status: 404 });
      if (id === 4) return { Code: 200, Data: { Id: guid(999), LocNames: ['Shanghai'] } };
      const LocNames = id === 5 ? ['Xian', 'Xian'] : [];
      return { Code: 200, Data: { Id: guid(id), LocNames } };
    },
    {
      titleWanted: (title) => title.includes('Data'),
      sleep: async (ms) => { events.push(ms); },
    },
  );

  const jobs = await beisen.fetch(ENTRY, ctx);
  assert.deepEqual(events, Array.from({ length: 30 }, (_, i) => [1000, i + 3]).flat());
  assert.equal(calls.filter((c) => c.url.includes('/GetJobAdInfo')).length, 30);
  assert.equal(jobs.length, 35);
  assert.deepEqual(jobs.slice(0, 6).map((j) => j.location), ['Shenzhen', '', '', '', '', 'Xian']);
  assert.deepEqual(jobs[5].locations, ['Xian']);
  assert.ok(jobs.slice(-2).every((j) => !j.location));
});

test('missing-location backfill circuit-breaks on HTTP 401/403/429, API Code 429, and Cloudflare challenge', async () => {
  const cases = [
    ['HTTP 401', () => { throw Object.assign(new Error('HTTP 401'), { status: 401 }); }],
    ['HTTP 403', () => { throw Object.assign(new Error('HTTP 403'), { status: 403 }); }],
    ['HTTP 429', () => { throw Object.assign(new Error('HTTP 429'), { status: 429 }); }],
    ['Cloudflare challenge', () => { throw Object.assign(new Error('HTTP 503'), { status: 503, cfMitigated: 'challenge' }); }],
    ['API Code 429', () => ({ Code: 429, Data: null })],
  ];

  for (const [label, failSecond] of cases) {
    const detailIds = [];
    const { ctx } = ctxWith(
      (url) => {
        if (url.endsWith('/GetJobAdPageList')) {
          return {
            Code: 200,
            Count: 3,
            Data: [
              listRow(1, { JobAdName: 'Data Role', LocNames: [] }),
              listRow(2, { JobAdName: 'Data Role', LocNames: [] }),
              listRow(3, { JobAdName: 'Data Role', LocNames: [] }),
            ],
          };
        }
        const id = Number(new URL(url).searchParams.get('jobAdId').slice(-12));
        detailIds.push(id);
        if (id === 2) return failSecond();
        return { Code: 200, Data: { Id: guid(id), LocNames: ['Shanghai'] } };
      },
      { titleWanted: () => true },
    );

    const jobs = await beisen.fetch(ENTRY, ctx);
    assert.deepEqual(detailIds, [1, 2], `${label} must stop before fetching job 3`);
    assert.equal(jobs[0].location, 'Shanghai');
    assert.equal(jobs[1].location, '');
    assert.equal(jobs[2].location, '');
  }
});

test('malformed CategoryId objects fall back to social without aborting page parsing', async () => {
  const { ctx } = ctxWith(() => ({
    Code: 200,
    Count: 4,
    Data: [
      listRow(1, { CategoryId: { toString: null } }),
      listRow(2, { CategoryId: Object.create(null) }),
      listRow(3, { CategoryId: '3' }),
      listRow(4, { CategoryId: 2 }),
    ],
  }));

  const jobs = await beisen.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 4);
  assert.deepEqual(jobs.map((j) => j.url), [
    `https://exampleco.zhiye.com/social/detail?jobAdId=${guid(1)}`,
    `https://exampleco.zhiye.com/social/detail?jobAdId=${guid(2)}`,
    `https://exampleco.zhiye.com/intern/detail?jobAdId=${guid(3)}`,
    `https://exampleco.zhiye.com/campus/detail?jobAdId=${guid(4)}`,
  ]);

  await assert.rejects(
    () => beisen.fetch(ENTRY, ctxWith(() => ({ Code: { toString: null }, Data: [] })).ctx),
    /beisen-zhiye: unexpected response/,
  );
});

test('missing-location backfill retries transient 503 failures within the 30-request cap and retains listings when retries exhaust', async () => {
  // Transient 503 recovers on retry; persistent 503 exhausts bounded retries,
  // retains the listing, and continues to later postings.
  const attemptsById = new Map();
  const recovery = ctxWith(
    (url) => {
      if (url.endsWith('/GetJobAdPageList')) {
        return {
          Code: 200,
          Count: 3,
          Data: [
            listRow(1, { JobAdName: 'Data Engineer', LocNames: [] }),
            listRow(2, { JobAdName: 'Data Engineer', LocNames: [] }),
            listRow(3, { JobAdName: 'Data Engineer', LocNames: [] }),
          ],
        };
      }
      const id = Number(new URL(url).searchParams.get('jobAdId').slice(-12));
      const count = (attemptsById.get(id) ?? 0) + 1;
      attemptsById.set(id, count);
      if (id === 1 && count === 1) throw Object.assign(new Error('HTTP 503'), { status: 503 });
      if (id === 2) throw Object.assign(new Error('HTTP 503'), { status: 503 });
      return { Code: 200, Data: { Id: guid(id), LocNames: [id === 1 ? 'Shanghai' : 'Beijing'] } };
    },
    { titleWanted: () => true },
  );

  const recoveredJobs = await beisen.fetch(ENTRY, recovery.ctx);
  assert.equal(recoveredJobs.length, 3);
  assert.deepEqual(recoveredJobs.map((j) => j.location), ['Shanghai', '', 'Beijing']);
  assert.deepEqual(recoveredJobs[0].locations, ['Shanghai']);
  assert.equal(attemptsById.get(1), 2);
  assert.equal(attemptsById.get(2), 3);
  assert.equal(attemptsById.get(3), 1);

  // Every retry attempt counts toward the 30-request cap, including at the cap boundary.
  const capAttempts = new Map();
  const capped = ctxWith(
    (url) => {
      if (url.endsWith('/GetJobAdPageList')) {
        return {
          Code: 200,
          Count: 30,
          Data: Array.from({ length: 30 }, (_, i) => listRow(i + 1, {
            JobAdName: 'Data Engineer',
            LocNames: [],
          })),
        };
      }
      const id = Number(new URL(url).searchParams.get('jobAdId').slice(-12));
      const count = (capAttempts.get(id) ?? 0) + 1;
      capAttempts.set(id, count);
      if (id === 1 && count === 1) throw Object.assign(new Error('HTTP 503'), { status: 503 });
      if (id === 28) throw Object.assign(new Error('HTTP 503'), { status: 503 });
      return { Code: 200, Data: { Id: guid(id), LocNames: [`City ${id}`] } };
    },
    { titleWanted: () => true },
  );

  const cappedJobs = await beisen.fetch(ENTRY, capped.ctx);
  const detailCalls = capped.calls.filter((c) => c.url.includes('/GetJobAdInfo'));
  assert.equal(detailCalls.length, 30, 'retries must count toward the 30-request cap');
  assert.equal(cappedJobs.length, 30);
  assert.equal(cappedJobs[0].location, 'City 1');
  assert.equal(capAttempts.get(1), 2);
  assert.equal(capAttempts.get(28), 2, 'only 2 attempts remain at the 30-request cap');
  assert.equal(cappedJobs[27].location, '', 'exhausted listing is retained with empty location');
  assert.equal(capAttempts.has(29), false);
  assert.equal(capAttempts.has(30), false);
});
