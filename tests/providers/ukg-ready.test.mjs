// tests/providers/ukg-ready.test.mjs — offline contract tests for the UKG Ready
// (secureN.saashr.com) careers provider. The response shapes are the ones the
// careers page's own script reads: a list under `job_requisitions` with a 1-based
// `offset` page number, and a detail record with job_preview, job_description and
// job_requirement.
//
// Run:  node --test tests/providers/ukg-ready.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const mod = await import(pathToFileURL(join(ROOT, 'providers/ukg-ready.mjs')).href);
const { resolveProvider } = await import(pathToFileURL(join(ROOT, 'providers/_registry.mjs')).href);
const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
const ukg = mod.default;

const ENTRY = { name: 'Example Co', careers_url: 'https://secure6.saashr.com/ta/1234567.careers?CareersSearch' };

const row = (id, extra = {}) => ({
  id,
  job_title: `Role ${id}`,
  location: { city: 'Springfield', state: 'IL', country: 'USA' },
  job_description: 'A teaser that stops mid-sent...',
  is_remote_job: false,
  ...extra,
});
const page = (rows, total = rows.length) => ({ job_requisitions: rows, _paging: { offset: 1, size: 100, total } });
const rowsFrom = (start, count) => Array.from({ length: count }, (_, i) => row(start + i));
const offsetOf = (url) => new URL(url).searchParams.get('offset');

/** A ctx whose fetchJson answers from `answer(url, opts)` and records every request. */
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

test('provider id and detect() claim only secureN.saashr.com careers pages', () => {
  assert.equal(ukg.id, 'ukg-ready');
  for (const careers_url of [
    'https://secure6.saashr.com/ta/1234567.careers?CareersSearch',
    'https://secure10.saashr.com/ta/1234567.careers',
    'https://secure.saashr.com/ta/ACME-1.careers/?ShowJob=99',
  ]) {
    const hit = ukg.detect({ name: 'X', careers_url });
    assert.match(hit?.url ?? '', /^https:\/\/secure\d*\.saashr\.com\/ta\/rest\/ui\/recruitment\/companies\/%7C[A-Za-z0-9_-]+\/job-requisitions$/, careers_url);
  }
  for (const careers_url of [
    'http://secure6.saashr.com/ta/1234567.careers',
    'https://secure6.saashr.com.evil.example/ta/1234567.careers',
    'https://evilsecure6.saashr.com/ta/1234567.careers',
    'https://secure6.saashr.com:8443/ta/1234567.careers',
    ['https://u', ':p', '@secure6.saashr.com/ta/1234567.careers'].join(''),
    'https://secure6.saashr.com/ta/1234567',
    'https://secure6.saashr.com/ta/../etc.careers',
    'https://secure6.saashr.com/other/1234567.careers',
    'https://example.com/ta/1234567.careers',
    'not a url',
    '',
    null,
    42,
  ]) {
    assert.equal(ukg.detect({ name: 'X', careers_url }), null, String(careers_url));
  }
  assert.equal(ukg.detect({ name: 'X' }), null);
  assert.equal(ukg.detect(null), null);
});

test('the registry routes a saashr careers entry to this provider', () => {
  const routed = resolveProvider(ENTRY, new Map([['ukg-ready', ukg]]));
  assert.equal(routed?.provider, ukg);
});

test('fetch() maps the list payload and passes redirect: error on every request', async () => {
  const { ctx, calls } = ctxWith(() => page([
    row(11, { job_title: 'Clinical &amp; Safety Lead', selected_loc_value_for_cp_display: 'Remote - United States', is_remote_job: true }),
    row(12),
  ]));
  const jobs = await ukg.fetch(ENTRY, ctx);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://secure6.saashr.com/ta/rest/ui/recruitment/companies/%7C1234567/job-requisitions?offset=1&size=100&sort=desc');
  assert.equal(calls[0].opts.redirect, 'error');
  assert.deepEqual(jobs, [
    {
      title: 'Clinical & Safety Lead',
      url: 'https://secure6.saashr.com/ta/1234567.careers?ShowJob=11',
      company: 'Example Co',
      location: 'Remote - United States',
      listingIdentity: { ats_provider: 'ukg-ready', board_slug: '1234567', posting_id: '11' },
    },
    {
      title: 'Role 12',
      url: 'https://secure6.saashr.com/ta/1234567.careers?ShowJob=12',
      company: 'Example Co',
      location: 'Springfield, IL, USA',
      listingIdentity: { ats_provider: 'ukg-ready', board_slug: '1234567', posting_id: '12' },
    },
  ]);
  assert.equal('description' in jobs[0], false, 'the list teaser is not a description');
});

test('empty board is [] and an unexpected envelope throws naming what came back', async () => {
  assert.deepEqual(await ukg.fetch(ENTRY, ctxWith(() => page([])).ctx), []);
  for (const body of [{}, null, 'oops', { job_requisitions: null }, { job_requisitions: {} }, { results: [] }]) {
    await assert.rejects(() => ukg.fetch(ENTRY, ctxWith(() => body).ctx), /ukg-ready: unexpected response/, JSON.stringify(body));
  }
  await assert.rejects(() => ukg.fetch(ENTRY, ctxWith(() => ({ results: [] })).ctx), /got: \[results\]/);
});

test('malformed rows are dropped and the rest of the board stands', async () => {
  const { ctx } = ctxWith(() => page([
    row(1),
    null,
    'x',
    { id: 2 },
    { job_title: 'No id' },
    row('abc'),
    row('3/../../x'),
    row(4, { job_title: '   ' }),
    row('5'),
  ]));
  const jobs = await ukg.fetch(ENTRY, ctx);
  assert.deepEqual(jobs.map((j) => j.listingIdentity.posting_id), ['1', '5']);
});

test('pages are walked by 1-based offset until a short page, and the reported total is not trusted', async () => {
  const pages = { 1: rowsFrom(1, 100), 2: rowsFrom(101, 100), 3: rowsFrom(201, 30) };
  const { ctx, calls } = ctxWith((url) => page(pages[offsetOf(url)] ?? [], 230));
  const jobs = await ukg.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 230);
  assert.deepEqual(calls.map((c) => offsetOf(c.url)), ['1', '2', '3']);
  assert.equal(boardTruncation(jobs), null);

  const exact = ctxWith((url) => page({ 1: pages[1], 2: pages[2] }[offsetOf(url)] ?? [], 200));
  assert.equal((await ukg.fetch(ENTRY, exact.ctx)).length, 200);
  assert.equal(exact.calls.length, 3, 'a full page is followed by one more request: the reported total is not proof the walk is complete');
  assert.equal(boardTruncation(await ukg.fetch(ENTRY, exact.ctx)), null);
});

test('a source that ignores the page number cannot loop the walk', async () => {
  const { ctx, calls } = ctxWith(() => page(rowsFrom(1, 100), 5000));
  const jobs = await ukg.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 100);
  assert.equal(calls.length, 2);
  assert.equal(boardTruncation(jobs)?.reason, 'repeated-page', 'a repeated page is a partial result');
});

test('a board past the old 20-page default is read whole; an entry max_pages is a reported sample', async () => {
  const big = ctxWith((url) => page(rowsFrom(Number(offsetOf(url)) * 1000, Number(offsetOf(url)) > 30 ? 0 : 100), 3000));
  const whole = await ukg.fetch(ENTRY, big.ctx);
  assert.equal(whole.length, 3000);
  assert.equal(boardTruncation(whole), null);

  const { ctx, calls } = ctxWith((url) => page(rowsFrom(Number(offsetOf(url)) * 1000, 100), 999999));
  const { result: jobs, lines } = await captureErrors(() => ukg.fetch({ ...ENTRY, max_pages: 3 }, ctx));
  assert.equal(calls.length, 3);
  assert.equal(jobs.length, 300);
  assert.equal(boardTruncation(jobs)?.reason, 'entry-limit');
  assert.ok(lines.some((l) => /partly read \(entry-limit/.test(l)));
});

test('a failure on a later page keeps the earlier pages, marks the board partial, and does not blame max_pages', async () => {
  const { ctx } = ctxWith((url) => {
    if (offsetOf(url) === '2') throw Object.assign(new Error('HTTP 400'), { status: 400 });
    return page(rowsFrom(1, 100), 250);
  });
  const { result: jobs, lines } = await captureErrors(() => ukg.fetch(ENTRY, ctx));
  assert.equal(jobs.length, 100);
  assert.equal(boardTruncation(jobs)?.reason, 'fetch-error');
  assert.equal(lines.some((l) => /raise max_pages/.test(l)), false);

  const first = ctxWith(() => { throw Object.assign(new Error('HTTP 410'), { status: 410 }); });
  await assert.rejects(() => ukg.fetch(ENTRY, first.ctx), /HTTP 410/);
});

test('ctx.maxPages: 1 makes one list request, skips details, and propagates a rejection unwrapped', async () => {
  const probe = ctxWith(() => page(rowsFrom(1, 100), 500), { maxPages: 1 });
  const jobs = await ukg.fetch({ ...ENTRY, ukg_ready: { fetchDetails: true } }, probe.ctx);
  assert.equal(probe.calls.length, 1);
  assert.equal(jobs.length, 100);
  assert.equal(boardTruncation(jobs), null, 'the probe cap is not a truncation');

  class ProbeBudget extends Error {}
  const sentinel = new ProbeBudget('budget');
  const later = ctxWith((url) => {
    if (offsetOf(url) === '2') throw sentinel;
    return page(rowsFrom(1, 100), 500);
  }, { maxPages: 5 });
  await assert.rejects(() => ukg.fetch(ENTRY, later.ctx), (err) => err === sentinel);
});

test('details are opt-in, capped by detailLimit, paced, and a failed detail keeps the row', async () => {
  const detail = (id) => ({
    job_preview: '<p>About us</p>',
    job_description: `<p>Lead <b>${id}</b> studies.</p>`,
    job_requirement: '<ul><li>Five years</li></ul>',
  });
  const answer = (url) => {
    if (!url.includes('/job-requisitions/')) return page(rowsFrom(1, 5), 5);
    if (url.endsWith('/3')) throw Object.assign(new Error('HTTP 400'), { status: 400 });
    return detail(url.split('/').pop());
  };

  const off = ctxWith(answer);
  const plain = await ukg.fetch(ENTRY, off.ctx);
  assert.equal(off.calls.length, 1);
  assert.equal(plain.some((j) => 'description' in j), false);

  const sleeps = [];
  const on = ctxWith(answer, { sleep: async (ms) => { sleeps.push(ms); } });
  const jobs = await ukg.fetch({ ...ENTRY, ukg_ready: { fetchDetails: true, detailLimit: 4 } }, on.ctx);
  const detailCalls = on.calls.filter((c) => c.url.includes('/job-requisitions/'));
  assert.deepEqual(detailCalls.map((c) => c.url.split('/').pop()), ['1', '2', '3', '4']);
  assert.ok(detailCalls.every((c) => c.opts.redirect === 'error'));
  assert.equal(detailCalls[0].url, 'https://secure6.saashr.com/ta/rest/ui/recruitment/companies/%7C1234567/job-requisitions/1');
  assert.match(jobs[0].description, /About us/);
  assert.match(jobs[0].description, /Lead 1 studies\./);
  assert.match(jobs[0].description, /Five years/);
  assert.equal('description' in jobs[2], false, 'the failed detail leaves the row as listed');
  assert.equal('description' in jobs[4], false, 'a row past detailLimit gets no detail');
  assert.ok(sleeps.length >= 3);
});

test('a careers_url that is not a UKG Ready host throws before any request', async () => {
  const none = ctxWith(() => { throw new Error('must not fetch'); });
  for (const careers_url of ['https://example.com/ta/1.careers', 'http://secure6.saashr.com/ta/1.careers', undefined]) {
    await assert.rejects(() => ukg.fetch({ name: 'X', careers_url }, none.ctx), /ukg-ready: entry "X" needs a careers_url/);
  }
  assert.equal(none.calls.length, 0);
});
