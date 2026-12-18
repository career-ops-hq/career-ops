// tests/providers/hrmanager.test.mjs — providers/hrmanager.mjs (HR Manager JobPortal position list).
//
// Run:  node --test tests/providers/hrmanager.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import hrmanager, {
  aliasFromUrl,
  resolveAlias,
  wcfDateToEpochMs,
  parseHrManagerItem,
  parseHrManagerResponse,
} from '../../providers/hrmanager.mjs';

const API = 'https://api.hr-manager.net/JobPortal.svc/acme_tr/PositionList/json/';
const OK = { Description: 'The operation completed successfully.', StatusCode: 0 };

/** One position in the shape the JobPortal list returns (unused fields left out). */
function position(over = {}) {
  return {
    Id: 100001,
    Name: 'Production Planner & Coordinator',
    ProjectType: 'RecruitmentProject',
    AdvertisementUrl: 'http://candidate.hr-manager.net/ApplicationInit.aspx?cid=1&ProjectId=100001&DepartmentId=7&MediaId=5',
    AdvertisementUrlSecure: 'https://candidate.hr-manager.net/ApplicationInit.aspx?cid=1&ProjectId=100001&DepartmentId=7&MediaId=5',
    ApplicationDue: '/Date(-62135596800000)/',
    Created: '/Date(1722941325000+0200)/',
    Published: '/Date(1723000000000+0200)/',
    Department: { Id: 7, Name: 'Operations', City: '' },
    DepartmentTree: { City: 'Exampletown' },
    WorkPlace: 'Exampletown',
    ...over,
  };
}

const board = (items) => ({ CustomerAlias: 'acme_tr', CustomerName: 'Acme AB', TransactionStatus: OK, Items: items });

/** A ctx whose fetchJson answers with `answer` (or throws it) and records calls. */
function makeCtx(answer, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    async fetchJson(url, opts) {
      calls.push({ url, opts });
      if (answer instanceof Error) throw answer;
      return answer;
    },
    ...extra,
  };
}

const entry = { name: 'Acme', careers_url: 'https://candidate.hr-manager.net/vacancies/list.aspx?customer=acme_tr' };

test('provider id', () => {
  assert.equal(hrmanager.id, 'hrmanager');
});

test('detect() claims a vacancy-page link and a JobPortal link on the vendor hosts', () => {
  assert.deepEqual(hrmanager.detect(entry), { url: API });
  assert.deepEqual(hrmanager.detect({ name: 'A', api: API }), { url: API });
  assert.deepEqual(
    hrmanager.detect({ name: 'A', careers_url: 'https://candidate.hr-manager.net/vacancies/list.aspx?customer=acme_tr&lang=sv' }),
    { url: API },
  );
  assert.deepEqual(hrmanager.detect({ name: 'A', careers_url: 'https://CANDIDATE.hr-manager.net./vacancies/list.aspx?customer=acme_tr' }), { url: API });
});

test('detect() rejects other hosts, http, path-spoofing, junk and a bad alias, without throwing', () => {
  const none = [
    { name: 'X', careers_url: 'https://careers.example.com/vacancies/list.aspx?customer=acme_tr' },
    { name: 'X', careers_url: 'http://candidate.hr-manager.net/vacancies/list.aspx?customer=acme_tr' },
    { name: 'X', careers_url: 'https://candidate.hr-manager.net.evil.example/vacancies/list.aspx?customer=acme_tr' },
    { name: 'X', careers_url: 'https://evil.example/candidate.hr-manager.net/vacancies/list.aspx?customer=acme_tr' },
    { name: 'X', careers_url: 'https://candidate.hr-manager.net/vacancies/list.aspx' },
    { name: 'X', careers_url: 'https://candidate.hr-manager.net/vacancies/list.aspx?customer=..' },
    { name: 'X', careers_url: 'https://candidate.hr-manager.net/vacancies/list.aspx?customer=a/b' },
    { name: 'X', careers_url: 'https://user:pw@candidate.hr-manager.net/vacancies/list.aspx?customer=acme_tr' },
    { name: 'X', careers_url: 'not a url' },
    { name: 'X', careers_url: null },
    { name: 'X', careers_url: 7 },
    { name: 'X' },
    null,
    undefined,
  ];
  for (const e of none) assert.equal(hrmanager.detect(e), null, JSON.stringify(e));
  assert.equal(aliasFromUrl(undefined), null);
});

test('resolveAlias(): a customer key wins and must be a valid alias', () => {
  assert.equal(resolveAlias({ name: 'A', customer: 'acme_tr', careers_url: 'https://jobs.example.com/' }), 'acme_tr');
  assert.equal(resolveAlias({ name: 'A', customer: '../x' }), null);
  assert.equal(resolveAlias({ name: 'A', customer: 5 }), null);
});

test('wcfDateToEpochMs(): ASP.NET dates, offset ignored, minimum date and junk undefined', () => {
  assert.equal(wcfDateToEpochMs('/Date(1722941325000+0200)/'), 1722941325000);
  assert.equal(wcfDateToEpochMs('/Date(1722941325000)/'), 1722941325000);
  assert.equal(wcfDateToEpochMs('/Date(-62135596800000)/'), undefined);
  assert.equal(wcfDateToEpochMs('/Date(abc)/'), undefined);
  assert.equal(wcfDateToEpochMs('/Date(99999999999999999999)/'), undefined);
  assert.equal(wcfDateToEpochMs(null), undefined);
  assert.equal(wcfDateToEpochMs(12), undefined);
});

test('fetch() maps the list to Jobs and sends redirect: error on the one request', async () => {
  const ctx = makeCtx(board([position(), position({ Id: 100002, Name: 'Open application', AdvertisementUrlSecure: 'https://candidate.hr-manager.net/ApplicationInit.aspx?cid=1&ProjectId=100002', WorkPlace: '', DepartmentTree: { City: 'Elsewhere' }, Published: null })]));
  const jobs = await hrmanager.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, API);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].title, 'Production Planner & Coordinator');
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(jobs[0].location, 'Exampletown');
  assert.equal(jobs[0].department, 'Operations');
  assert.equal(jobs[0].postedAt, 1723000000000);
  assert.equal(jobs[0].url, 'https://candidate.hr-manager.net/ApplicationInit.aspx?cid=1&ProjectId=100001&DepartmentId=7&MediaId=5');
  assert.equal(jobs[1].location, 'Elsewhere');
  assert.equal(jobs[1].postedAt, 1722941325000, 'falls back to Created when Published is empty');
});

test('rows without a title or a usable posting URL are dropped, duplicates collapse', async () => {
  const ctx = makeCtx(board([
    position({ Name: '  ' }),
    position({ Id: 3, AdvertisementUrl: '', AdvertisementUrlSecure: '' }),
    position({ Id: 4, AdvertisementUrlSecure: 'https://evil.example/x', AdvertisementUrl: 'javascript:alert(1)' }),
    position({ Id: 5, AdvertisementUrlSecure: 'https://candidate.hr-manager.net.evil.example/x', AdvertisementUrl: '' }),
    null,
    'text',
    position({ Id: 6, Name: 'Kept', AdvertisementUrlSecure: 'https://candidate.hr-manager.net/a', AdvertisementUrl: '' }),
    position({ Id: 7, Name: 'Plain http only', AdvertisementUrlSecure: '', AdvertisementUrl: 'http://candidate.hr-manager.net/h' }),
    position(),
    position(),
  ]));
  const jobs = await hrmanager.fetch(entry, ctx);
  assert.deepEqual(jobs.map((j) => j.title), ['Kept', 'Production Planner & Coordinator']);
  assert.equal(jobs[0].url, 'https://candidate.hr-manager.net/a');
});

test('a present, empty Items[] is an empty board; other envelopes throw naming what arrived', async () => {
  assert.deepEqual(await hrmanager.fetch(entry, makeCtx(board([]))), []);
  for (const [body, got] of [
    [{ TransactionStatus: OK }, 'TransactionStatus'],
    [{ TransactionStatus: OK, Items: null }, 'TransactionStatus, Items'],
    [{ TransactionStatus: OK, Items: {} }, 'TransactionStatus, Items'],
    ['oops', 'string'],
    [null, 'null'],
    [[], 'array'],
  ]) {
    await assert.rejects(hrmanager.fetch(entry, makeCtx(body)), (e) => /^hrmanager: unexpected response for acme_tr/.test(e.message) && e.message.includes(`[${got}]`), JSON.stringify(body));
  }
});

test('an unknown alias (StatusCode 1) throws with status 404, never an empty board', async () => {
  const body = { CustomerAlias: 'x', Items: [], TransactionStatus: { StatusCode: 1, Description: 'Customer not found\r\nmore' } };
  await assert.rejects(hrmanager.fetch(entry, makeCtx(body)), (e) => e.status === 404 && /StatusCode 1: Customer not found/.test(e.message) && !/more/.test(e.message));
});

test('the alias is checked before any request', async () => {
  const ctx = makeCtx(board([]));
  await assert.rejects(hrmanager.fetch({ name: 'A', careers_url: 'https://example.com/jobs' }, ctx), /no customer alias for A/);
  await assert.rejects(hrmanager.fetch({ name: 'A', customer: '../etc' }, ctx), /no customer alias/);
  assert.equal(ctx.calls.length, 0);
});

test('an alias from the customer key is used for a branded careers page', async () => {
  const ctx = makeCtx(board([position()]));
  const jobs = await hrmanager.fetch({ name: 'Acme', provider: 'hrmanager', customer: 'acme_tr', careers_url: 'https://careers.example.com/' }, ctx);
  assert.equal(ctx.calls[0].url, API);
  assert.equal(jobs.length, 1);
});

test('listingIdentity: provider / alias / payload Id; absent when the Id is unusable', async () => {
  const jobs = await hrmanager.fetch(entry, makeCtx(board([
    position(),
    position({ Id: '100002', AdvertisementUrlSecure: 'https://candidate.hr-manager.net/b' }),
    position({ Id: 0, AdvertisementUrlSecure: 'https://candidate.hr-manager.net/c' }),
    position({ Id: undefined, AdvertisementUrlSecure: 'https://candidate.hr-manager.net/d' }),
  ])));
  assert.deepEqual(jobs[0].listingIdentity, { ats_provider: 'hrmanager', board_slug: 'acme_tr', posting_id: '100001' });
  for (const j of jobs.slice(1)) assert.equal('listingIdentity' in j, false);
});

test('listingIdentity: the same position at a second URL is already seen (scan.mjs dedup)', async () => {
  const { isOfferSeen, markOfferSeen } = await import('../../scan.mjs');
  const [row] = await hrmanager.fetch(entry, makeCtx(board([position()])));
  const [moved] = await hrmanager.fetch(entry, makeCtx(board([position({ AdvertisementUrlSecure: 'https://candidate.hr-manager.net/Other.aspx?x=1' })])));
  assert.notEqual(row.url, moved.url);
  const seen = new Set();
  markOfferSeen(row, seen);
  assert.equal(isOfferSeen(moved, seen), true);
});

test('probe: ctx.maxPages issues one request, and a rejection propagates unwrapped', async () => {
  const ctx = makeCtx(board([position()]), { maxPages: 1 });
  await hrmanager.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);

  const boom = Object.assign(new Error('budget reached'), { name: 'ProbePageBudgetReached', status: 599 });
  await assert.rejects(hrmanager.fetch(entry, makeCtx(boom, { maxPages: 1 })), (e) => e === boom);
});

test('parseHrManagerItem() tolerates junk', () => {
  assert.equal(parseHrManagerItem(null, 'A', 'acme_tr'), null);
  assert.equal(parseHrManagerItem([], 'A', 'acme_tr'), null);
  assert.deepEqual(parseHrManagerResponse(board([]), 'A', 'acme_tr'), []);
});
