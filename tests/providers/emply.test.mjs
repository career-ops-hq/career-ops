// tests/providers/emply.test.mjs — providers/emply.mjs (Emply career-site vacancy list).
//
// Run:  node --test tests/providers/emply.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import emply, { boardFromUrl, parseEmplyPage, parseEmplyVacancy } from '../../providers/emply.mjs';

const PAGE_URL = 'https://acme.career.emply.com/en/available-positions';

/** One vacancy in the shape the page embeds (unused fields left out). */
function vacancy(over = {}) {
  return {
    id: '11111111-2222-4333-8444-555555555555',
    title: 'Production Planner & Coordinator',
    titleAsUrl: 'production-planner-coordinator',
    shortId: 'abc123',
    number: 101,
    created: '2026-12-01T10:00:00.123Z',
    published: '2026-12-02T08:30:00.5Z',
    deadline: '2027-01-15T22:59:00Z',
    department: 'Operations',
    location: 'Exampletown',
    externalCseAdLink: null,
    ...over,
  };
}

/** The page as the site writes it: the JSON as a single-quoted JS string, with \" \' \\ and \u escapes. */
function page(list, { wrapper = (s) => s } = {}) {
  const js = JSON.stringify(list).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/&/g, '\\u0026');
  return `<html><body><script>var data = {};\nproceedBatch(data);\n${wrapper(`proceedBatch({ vacancies : JSON.parse('${js}') });`)}\n</script></body></html>`;
}

/** A ctx whose fetchText answers `html` (or throws it) and records calls. */
function makeCtx(html, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    async fetchText(url, opts) { calls.push({ url, opts }); if (html instanceof Error) throw html; return html; },
    ...extra,
  };
}

const entry = { name: 'Acme', careers_url: PAGE_URL };

test('provider id', () => {
  assert.equal(emply.id, 'emply');
});

test('detect() claims a vacancy-list link on a <tenant>.career.emply.com host and keeps its path', () => {
  assert.deepEqual(emply.detect(entry), { url: PAGE_URL });
  assert.deepEqual(emply.detect({ name: 'A', careers_url: 'https://ACME.career.emply.com/' }), { url: 'https://acme.career.emply.com/' });
  assert.deepEqual(emply.detect({ name: 'A', api: 'https://acme.career.emply.com/da/ledige-stillinger?x=1#y' }), { url: 'https://acme.career.emply.com/da/ledige-stillinger' });
});

test('detect() rejects other hosts, http, spoofing, credentials and junk, without throwing', () => {
  const none = [
    { name: 'X', careers_url: 'https://careers.example.com/en/available-positions' },
    { name: 'X', careers_url: 'http://acme.career.emply.com/' },
    { name: 'X', careers_url: 'https://acme.career.emply.com.evil.example/' },
    { name: 'X', careers_url: 'https://evil.example/acme.career.emply.com/' },
    { name: 'X', careers_url: 'https://user:pw@acme.career.emply.com/' },
    { name: 'X', careers_url: 'https://career.emply.com/' },
    { name: 'X', careers_url: 'https://a.b.career.emply.com/' },
    { name: 'X', careers_url: 'https://emply.com/' },
    { name: 'X', careers_url: `https://acme.career.emply.com/${'a'.repeat(300)}` },
    { name: 'X', careers_url: 'not a url' },
    { name: 'X', careers_url: null },
    { name: 'X', careers_url: 7 },
    { name: 'X' },
    null,
    undefined,
  ];
  for (const e of none) assert.equal(emply.detect(e), null, JSON.stringify(e));
  assert.equal(boardFromUrl(undefined), null);
});

test('fetch() reads the vacancy page once with redirect: error and maps the vacancies', async () => {
  const ctx = makeCtx(page([vacancy(), vacancy({ id: '22222222-2222-4333-8444-555555555555', title: 'Welder', titleAsUrl: 'welder', shortId: 'def456', department: '', location: '', published: null })]));
  const jobs = await emply.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, PAGE_URL);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].title, 'Production Planner & Coordinator', 'the \\u0026 and quote escapes are undone');
  assert.equal(jobs[0].url, 'https://acme.career.emply.com/ad/production-planner-coordinator/abc123');
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(jobs[0].location, 'Exampletown');
  assert.equal(jobs[0].department, 'Operations');
  assert.equal(jobs[0].postedAt, Date.parse('2026-12-02T08:30:00.5Z'));
  assert.equal(jobs[1].postedAt, Date.parse('2026-12-01T10:00:00.123Z'), 'falls back to created');
  assert.equal('department' in jobs[1], false);
});

test('an apostrophe and a backslash in a title survive the JS-string round trip', async () => {
  const jobs = await emply.fetch(entry, makeCtx(page([vacancy({ title: "Cook's Assistant \\ Night" })])));
  assert.equal(jobs[0].title, "Cook's Assistant \\ Night");
});

test('an escaped apostrophe followed by a parenthesis does not end the JS string', async () => {
  const jobs = await emply.fetch(entry, makeCtx(page([vacancy({ title: "Engineer (O')" }), vacancy({ id: 'x2', title: "Chef (m/f) ') x" })])));
  assert.equal(jobs[0].title, "Engineer (O')");
});

test('an https external ad link is the job URL; a non-https one is ignored', () => {
  assert.equal(parseEmplyVacancy(vacancy({ externalCseAdLink: 'https://jobs.example.com/p/9' }), 'acme', 'A').url, 'https://jobs.example.com/p/9');
  assert.equal(parseEmplyVacancy(vacancy({ externalCseAdLink: 'javascript:alert(1)' }), 'acme', 'A').url, 'https://acme.career.emply.com/ad/production-planner-coordinator/abc123');
  assert.equal(parseEmplyVacancy(vacancy({ externalCseAdLink: 'http://jobs.example.com/p/9' }), 'acme', 'A').url, 'https://acme.career.emply.com/ad/production-planner-coordinator/abc123');
});

test('rows without a title or a slug and short id are dropped, duplicates collapse', async () => {
  const jobs = await emply.fetch(entry, makeCtx(page([
    vacancy({ title: ' ' }),
    vacancy({ titleAsUrl: null }),
    vacancy({ shortId: '' }),
    vacancy({ shortId: null }),
    null,
    'text',
    vacancy({ title: 'Kept', titleAsUrl: 'kept', shortId: 'k1' }),
    vacancy({ title: 'Kept twice', titleAsUrl: 'kept', shortId: 'k1' }),
  ])));
  assert.deepEqual(jobs.map((j) => j.title), ['Kept']);
});

test('a present, empty list is an empty board; other pages and shapes throw', async () => {
  assert.deepEqual(await emply.fetch(entry, makeCtx(page([]))), []);
  await assert.rejects(emply.fetch(entry, makeCtx('<html><body>Welcome</body></html>')), /no vacancy list .*for acme/);
  await assert.rejects(emply.fetch(entry, makeCtx('')), /no vacancy list/);
  await assert.rejects(emply.fetch(entry, makeCtx("proceedBatch({ vacancies : JSON.parse('not json') });")), /not valid JSON/);
  await assert.rejects(emply.fetch(entry, makeCtx("proceedBatch({ vacancies : JSON.parse('{\\\"vacancies\\\":[]}') });")), /expected an array, got: \[vacancies\]/);
});

test('the board is checked before any request', async () => {
  const ctx = makeCtx(page([]));
  await assert.rejects(emply.fetch({ name: 'A', careers_url: 'https://careers.example.com/jobs' }, ctx), /no <tenant>\.career\.emply\.com link/);
  await assert.rejects(emply.fetch({ name: 'A' }, ctx), /no <tenant>\.career\.emply\.com link/);
  assert.equal(ctx.calls.length, 0);
});

test('listingIdentity: provider / tenant / payload id; absent when the id is unusable', () => {
  const jobs = parseEmplyPage(page([
    vacancy(),
    vacancy({ id: null, titleAsUrl: 'b', shortId: 'b' }),
    vacancy({ id: ' padded ', titleAsUrl: 'c', shortId: 'c' }),
    vacancy({ id: 'has space', titleAsUrl: 'd', shortId: 'd' }),
  ]), 'acme', 'A');
  assert.deepEqual(jobs[0].listingIdentity, { ats_provider: 'emply', board_slug: 'acme', posting_id: '11111111-2222-4333-8444-555555555555' });
  for (const j of jobs.slice(1)) assert.equal('listingIdentity' in j, false);
});

test('listingIdentity: the same vacancy at a second URL is already seen (scan.mjs dedup)', async () => {
  const { isOfferSeen, markOfferSeen } = await import('../../scan.mjs');
  const [row] = parseEmplyPage(page([vacancy()]), 'acme', 'A');
  const [moved] = parseEmplyPage(page([vacancy({ titleAsUrl: 'renamed-planner' })]), 'acme', 'A');
  assert.notEqual(row.url, moved.url);
  const seen = new Set();
  markOfferSeen(row, seen);
  assert.equal(isOfferSeen(moved, seen), true);
});

test('probe: ctx.maxPages issues one request, and a rejection propagates unwrapped', async () => {
  const ctx = makeCtx(page([vacancy()]), { maxPages: 1 });
  await emply.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  const boom = Object.assign(new Error('budget reached'), { name: 'ProbePageBudgetReached', status: 599 });
  await assert.rejects(emply.fetch(entry, makeCtx(boom, { maxPages: 1 })), (e) => e === boom);
});
