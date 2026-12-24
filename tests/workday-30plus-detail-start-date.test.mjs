// tests/workday-30plus-detail-start-date.test.mjs — a single-location Workday
// posting whose list row says "Posted 30+ Days Ago" has no postedAt, and the
// detail document's startDate was only read for multi-location placeholders.
// The provider spends one detail GET (inside the existing request cap) to date
// such a posting, but only when a --since window reaches past the bucket's
// minimum age, so the exact date decides whether the posting is in the window.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import workday, { resetWorkdayRetryBudgets } from '../providers/workday.mjs';

const BASE = 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Ext';
const entry = { name: 'Acme', api: `${BASE}/jobs`, careers_url: 'https://acme.wd5.myworkdayjobs.com/Ext' };

function page(postings) {
  return { total: postings.length, jobPostings: postings };
}

function makeCtx(listJson, details) {
  const calls = [];
  return {
    calls,
    ctx: {
      sleep: async () => {},
      fetchJson: async (url) => {
        calls.push(url);
        if (url === `${BASE}/jobs`) return listJson;
        const path = url.slice(BASE.length);
        if (details[path]) return details[path];
        const err = new Error('HTTP 404');
        err.status = 404;
        throw err;
      },
    },
  };
}

const realError = console.error;
beforeEach(() => { resetWorkdayRetryBudgets(); console.error = () => {}; });
afterEach(() => { console.error = realError; });

const OLD = {
  title: 'Lab Coordinator',
  externalPath: '/job/Austin-TX/Lab-Coordinator_JR10001',
  locationsText: 'Austin, TX',
  postedOn: 'Posted 30+ Days Ago',
};
const DAY = 86_400_000;
// A 90-day window reaches past "30+ Days Ago": the exact date decides.
const WIDE = () => Date.now() - 90 * DAY;

const FRESH = {
  title: 'Research Assistant',
  externalPath: '/job/Austin-TX/Research-Assistant_JR40000',
  locationsText: 'Austin, TX',
  postedOn: 'Posted 3 Days Ago',
};

test('a single-location "30+ Days Ago" posting is dated from its detail startDate under a wide --since', async () => {
  const { ctx, calls } = makeCtx(page([OLD]), {
    [OLD.externalPath]: { jobPostingInfo: { startDate: '2026-11-09', location: 'Austin, TX' } },
  });
  ctx.sinceMs = WIDE();
  const jobs = await workday.fetch(entry, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].postedAt, Date.UTC(2026, 10, 9));
  assert.equal(jobs[0].location, 'Austin, TX', 'the location is untouched');
  assert.equal(calls.filter((u) => u.endsWith(OLD.externalPath)).length, 1);
});

test('a posting already dated by its list row costs no detail request', async () => {
  const { ctx, calls } = makeCtx(page([FRESH]), {});
  const jobs = await workday.fetch(entry, ctx);
  assert.ok(jobs[0].postedAt > 0);
  assert.deepEqual(calls, [`${BASE}/jobs`]);
});

test('a detail document with no usable startDate leaves the posting undated', async () => {
  const { ctx } = makeCtx(page([OLD]), {
    [OLD.externalPath]: { jobPostingInfo: { startDate: 'soon' } },
  });
  ctx.sinceMs = WIDE();
  const jobs = await workday.fetch(entry, ctx);
  assert.equal(jobs[0].postedAt, undefined);
  assert.equal(jobs[0].minAgeDays, 30);
});

test('a 404 detail document keeps the posting, undated', async () => {
  const { ctx } = makeCtx(page([OLD]), {});
  ctx.sinceMs = WIDE();
  const jobs = await workday.fetch(entry, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].postedAt, undefined);
});

test('a title the scan drops gets no date request', async () => {
  const { ctx, calls } = makeCtx(page([OLD]), {});
  ctx.titleWanted = () => false;
  ctx.sinceMs = WIDE();
  await workday.fetch(entry, ctx);
  assert.deepEqual(calls, [`${BASE}/jobs`]);
});

const many = (n) => Array.from({ length: n }, (_, i) => ({
  ...OLD,
  title: `Lab Coordinator ${i}`,
  externalPath: `/job/Austin-TX/Lab-Coordinator_JR2${String(i).padStart(4, '0')}`,
}));

test('inverse: a scan with no --since window spends no date-only request', async () => {
  const { ctx, calls } = makeCtx(page(many(40)), {});
  const jobs = await workday.fetch(entry, ctx);
  assert.deepEqual(calls.filter((u) => u !== `${BASE}/jobs`), [], 'only list requests');
  assert.equal(jobs[0].postedAt, undefined, 'stays undated, with its minimum age');
  assert.equal(jobs[0].minAgeDays, 30);
});

test('inverse: a --since window inside the "30+" bucket spends no date-only request', async () => {
  const { ctx, calls } = makeCtx(page(many(40)), {});
  ctx.sinceMs = Date.now() - 14 * DAY;
  ctx.includeUndated = true;
  await workday.fetch(entry, ctx);
  assert.deepEqual(calls.filter((u) => u !== `${BASE}/jobs`), [], 'minAgeDays already places these outside the window');
});

// A full first page of "30+ Days Ago" rows has no dated posting, which used to
// stop pagination as a no-date board. Under a wide --since those rows can be
// dated from their detail, so the later pages must still be read.
function pagedCtx(pages, details) {
  const offsets = [];
  return {
    offsets,
    ctx: {
      sleep: async () => {},
      fetchJson: async (url, opts) => {
        if (url === `${BASE}/jobs`) {
          const offset = JSON.parse(opts.body).offset;
          offsets.push(offset);
          return pages[offset / 20] ?? { total: 40, jobPostings: [] };
        }
        const path = url.slice(BASE.length);
        if (details[path]) return details[path];
        const err = new Error('HTTP 404');
        err.status = 404;
        throw err;
      },
    },
  };
}
const oldRow = (n) => ({ ...OLD, title: `Lab Coordinator ${n}`, externalPath: `/job/Austin-TX/Lab-Coordinator_JR${n}` });
const fullPage = (from) => Array.from({ length: 20 }, (_, i) => oldRow(from + i));

test('a first page of only "30+ Days Ago" rows still paginates under a wide --since', async () => {
  const pages = [
    { total: 40, jobPostings: fullPage(100) },
    { total: 40, jobPostings: fullPage(200) },
  ];
  const { ctx, offsets } = pagedCtx(pages, {});
  ctx.sinceMs = WIDE();
  await workday.fetch(entry, ctx);
  // Offset 40 is the empty page that proves the end: the total is not trusted.
  assert.deepEqual(offsets, [0, 20, 40]);
});

test('inverse: a first page of only "30+ Days Ago" rows stops after page 0 when the --since window sits inside the bucket', async () => {
  const pages = [
    { total: 40, jobPostings: fullPage(100) },
    { total: 40, jobPostings: fullPage(200) },
  ];
  const { ctx, offsets } = pagedCtx(pages, {});
  ctx.sinceMs = Date.now() - 10 * DAY;
  await workday.fetch(entry, ctx);
  assert.deepEqual(offsets, [0]);
});

// Date-only reads are not placeholder resolutions: the placeholder summary line
// reports placeholders, and a missing date document is not a removed placeholder.
const PLACEHOLDER = {
  title: 'Field Engineer',
  externalPath: '/job/Multiple-Locations/Field-Engineer_JR50001',
  locationsText: '2 Locations',
  postedOn: 'Posted 30+ Days Ago',
};

function collectInfo(ctx) {
  const lines = [];
  ctx.info = (m) => lines.push(m);
  console.error = (m) => lines.push(String(m));
  return lines;
}

test('a first page made only of multi-location placeholders still paginates under a wide --since', async () => {
  const row = (n) => ({ ...PLACEHOLDER, title: `Field Engineer ${n}`, externalPath: `/job/Multiple-Locations/Field-Engineer_JR${n}` });
  const pages = [
    { total: 40, jobPostings: Array.from({ length: 20 }, (_, i) => row(600 + i)) },
    { total: 40, jobPostings: Array.from({ length: 20 }, (_, i) => row(700 + i)) },
  ];
  const { ctx, offsets } = pagedCtx(pages, {});
  ctx.sinceMs = WIDE();
  await workday.fetch(entry, ctx);
  // Offset 40 is the empty page that proves the end: the total is not trusted.
  assert.deepEqual(offsets, [0, 20, 40]);
});

test('a date-only 404 is not reported as a removed placeholder', async () => {
  const { ctx } = makeCtx(page([PLACEHOLDER, OLD]), {
    [PLACEHOLDER.externalPath]: { jobPostingInfo: { startDate: '2026-11-09', location: 'Austin, TX' } },
  });
  ctx.sinceMs = WIDE();
  const lines = collectInfo(ctx);
  await workday.fetch(entry, ctx);
  const summary = lines.find((l) => /multi-location placeholder/.test(l));
  assert.ok(summary, lines.join('\n'));
  assert.match(summary, /resolved 1 of 1 multi-location placeholder/);
  assert.doesNotMatch(summary, /no longer listed|unreadable/);
});

test('inverse: a placeholder 404 is still reported as removed', async () => {
  const { ctx } = makeCtx(page([PLACEHOLDER]), {});
  ctx.sinceMs = WIDE();
  const lines = collectInfo(ctx);
  await workday.fetch(entry, ctx);
  assert.match(lines.find((l) => /multi-location placeholder/.test(l)) ?? '', /1 posting\(s\) no longer listed \(404\)/);
});


test('a cap that leaves date-only rows unrequested is warned about, on a board with no placeholders', async () => {
  const rows = Array.from({ length: 205 }, (_, i) => oldRow(300000 + i));
  const pages = Array.from({ length: 11 }, (_, p) => ({ total: 205, jobPostings: rows.slice(p * 20, p * 20 + 20) }));
  const { ctx } = pagedCtx(pages, {});
  ctx.sinceMs = WIDE();
  const lines = collectInfo(ctx);
  await workday.fetch(entry, ctx);
  assert.ok(lines.some((l) => /5 .*undated.*200-request cap/.test(l) && l.startsWith('⚠️')), lines.join('\n'));
});

test('inverse: date-only rows all read inside the cap print no warning', async () => {
  const { ctx } = makeCtx(page(many(3)), {});
  ctx.sinceMs = WIDE();
  const lines = collectInfo(ctx);
  await workday.fetch(entry, ctx);
  assert.ok(!lines.some((l) => l.startsWith('⚠️') && /undated/.test(l)), lines.join('\n'));
});

