// tests/providers/reachmee.test.mjs — providers/reachmee.mjs (ReachMee job-list page).
//
// Run:  node --test tests/providers/reachmee.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import reachmee, { boardFromUrl, parseReachmeeList } from '../../providers/reachmee.mjs';

const V = '0123456789abcdef0123456789abcdef';
const MAIN = `https://web103.reachmee.com/ext/I001/1234/main?site=5&validator=${V}&lang=UK`;
const job = (id, extra = '') => `https://web103.reachmee.com/ext/I001/1234/job?site=5&lang=UK&validator=${V}&job_id=${id}${extra}`;
const entry = { name: 'ExampleCo', careers_url: MAIN };

/** Template A: single-quoted attributes, date columns, one place column (col-9). */
function pageA(rows) {
  return `<html><body><script>rmi_snowplow("trackPageView", "", [{"pagetype":"Job list"}]);</script>
<table class='table jobsTableClass' id='jobsTable' ><caption>List</caption>
<thead><tr><th id='col-2'>Commission id</th><th id='col-1'>Job</th><th id='col-5'>Published</th><th id='col-6'>Published to</th><th id='col-9'>City</th></tr></thead>
<tbody>
${rows.map(([id, title, date, city, href]) => `<tr>
<td>${id}</td>
<td><a href='${href ?? job(id)}' class='btn btn-link'>${title}</a>
</td>
<td><span class='show-mobile'>Published:</span><span data-order="1" style="display:none">${date}</span> 01/01/2026</td>
<td>to</td>
<td>${city}</td>
</tr>`).join('')}</tbody>
</table></body></html>`;
}

/** Template B: double-quoted, no date column, the date is the link's title attribute. */
function pageB(rows) {
  return `<html><body><script>$(".jobsTableClass").dataTable({});</script>
<table id="jobsTable" class="jobsTableClass">
<thead><th id="col-1">Jobs</th><th id="col-6">Deadline</th></thead>
<tbody>
${rows.map(([id, title, date]) => `<tr class="jobs" id="${id}" onclick="document.location='${job(id)}'">
<td headers="col-1"><a href="${job(id)}" title="${date}">${title}</a></td>
<td headers="col-6">2027-01-01</td>
</tr>`).join('')}</tbody>
</table></body></html>`;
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

test('provider id', () => {
  assert.equal(reachmee.id, 'reachmee');
});

test('detect() claims the embed link and a job link of the same board, rebuilt from validated parts', () => {
  assert.deepEqual(reachmee.detect(entry), { url: MAIN });
  assert.deepEqual(reachmee.detect({ name: 'A', api: MAIN }), { url: MAIN });
  assert.deepEqual(reachmee.detect({ name: 'A', careers_url: `${MAIN}&rmpage=job&rmjob=7#x` }), { url: MAIN });
  assert.deepEqual(reachmee.detect({ name: 'A', careers_url: job(42) }), { url: MAIN });
  assert.deepEqual(reachmee.detect({ name: 'A', careers_url: `https://WEB7.reachmee.com/ext/I001/1234/main?site=5&validator=${V}` }), { url: `https://web7.reachmee.com/ext/I001/1234/main?site=5&validator=${V}&lang=UK` });
});

test('detect() rejects other hosts, http, spoofing, missing validator, bad parts and junk, without throwing', () => {
  const none = [
    { name: 'X', careers_url: `https://careers.example.com/ext/I001/1234/main?site=5&validator=${V}` },
    { name: 'X', careers_url: `http://web103.reachmee.com/ext/I001/1234/main?site=5&validator=${V}` },
    { name: 'X', careers_url: `https://web103.reachmee.com.evil.example/ext/I001/1234/main?site=5&validator=${V}` },
    { name: 'X', careers_url: `https://evil.example/web103.reachmee.com/ext/I001/1234/main?site=5&validator=${V}` },
    { name: 'X', careers_url: `https://user:pw@web103.reachmee.com/ext/I001/1234/main?site=5&validator=${V}` },
    { name: 'X', careers_url: 'https://web103.reachmee.com/ext/I001/1234/main?site=5' },
    { name: 'X', careers_url: 'https://web103.reachmee.com/ext/I001/1234/main?site=5&validator=zz' },
    { name: 'X', careers_url: `https://web103.reachmee.com/ext/I001/1234/main?site=x&validator=${V}` },
    { name: 'X', careers_url: `https://web103.reachmee.com/ext/I001/12x4/main?site=5&validator=${V}` },
    { name: 'X', careers_url: `https://web103.reachmee.com/ext/X001/1234/main?site=5&validator=${V}` },
    { name: 'X', careers_url: `https://web103.reachmee.com/ext/I001/1234/other?site=5&validator=${V}` },
    { name: 'X', careers_url: `https://web103.reachmee.com/ext/I001/1234/main?site=5&validator=${V}&lang=../x` },
    { name: 'X', careers_url: 'not a url' },
    { name: 'X', careers_url: null },
    { name: 'X', careers_url: 7 },
    { name: 'X' },
    null,
    undefined,
  ];
  for (const e of none) assert.equal(reachmee.detect(e), null, JSON.stringify(e));
  assert.equal(boardFromUrl(undefined), null);
});

test('fetch() reads the list page once with redirect: error and maps template A', async () => {
  const ctx = makeCtx(pageA([
    ['7192', 'Team Lead &amp; Planner', '2026-12-08', 'Exampletown'],
    ['7158', 'Bid Manager', '2026-12-03', 'Elsewhere'],
  ]));
  const jobs = await reachmee.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, MAIN);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].title, 'Team Lead & Planner', 'entities are decoded');
  assert.equal(jobs[0].url, job(7192));
  assert.equal(jobs[0].company, 'ExampleCo');
  assert.equal(jobs[0].location, 'Exampletown');
  assert.equal(jobs[0].postedAt, Date.UTC(2026, 11, 8));
});

test('template B: no date column, the date comes from the link title attribute', async () => {
  const jobs = await reachmee.fetch(entry, makeCtx(pageB([['11', 'Welder', '2026-12-08'], ['12', 'Cook', 'soon']])));
  assert.deepEqual(jobs.map((j) => j.title), ['Welder', 'Cook']);
  assert.equal(jobs[0].postedAt, Date.UTC(2026, 11, 8));
  assert.equal('postedAt' in jobs[1], false);
  assert.equal(jobs[0].location, '');
});

test('rows with a link to another board or host, no title, or a duplicate id are dropped', async () => {
  const foreign = 'https://web103.reachmee.com/ext/I001/9999/job?site=5&lang=UK&validator=' + V + '&job_id=1';
  const otherHost = 'https://evil.example/ext/I001/1234/job?site=5&lang=UK&validator=' + V + '&job_id=2';
  const jobs = await reachmee.fetch(entry, makeCtx(pageA([
    ['1', 'Other customer', '2026-12-01', 'X', foreign],
    ['2', 'Other host', '2026-12-01', 'X', otherHost],
    ['3', ' ', '2026-12-01', 'X'],
    ['4', 'Kept', '2026-12-01', 'X'],
    ['4', 'Kept twice', '2026-12-01', 'X'],
  ])));
  assert.deepEqual(jobs.map((j) => j.title), ['Kept']);
});

test('a job table without rows, or the empty-board page, is []; other pages throw', async () => {
  assert.deepEqual(await reachmee.fetch(entry, makeCtx(pageA([]))), []);
  const empty = `<html><script>$(".jobsTableClass").dataTable({});</script><script>$('#jobsTable').prepend("No open jobs");</script></html>`;
  assert.deepEqual(await reachmee.fetch(entry, makeCtx(empty)), []);
  await assert.rejects(reachmee.fetch(entry, makeCtx('<html><body>Welcome</body></html>')), /not a ReachMee job list/);
  await assert.rejects(reachmee.fetch(entry, makeCtx('')), /not a ReachMee job list/);
  await assert.rejects(reachmee.fetch(entry, makeCtx({ not: 'html' })), /expected an HTML page/);
  await assert.rejects(reachmee.fetch(entry, makeCtx(`<html><a href="${job(5)}">x</a></html>`)), /no job table/);
  const noRows = `<html><table id='jobsTable'><thead><th id='col-1'>Job</th></thead><tbody><tr><td><span>${job(5)}</span></td></tr></tbody></table></html>`;
  await assert.rejects(reachmee.fetch(entry, makeCtx(noRows)), /no row could be read/);
});

test('the board is checked before any request', async () => {
  const ctx = makeCtx(pageA([]));
  await assert.rejects(reachmee.fetch({ name: 'A', careers_url: 'https://careers.example.com/jobs' }, ctx), /no webNNN\.reachmee\.com/);
  await assert.rejects(reachmee.fetch({ name: 'A', api: 'https://web103.reachmee.com/ext/I001/1234/main?site=5' }, ctx), /no webNNN\.reachmee\.com/);
  assert.equal(ctx.calls.length, 0);
});

test('listingIdentity: provider / installation+customer+site / job_id', async () => {
  const [row] = await reachmee.fetch(entry, makeCtx(pageA([['7192', 'Planner', '2026-12-08', 'X']])));
  assert.deepEqual(row.listingIdentity, { ats_provider: 'reachmee', board_slug: 'I001/1234/5', posting_id: '7192' });
});

test('listingIdentity: the same job at a second URL is already seen (scan.mjs dedup)', async () => {
  const { isOfferSeen, markOfferSeen } = await import('../../scan.mjs');
  const [row] = parseReachmeeList(pageA([['7192', 'Planner', '2026-12-08', 'X']]), boardFromUrl(MAIN), 'A');
  const moved = { ...row, url: `https://web103.reachmee.com/ext/I001/1234/job?site=6&lang=SE&validator=${V}&job_id=7192` };
  assert.notEqual(row.url, moved.url);
  const seen = new Set();
  markOfferSeen(row, seen);
  assert.equal(isOfferSeen(moved, seen), true);
});

test('probe: ctx.maxPages issues one request, and a rejection propagates unwrapped', async () => {
  const ctx = makeCtx(pageA([]), { maxPages: 1 });
  await reachmee.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  const boom = Object.assign(new Error('budget reached'), { name: 'ProbePageBudgetReached', status: 599 });
  await assert.rejects(reachmee.fetch(entry, makeCtx(boom, { maxPages: 1 })), (e) => e === boom);
});

test('a job table without an explicit <tbody> is read; a table with links but unreadable rows still throws', async () => {
  const flat = pageA([['1', 'Planner', '2026-12-01', 'Oslo'], ['2', 'Cook', '2026-12-02', 'Bergen']]).replace('<tbody>', '').replace('</tbody>', '');
  const jobs = await reachmee.fetch(entry, makeCtx(flat));
  assert.deepEqual(jobs.map((j) => j.title), ['Planner', 'Cook']);
  const unreadable = `<html><table id='jobsTable'><tr><td><span>${job(5)}</span></td></tr></table></html>`;
  await assert.rejects(reachmee.fetch(entry, makeCtx(unreadable)), /no row could be read/);
  assert.deepEqual(await reachmee.fetch(entry, makeCtx(`<html><table id='jobsTable'><tr><td>No jobs</td></tr></table></html>`)), []);
});
