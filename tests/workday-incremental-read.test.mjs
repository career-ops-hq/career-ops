// tests/workday-incremental-read.test.mjs — the Workday provider reads a board
// only down to the first page made entirely of postings the caller says are
// covered (ctx.isKnownPosting), and says what each read proves
// (jobs.boardRead). Below that, the coverage record that decides when a caller
// may say so (lib/incremental-read.mjs openBoardCoverage).
//
// The request count is the guard: an unchanged board must cost one request, not
// one per page, because every page re-read on every run is what a shared
// Cloudflare edge challenges, and a challenge refuses every Workday board for
// the rest of the run.
//
// What this does NOT catch: a tenant that does not sort newest-first, or that
// backdates a new posting below known ones (that posting is found on the
// board's next full read, not this run); and a stop page the real CXS
// API pads with postings this suite cannot model.
//
// Run: node --test tests/workday-incremental-read.test.mjs

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import workday, { resetWorkdayRetryBudgets } from '../providers/workday.mjs';
import { boardTruncation } from '../lib/board-truncation.mjs';
import {
  boardRotationKey,
  isFullReadDay,
  openBoardCoverage,
  postingKey,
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

// Covered under a DIFFERENT title slug than the board shows now, so a retitled
// posting must still read as known.
const oldUrl = (n) => `https://${HOST}/careers/job/USA/Old-Title-${n}_${reqId(n)}`;
function knownUpTo(count) {
  const keys = new Set(Array.from({ length: count }, (_, i) => postingKey(workday, oldUrl(i + 1))));
  return (job) => keys.has(postingKey(workday, job.url));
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
  assert.equal(jobs.boardRead, 'known-stop');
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

test('a new posting below the first all-known page is left for the next full read', async () => {
  const postings = board(60);
  const known = knownUpTo(60);
  // Only posting 30 (page 1) is new, so page 0 is all known and the read stops
  // there. This is the backdated-posting case the rotation exists for.
  const isKnownPosting = (job) => !job.url.endsWith(`_${reqId(30)}`) && known(job);
  const { offsets } = await read(postings, { isKnownPosting });
  assert.deepEqual(offsets, [0]);
  const { offsets: full } = await read(postings, {});
  assert.deepEqual(full, [0, 20, 40, 60]); // 3 full pages + the empty page that proves the end
});

test('a caller with no predicate (scan-ats-full, verify-portals) keeps the full read', async () => {
  const { jobs, pages } = await read(board(200), {});
  assert.equal(pages, FULL_200);
  assert.equal(jobs.length, 200);
  assert.equal(jobs.boardRead, 'whole');
});

test('a first scan of a board (nothing known) reads it all', async () => {
  const { pages } = await read(board(200), { isKnownPosting: knownUpTo(0) });
  assert.equal(pages, FULL_200);
});

test('the posting key is the stable requisition id, not the URL slug', () => {
  const a = postingKey(workday, oldUrl(7));
  assert.ok(a);
  assert.equal(a, postingKey(workday, `https://${HOST}/careers/job/USA/New-Title_${reqId(7)}`));
  assert.equal(postingKey({ ...workday, incremental: false }, oldUrl(7)), null);
});

test('a read that left anything unread proves nothing', async () => {
  const postings = board(80);
  const failing = async (url, opts) => {
    const { offset, limit } = JSON.parse(opts.body);
    if (offset >= 20) throw Object.assign(new Error('HTTP 403'), { status: 403 });
    return { total: 80, facets: [], jobPostings: postings.slice(offset, offset + limit) };
  };
  const cut = await workday.fetch(entry, { fetchJson: failing, sleep: async () => {} });
  assert.equal(cut.length, PAGE);
  assert.equal(cut.boardRead, undefined, 'a failed page');
  const tenant = fakeTenant(postings);
  const sample = await workday.fetch({ ...entry, max_pages: 2 }, { fetchJson: tenant.fetchJson, sleep: async () => {} });
  assert.equal(sample.boardRead, undefined, 'the entry own max_pages sample');
  const probe = await workday.fetch(entry, { fetchJson: tenant.fetchJson, sleep: async () => {}, maxPages: 1 });
  assert.equal(probe.boardRead, undefined, 'a health probe');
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

// ── The coverage record ──────────────────────────────────────────────
const DAY = '2026-12-15';
const plusDays = (n) => new Date(Date.parse(DAY) + n * 86_400_000).toISOString().slice(0, 10);
// A board whose rotation day is none of the days used below.
const quiet = Array.from({ length: 200 }, (_, i) => ({ name: 'Acme', careers_url: `https://t${i}.wd5.myworkdayjobs.com/careers` }))
  .find((e) => [0, 1, 2, 3].every((d) => !isFullReadDay(boardRotationKey(e, 'workday'), plusDays(d), 7)));

function run(data, { today = DAY, since = null, historySize = 100, settings = { a: 1 }, due = () => [], everyDays = 7 } = {}) {
  const store = { forProvider: () => ({ get: (k) => data.get(k), set: (k, v) => data.set(k, JSON.parse(JSON.stringify(v))) }), save: async () => {} };
  return openBoardCoverage({
    store, today, everyDays, since, historySize, settingsOf: () => settings,
    dueUrls: due,
  });
}
const readOf = (boardRead, ns) => Object.assign(ns.map((n) => ({ url: oldUrl(n) })), boardRead ? { boardRead } : {});
async function covered(opts) {
  const data = new Map();
  const c = run(data, opts);
  assert.equal(c.knownPostings(quiet, workday), null, 'no record: full read');
  c.noteRead(quiet, workday, readOf('whole', [1, 2, 3]));
  await c.commit({ historySize: 100, undecidedUrls: [] });
  return data;
}

test('coverage: a committed whole read covers its postings and no others', async () => {
  const known = run(await covered(), { today: plusDays(1) }).knownPostings(quiet, workday);
  assert.ok(known({ url: oldUrl(2) }));
  assert.ok(!known({ url: oldUrl(4) }));
});

test('coverage: every way the proof can lapse gives a full read', async () => {
  const lapses = {
    'changed settings': { settings: { a: 2 } },
    'an earlier date bound': { since: '2026-12-01' },
    'no date bound': { since: null },
    'history shrank': { historySize: 99 },
    'a covered posting came due': { due: () => [oldUrl(3)] },
    'a cycle without a full read': { today: plusDays(7) },
    'a clock set back': { today: plusDays(-1) },
    'incremental reads off': { everyDays: 1 },
  };
  const base = { today: plusDays(1), since: '2026-12-11' };
  const data = await covered({ since: '2026-12-10' });
  assert.ok(run(data, base).knownPostings(quiet, workday), 'the baseline stands');
  for (const [why, change] of Object.entries(lapses)) {
    assert.equal(run(data, { ...base, ...change }).knownPostings(quiet, workday), null, why);
  }
  assert.ok(run(data, { ...base, due: () => [oldUrl(9)] }).knownPostings(quiet, workday), 'a due posting this board does not list');
});

test('coverage: a posting still due after a whole read is not read again for it, one taken up is', async () => {
  // Posting 2 stays due (another rule keeps it out); posting 3 was due and the
  // read took it up, so when it comes due again it counts again.
  let calls = 0;
  const data = await covered({ due: () => (calls++ === 0 ? [oldUrl(2), oldUrl(3)] : [oldUrl(2)]) });
  assert.ok(run(data, { due: () => [oldUrl(2)] }).knownPostings(quiet, workday));
  assert.equal(run(data, { due: () => [oldUrl(2), oldUrl(3)] }).knownPostings(quiet, workday), null);
});

test('coverage: partial, uncommitted and undecided reads leave the old record as it was', async () => {
  const data = await covered();
  const before = JSON.stringify([...data]);
  const next = () => { const c = run(data, { today: plusDays(1) }); c.knownPostings(quiet, workday); return c; };
  const partial = next();
  partial.noteRead(quiet, workday, readOf(undefined, [4, 5]));
  await partial.commit({ historySize: 120, undecidedUrls: [] });
  assert.equal(JSON.stringify([...data]), before, 'partial');
  next().noteRead(quiet, workday, readOf('known-stop', [4, 3]));
  assert.equal(JSON.stringify([...data]), before, 'a run that died before commit');
  const undecided = next();
  undecided.noteRead(quiet, workday, readOf('known-stop', [4, 3]));
  await undecided.commit({ historySize: 120, undecidedUrls: [oldUrl(4)] });
  assert.equal(JSON.stringify([...data]), before, 'undecided');
});

test('coverage: a known-stop extends the record but keeps the day of the last whole read', async () => {
  const data = await covered();
  const c = run(data, { today: plusDays(2) });
  c.knownPostings(quiet, workday);
  c.noteRead(quiet, workday, readOf('known-stop', [4, 3]));
  await c.commit({ historySize: 120, undecidedUrls: [] });
  const [record] = data.values();
  assert.equal(record.read_on, DAY);
  const known = run(data, { today: plusDays(3), historySize: 120 }).knownPostings(quiet, workday);
  for (const n of [1, 2, 3, 4]) assert.ok(known({ url: oldUrl(n) }), `posting ${n}`);
});
