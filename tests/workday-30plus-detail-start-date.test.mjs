// tests/workday-30plus-detail-start-date.test.mjs — a single-location Workday
// posting whose list row says "Posted 30+ Days Ago" has no postedAt, and the
// detail document's startDate was only read for multi-location placeholders.
// The provider now spends one detail GET (inside the existing request cap) to
// date such a posting.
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
const FRESH = {
  title: 'Research Assistant',
  externalPath: '/job/Austin-TX/Research-Assistant_JR40000',
  locationsText: 'Austin, TX',
  postedOn: 'Posted 3 Days Ago',
};

test('a single-location "30+ Days Ago" posting is dated from its detail startDate', async () => {
  const { ctx, calls } = makeCtx(page([OLD]), {
    [OLD.externalPath]: { jobPostingInfo: { startDate: '2026-11-09', location: 'Austin, TX' } },
  });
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
  const jobs = await workday.fetch(entry, ctx);
  assert.equal(jobs[0].postedAt, undefined);
  assert.equal(jobs[0].minAgeDays, 30);
});

test('a 404 detail document keeps the posting, undated', async () => {
  const { ctx } = makeCtx(page([OLD]), {});
  const jobs = await workday.fetch(entry, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].postedAt, undefined);
});

test('a title the scan drops gets no date request', async () => {
  const { ctx, calls } = makeCtx(page([OLD]), {});
  ctx.titleWanted = () => false;
  await workday.fetch(entry, ctx);
  assert.deepEqual(calls, [`${BASE}/jobs`]);
});
