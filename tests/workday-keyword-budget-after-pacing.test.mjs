// A keyword term waits INTER_PAGE_DELAY_MS before its first page. When the soft
// time budget runs out during that wait, the term must not send its request.
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import workday, { resetWorkdayRetryBudgets, WORKDAY_SOFT_BUDGET_MS } from '../providers/workday.mjs';

const BASE = 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Ext';
const entry = {
  name: 'Acme',
  api: `${BASE}/jobs`,
  careers_url: 'https://acme.wd5.myworkdayjobs.com/Ext',
  keywords: ['analyst', 'engineer'],
};

const realError = console.error;
beforeEach(() => { resetWorkdayRetryBudgets(); console.error = () => {}; });
afterEach(() => { console.error = realError; mock.restoreAll(); });

function run(sleepAdvancesMs) {
  let now = 1_000_000;
  mock.method(Date, 'now', () => now);
  const searches = [];
  const ctx = {
    sleep: async () => { now += sleepAdvancesMs; },
    fetchJson: async (url, opts) => {
      searches.push(JSON.parse(opts.body).searchText);
      return { total: 1, jobPostings: [{ title: 'Analyst', externalPath: '/job/Austin-TX/Analyst_R1', locationsText: 'Austin, TX', postedOn: 'Posted Today' }] };
    },
  };
  return workday.fetch(entry, ctx).then(() => searches);
}

test('a term whose pacing delay crosses the soft time budget sends no request', async () => {
  assert.deepEqual(await run(WORKDAY_SOFT_BUDGET_MS + 1), ['analyst']);
});

test('inverse: a pacing delay inside the budget still queries every term', async () => {
  assert.deepEqual(await run(150), ['analyst', 'engineer']);
});
