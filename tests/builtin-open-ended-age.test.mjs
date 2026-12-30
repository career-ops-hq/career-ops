// Built In's "30+ Days Ago" badge is a lower bound on the age, not a date.
// Reading it as exactly 30 days gave the posting a made-up postedAt, so
// `--posted-before` dropped a posting that could be months older. Workday
// reads its "Posted 30+ Days Ago" as no postedAt plus `minAgeDays` (#7514);
// Built In now does the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePostedAt, parseListPage } from '../providers/builtin.mjs';
import { buildPostedDateFilter, buildPostingAgeFilter } from '../scan.mjs';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const DAY = 86_400_000;

const card = (id, posted) => `
  <div><a href="/company/acme" class="z-1"><span>Acme</span></a></div>
  <h2><a href="/job/engineer/${id}" data-id="job-card-title" data-builtin-track-job-id="${id}">Engineer</a></h2>
  <div><i class="fa-regular fa-clock fs-xs text-gray-03"></i>${posted}</span></div>`;
const item = (id) => `{"@type":"ListItem","position":1,"name":"Engineer","url":"https://builtin.com/job/engineer/${id}"}`;
const page = (cards) => `<html><body>${cards.map(([id, posted]) => card(id, posted)).join('')}
  <script>{"itemListElement":[${cards.map(([id]) => item(id)).join(',')}]}</script></body></html>`;

test('"30+ Days Ago" gives no postedAt', () => {
  assert.equal(parsePostedAt('30+ Days Ago', NOW), undefined);
  assert.equal(parsePostedAt('Reposted 30+ Days Ago', NOW), undefined);
});

test('a closed count still reads as a date', () => {
  assert.equal(parsePostedAt('30 Days Ago', NOW), NOW - 30 * DAY);
  assert.equal(parsePostedAt('Reposted 3 Days Ago', NOW), NOW - 3 * DAY);
});

test('parseListPage carries the "30+" bound as minAgeDays, not a date', () => {
  const [open, closed] = parseListPage(page([['201', '30+ Days Ago'], ['202', '3 Days Ago']]), NOW);
  assert.equal(open.postedAt, undefined);
  assert.equal(open.minAgeDays, 30);
  assert.equal(closed.postedAt, NOW - 3 * DAY);
  assert.equal(closed.minAgeDays, undefined);
});

test('--posted-before keeps a "30+ Days Ago" posting, as it does for Workday', () => {
  const [job] = parseListPage(page([['201', '30+ Days Ago']]), NOW);
  const before = buildPostedDateFilter(null, '2026-11-01', NOW);
  assert.equal(before(job.postedAt, job.minAgeDays), true);
});

test('max_posting_age_days still drops a "30+ Days Ago" posting outside a shorter window', () => {
  const [job] = parseListPage(page([['201', '30+ Days Ago']]), NOW);
  assert.equal(buildPostingAgeFilter(14, NOW)(job.postedAt, job.minAgeDays), false);
  assert.equal(buildPostingAgeFilter(30, NOW)(job.postedAt, job.minAgeDays), true);
});
