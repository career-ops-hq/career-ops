// tests/workday-incremental-read.test.mjs — the Workday provider reads a board
// only down to the first page made entirely of postings scan-history already
// has (ctx.isKnownPosting), unless it is the board's full-read day
// (ctx.fullRead). The request count is the guard: an unchanged board must cost
// one request, not one per page, because every page re-read on every run is
// what a shared Cloudflare edge challenges, and a challenge refuses every
// Workday board for the rest of the run.
//
// What this does NOT catch: a tenant that does not sort newest-first, or that
// backdates a new posting below known ones (that posting is found on the
// board's next full-read day, not this run); and a stop page the real CXS
// API pads with postings this suite cannot model.
//
// Run: node --test tests/workday-incremental-read.test.mjs

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import workday, { resetWorkdayRetryBudgets, workdayDedupKey } from '../providers/workday.mjs';
import { boardTruncation } from '../lib/board-truncation.mjs';
import {
  boardRotationKey,
  isFullReadDay,
  knownPostingPredicate,
  observedKeyFn,
  resolveFullReadEveryDays,
} from '../lib/incremental-read.mjs';

const HOST = 'acme.wd5.myworkdayjobs.com';
const entry = {
  name: 'Acme',
  api: `https://${HOST}/wday/cxs/acme/careers/jobs`,
  careers_url: `https://${HOST}/careers`,
};
const PAGE = 20;
// A full read ends on the board's own proof (providers/_paginate.mjs), never
// on the reported total: Workday clamps `total` at the offset ceiling. A board
// that is an exact multiple of the page size therefore costs one more request,
// the empty page past its last posting. board(200) = 10 full pages + 1 empty.
const FULL_200 = 11;

const reqId = (n) => `R${String(n).padStart(7, '0')}`;
// Newest first: posting `total` is the newest, posting 1 the oldest.
const board = (total) => Array.from({ length: total }, (_, i) => {
  const n = total - i;
  return { title: `Analyst ${n}`, externalPath: `/job/USA/Analyst-${n}_${reqId(n)}`, locationsText: 'New York, NY' };
});

function fakeTenant(postings) {
  const calls = [];
  return {
    calls,
    fetchJson: async (url, opts = {}) => {
      if (opts.method !== 'POST') throw Object.assign(new Error('HTTP 404'), { status: 404 });
      const { offset, limit } = JSON.parse(opts.body);
      calls.push(offset);
      return { total: postings.length, facets: [], jobPostings: postings.slice(offset, offset + limit) };
    },
  };
}

// The predicate scan.mjs builds: scan-history keys under the provider's own
// stable id. Recorded under a DIFFERENT title slug than the board shows now,
// so a retitled posting must still read as known.
function knownUpTo(oldestKnownCount) {
  const keyOf = observedKeyFn([workday]);
  const keys = new Set();
  for (let n = 1; n <= oldestKnownCount; n++) {
    keys.add(keyOf(`https://${HOST}/careers/job/USA/Old-Title-${n}_${reqId(n)}`));
  }
  return knownPostingPredicate(keys, keyOf);
}

async function read(postings, extraCtx) {
  const tenant = fakeTenant(postings);
  const jobs = await workday.fetch(entry, { fetchJson: tenant.fetchJson, sleep: async () => {}, ...extraCtx });
  return { jobs, pages: tenant.calls.length, offsets: tenant.calls };
}

beforeEach(() => resetWorkdayRetryBudgets());

test('an unchanged board costs one request, not one per page', async () => {
  const postings = board(200); // 10 pages
  const { jobs, pages } = await read(postings, { isKnownPosting: knownUpTo(200) });
  assert.equal(pages, 1);
  assert.equal(jobs.length, PAGE);
  assert.ok(jobs.incrementalRead, 'the board reports it was read incrementally');
  assert.equal(boardTruncation(jobs), null, 'an incremental stop is not a partial read');
});

test('N new postings: paging stops at the first all-known page, with every new posting read', async () => {
  const postings = board(200);
  // 25 new = page 0 (20 new) + page 1 (5 new, 15 known); page 2 is all known.
  const { jobs, pages, offsets } = await read(postings, { isKnownPosting: knownUpTo(175) });
  assert.deepEqual(offsets, [0, 20, 40]);
  assert.equal(pages, 3);
  const urls = new Set(jobs.map((j) => j.url));
  for (let n = 176; n <= 200; n++) {
    assert.ok([...urls].some((u) => u.endsWith(`_${reqId(n)}`)), `new posting ${n} was read`);
  }
});

test('a page with one new posting among known ones does not stop the read', async () => {
  const postings = board(80);
  const known = knownUpTo(80);
  // Postings 80 (page 0) and 45 (page 1) are new; everything else is known.
  const fresh = new Set([reqId(80), reqId(45)]);
  const isKnownPosting = (job) => ![...fresh].some((id) => job.url.endsWith(`_${id}`)) && known(job);
  const { offsets } = await read(postings, { isKnownPosting });
  assert.deepEqual(offsets, [0, 20, 40]);
});

test('a new posting below the first all-known page is left for the full-read day', async () => {
  const postings = board(60);
  const known = knownUpTo(60);
  // Only posting 30 (page 1) is new, so page 0 is all known and the read stops
  // there. This is the backdated-posting case the rotation exists for.
  const isKnownPosting = (job) => !job.url.endsWith(`_${reqId(30)}`) && known(job);
  const { offsets } = await read(postings, { isKnownPosting });
  assert.deepEqual(offsets, [0]);
  const { offsets: full } = await read(postings, { isKnownPosting, fullRead: true });
  assert.deepEqual(full, [0, 20, 40, 60]); // 3 full pages + the empty page that proves the end
});

test('the full-read day reads every page', async () => {
  const { pages } = await read(board(200), { isKnownPosting: knownUpTo(200), fullRead: true });
  assert.equal(pages, FULL_200);
});

test('a caller with no predicate (scan-ats-full, verify-portals) keeps the full read', async () => {
  const { jobs, pages } = await read(board(200), {});
  assert.equal(pages, FULL_200);
  assert.equal(jobs.length, 200);
  assert.equal(jobs.incrementalRead, undefined);
});

test('a first scan of a board (nothing known) reads it all', async () => {
  const { pages } = await read(board(200), { isKnownPosting: knownUpTo(0) });
  assert.equal(pages, FULL_200);
});

test('the known key is the stable requisition id, not the URL slug', () => {
  const keyOf = observedKeyFn([workday]);
  const a = keyOf(`https://${HOST}/careers/job/USA/Old-Title_${reqId(7)}`);
  const b = workdayDedupKey({ url: `https://${HOST}/careers/job/Remote/New-Title_${reqId(7)}` });
  assert.ok(a);
  assert.equal(a, b);
  assert.equal(keyOf('https://boards.greenhouse.io/acme/jobs/123'), null, 'non-incremental providers contribute nothing');
});

test('rotation: over one cycle every board gets exactly one full-read day', () => {
  const every = 7;
  const days = Array.from({ length: every }, (_, i) => new Date(Date.UTC(2026, 11, 14 + i)).toISOString().slice(0, 10));
  for (let b = 0; b < 50; b++) {
    const key = boardRotationKey({ api: `https://t${b}.wd1.myworkdayjobs.com/wday/cxs/t${b}/Ext/jobs` }, 'workday');
    const hits = days.filter((d) => isFullReadDay(key, d, every));
    assert.equal(hits.length, 1, `${key} full-read days: ${hits.join(', ')}`);
  }
});

test('full_read_every_days: 1 turns incremental reads off; junk falls back to the default', () => {
  assert.equal(resolveFullReadEveryDays({ scan_history: { full_read_every_days: 1 } }), 1);
  assert.equal(isFullReadDay('x', '2026-12-15', 1), true);
  assert.equal(resolveFullReadEveryDays({ scan_history: { full_read_every_days: 'soon' } }), 7);
  assert.equal(resolveFullReadEveryDays({}), 7);
});
