// tests/providers/talentech.test.mjs — providers/talentech.mjs (Talentech career-site feed).
//
// Run:  node --test tests/providers/talentech.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import talentech, {
  boardSlugFromUrl,
  feedFromUrl,
  feedFromPage,
  parseTalentechItem,
  parseTalentechFeed,
} from '../../providers/talentech.mjs';

const TENANT = '11111111-2222-4333-8444-555555555555';
const DOMAIN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const FEED = `https://careersites-api.talentech.io/feed/${TENANT}?domain_id=${DOMAIN}`;
const BOARD = 'https://jobs.talentech.com/exampleco';

const page = (feed = FEED) => `<html><head><link rel="canonical" href="${BOARD}"></head><body><script>var feed = "${feed}";</script></body></html>`;

/** One feed object in the shape the career-site feed returns. */
function item(over = {}) {
  return {
    job_id: 'abc123def4567890abc123def4567890',
    location: 'Exampletown',
    category: 'Operations',
    department: '',
    title: 'Team Lead & Planner',
    apply_url: 'https://web999.reachmee.com/ext/I000/0/main?site=1&rmjob=1',
    job_ad: `${BOARD}/job/abc123def4567890abc123def4567890`,
    application_deadline: '2027-01-17T12:00:00',
    ...over,
  };
}

/** A ctx answering the board page from `html` and the feed from `feed`, recording calls. */
function makeCtx({ html = page(), feed = [item()] } = {}, extra = {}) {
  const calls = [];
  const answer = (v) => { if (v instanceof Error) throw v; return v; };
  return {
    calls,
    sleep: async () => {},
    async fetchText(url, opts) { calls.push({ url, opts }); return answer(html); },
    async fetchJson(url, opts) { calls.push({ url, opts }); return answer(feed); },
    ...extra,
  };
}

const entry = { name: 'ExampleCo', careers_url: BOARD };

test('provider id', () => {
  assert.equal(talentech.id, 'talentech');
});

test('detect() claims a board link, a posting link and a feed address on the vendor hosts', () => {
  assert.deepEqual(talentech.detect(entry), { url: BOARD });
  assert.deepEqual(talentech.detect({ name: 'A', careers_url: `${BOARD}/job/abc123` }), { url: BOARD });
  assert.deepEqual(talentech.detect({ name: 'A', careers_url: 'https://JOBS.talentech.com/exampleco?lang=sv' }), { url: BOARD });
  assert.deepEqual(talentech.detect({ name: 'A', api: FEED }), { url: FEED });
  assert.deepEqual(talentech.detect({ name: 'A', api: `https://careersites-api.talentech.io/feed/${TENANT}` }), { url: `https://careersites-api.talentech.io/feed/${TENANT}` });
});

test('detect() rejects other hosts, http, spoofing, reserved paths and junk, without throwing', () => {
  const none = [
    { name: 'X', careers_url: 'https://careers.example.com/exampleco' },
    { name: 'X', careers_url: 'http://jobs.talentech.com/exampleco' },
    { name: 'X', careers_url: 'https://jobs.talentech.com.evil.example/exampleco' },
    { name: 'X', careers_url: 'https://evil.example/jobs.talentech.com/exampleco' },
    { name: 'X', careers_url: 'https://user:pw@jobs.talentech.com/exampleco' },
    { name: 'X', careers_url: 'https://jobs.talentech.com:8443/exampleco' },
    { name: 'X', careers_url: 'https://jobs.talentech.com/' },
    { name: 'X', careers_url: 'https://jobs.talentech.com/job/abc' },
    { name: 'X', careers_url: 'https://jobs.talentech.com/%E0%A4%A' },
    { name: 'X', api: `https://careersites-api.talentech.io.evil.example/feed/${TENANT}` },
    { name: 'X', api: `https://careersites-api.talentech.io/feed/not-a-uuid` },
    { name: 'X', api: `https://careersites-api.talentech.io/feed/${TENANT}?domain_id=nope` },
    { name: 'X', careers_url: 'not a url' },
    { name: 'X', careers_url: null },
    { name: 'X', careers_url: 7 },
    { name: 'X' },
    null,
    undefined,
  ];
  for (const e of none) assert.equal(talentech.detect(e), null, JSON.stringify(e));
  assert.equal(boardSlugFromUrl(undefined), null);
  assert.equal(feedFromUrl(undefined), null);
});

test('feedFromPage() finds the feed address, also with an HTML-escaped query', () => {
  assert.deepEqual(feedFromPage(page()), { tenant: TENANT, domain: DOMAIN });
  assert.deepEqual(feedFromPage(page(`https://careersites-api.talentech.io/feed/${TENANT}?x=1&amp;domain_id=${DOMAIN}`)), { tenant: TENANT, domain: DOMAIN });
  assert.deepEqual(feedFromPage(page(`https://careersites-api.talentech.io/feed/${TENANT}`)), { tenant: TENANT, domain: '' });
  assert.equal(feedFromPage('<html>nothing</html>'), null);
  assert.equal(feedFromPage(undefined), null);
});

test('fetch() reads the board page, then the feed, with redirect: error on both requests', async () => {
  const ctx = makeCtx();
  const jobs = await talentech.fetch(entry, ctx);
  assert.deepEqual(ctx.calls.map((c) => c.url), [BOARD, FEED]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Team Lead & Planner');
  assert.equal(jobs[0].company, 'ExampleCo');
  assert.equal(jobs[0].location, 'Exampletown');
  assert.equal(jobs[0].department, 'Operations');
  assert.equal(jobs[0].url, `${BOARD}/job/abc123def4567890abc123def4567890`);
  assert.equal('postedAt' in jobs[0], false);
});

test('a feed address in api: skips the board page', async () => {
  const ctx = makeCtx();
  await talentech.fetch({ name: 'A', api: FEED }, ctx);
  assert.deepEqual(ctx.calls.map((c) => c.url), [FEED]);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});

test('rows without a title or a usable posting URL are dropped, duplicates collapse', async () => {
  const ctx = makeCtx({ feed: [
    item({ title: ' ' }),
    item({ job_id: 'b', job_ad: '' }),
    item({ job_id: 'c', job_ad: 'https://evil.example/exampleco/job/c' }),
    item({ job_id: 'd', job_ad: 'http://jobs.talentech.com/exampleco/job/d' }),
    item({ job_id: 'e', job_ad: 'https://jobs.talentech.com.evil.example/x' }),
    null,
    'text',
    item({ job_id: 'f', title: 'Kept', job_ad: `${BOARD}/job/f` }),
    item({ job_id: 'f', title: 'Kept again', job_ad: `${BOARD}/job/f` }),
  ] });
  const jobs = await talentech.fetch(entry, ctx);
  assert.deepEqual(jobs.map((j) => j.title), ['Kept']);
});

test('a present, empty feed is an empty board; other bodies throw naming what arrived', async () => {
  assert.deepEqual(await talentech.fetch(entry, makeCtx({ feed: [] })), []);
  for (const [body, got] of [[{ detail: 'Not Found' }, 'detail'], [{}, ''], ['oops', 'string'], [null, 'null'], [7, 'number']]) {
    await assert.rejects(talentech.fetch(entry, makeCtx({ feed: body })), (e) => /^talentech: unexpected feed for /.test(e.message) && e.message.includes(`[${got}]`), JSON.stringify(body));
  }
});

test('a board page without a feed address throws a descriptive error', async () => {
  await assert.rejects(talentech.fetch(entry, makeCtx({ html: '<html><body>Not a board</body></html>' })), /no careersites-api feed address on the exampleco board page/);
});

test('the board is checked before any request', async () => {
  const ctx = makeCtx();
  await assert.rejects(talentech.fetch({ name: 'A', careers_url: 'https://careers.example.com/x' }, ctx), /no jobs\.talentech\.com\/<slug> board/);
  await assert.rejects(talentech.fetch({ name: 'A', api: 'https://evil.example/feed/x' }, ctx), /no jobs\.talentech\.com\/<slug> board/);
  assert.equal(ctx.calls.length, 0);
});

test('listingIdentity: provider / tenant / payload job_id; absent when the id is unusable', () => {
  const jobs = parseTalentechFeed([
    item(),
    item({ job_id: ' padded ', job_ad: `${BOARD}/job/p` }),
    item({ job_id: '', job_ad: `${BOARD}/job/q` }),
    item({ job_id: 12, job_ad: `${BOARD}/job/r` }),
    item({ job_id: 'has space', job_ad: `${BOARD}/job/s` }),
  ], 'A', TENANT);
  assert.deepEqual(jobs[0].listingIdentity, { ats_provider: 'talentech', board_slug: TENANT, posting_id: 'abc123def4567890abc123def4567890' });
  for (const j of jobs.slice(1)) assert.equal('listingIdentity' in j, false);
});

test('listingIdentity: the same posting at a second URL is already seen (scan.mjs dedup)', async () => {
  const { isOfferSeen, markOfferSeen } = await import('../../scan.mjs');
  const [row] = parseTalentechFeed([item()], 'A', TENANT);
  const [moved] = parseTalentechFeed([item({ job_ad: 'https://jobs.talentech.com/exampleco-renamed/job/zzz' })], 'A', TENANT);
  assert.notEqual(row.url, moved.url);
  const seen = new Set();
  markOfferSeen(row, seen);
  assert.equal(isOfferSeen(moved, seen), true);
});

test('probe: ctx.maxPages leaves two reads at most, and a rejection propagates unwrapped', async () => {
  const ctx = makeCtx({}, { maxPages: 1 });
  await talentech.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 2, 'board page (id lookup, outside the page count) + one feed read');

  const boom = Object.assign(new Error('budget reached'), { name: 'ProbePageBudgetReached', status: 599 });
  await assert.rejects(talentech.fetch(entry, makeCtx({ html: boom }, { maxPages: 1 })), (e) => e === boom);
  await assert.rejects(talentech.fetch(entry, makeCtx({ feed: boom }, { maxPages: 1 })), (e) => e === boom);
});

test('parseTalentechItem() tolerates junk', () => {
  assert.equal(parseTalentechItem(null, 'A', TENANT), null);
  assert.equal(parseTalentechItem([], 'A', TENANT), null);
});
