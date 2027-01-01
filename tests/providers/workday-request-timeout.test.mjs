// tests/providers/workday-request-timeout.test.mjs — default CXS request timeout
// and precedence (entry.timeout_ms > CAREER_OPS_HTTP_TIMEOUT_MS > WORKDAY_REQUEST_TIMEOUT_MS).
//
// Run: node --test tests/providers/workday-request-timeout.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import workday, { WORKDAY_REQUEST_TIMEOUT_MS } from '../../providers/workday.mjs';
import { applyEntryTimeout } from '../../lib/entry-timeout.mjs';

const ENTRY = {
  name: 'TimeoutCo',
  careers_url: 'https://timeoutco.wd5.myworkdayjobs.com/jobs',
};

const makePosting = (id, locationsText = 'Boston, MA') => ({
  title: `Engineer ${id}`,
  externalPath: `/job/Boston/Engineer_R${id}`,
  locationsText,
  postedOn: 'Posted Today',
});

function withEnvTimeout(t, value) {
  const prev = process.env.CAREER_OPS_HTTP_TIMEOUT_MS;
  if (value === undefined) delete process.env.CAREER_OPS_HTTP_TIMEOUT_MS;
  else process.env.CAREER_OPS_HTTP_TIMEOUT_MS = value;
  t.after(() => {
    if (prev === undefined) delete process.env.CAREER_OPS_HTTP_TIMEOUT_MS;
    else process.env.CAREER_OPS_HTTP_TIMEOUT_MS = prev;
  });
}

test('workday.fetch defaults CXS POST and detail GET timeoutMs to WORKDAY_REQUEST_TIMEOUT_MS (25s)', async (t) => {
  withEnvTimeout(t, undefined);
  assert.equal(WORKDAY_REQUEST_TIMEOUT_MS, 25_000);

  const calls = [];
  await workday.fetch(ENTRY, {
    fetchJson: async (url, opts) => {
      calls.push({ url, method: opts.method || 'GET', timeoutMs: opts.timeoutMs });
      if (url.endsWith('/jobs')) {
        return { total: 1, jobPostings: [makePosting(101, '2 Locations')] };
      }
      return { jobPostingInfo: { location: 'Boston, MA', additionalLocations: ['Austin, TX'] } };
    },
    sleep: async () => {},
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].timeoutMs, 25_000);
  assert.equal(calls[1].method, 'GET');
  assert.equal(calls[1].timeoutMs, 25_000);
});

test('workday.fetch honors CAREER_OPS_HTTP_TIMEOUT_MS over the 25s default and ignores invalid env values', async (t) => {
  withEnvTimeout(t, '12000');

  const timeouts = [];
  const ctx = {
    fetchJson: async (_url, opts) => {
      timeouts.push(opts.timeoutMs);
      return { total: 1, jobPostings: [makePosting(102)] };
    },
    sleep: async () => {},
  };

  await workday.fetch(ENTRY, ctx);
  assert.equal(timeouts[0], 12_000);

  process.env.CAREER_OPS_HTTP_TIMEOUT_MS = 'not-a-number';
  await workday.fetch(ENTRY, ctx);
  assert.equal(timeouts[1], WORKDAY_REQUEST_TIMEOUT_MS);
});

test('workday.fetch honors entry.timeout_ms over CAREER_OPS_HTTP_TIMEOUT_MS and the 25s default', async (t) => {
  withEnvTimeout(t, '12000');

  const timeouts = [];
  const baseCtx = () => ({
    fetchJson: async (_url, opts) => {
      timeouts.push(opts.timeoutMs);
      return { total: 1, jobPostings: [makePosting(103)] };
    },
    sleep: async () => {},
  });

  // Direct provider call (without applyEntryTimeout wrapper)
  await workday.fetch({ ...ENTRY, timeout_ms: 45_000 }, baseCtx());
  assert.equal(timeouts[0], 45_000);

  // Wrapped via scan.mjs's applyEntryTimeout helper
  const entry = { ...ENTRY, timeout_ms: 60_000 };
  const wrappedCtx = applyEntryTimeout(baseCtx(), entry);
  await workday.fetch(entry, wrappedCtx);
  assert.equal(timeouts[1], 60_000);

  // Invalid entry.timeout_ms falls back to CAREER_OPS_HTTP_TIMEOUT_MS
  await workday.fetch({ ...ENTRY, timeout_ms: 0 }, baseCtx());
  assert.equal(timeouts[2], 12_000);
});

test('workday.enrichLocation uses WORKDAY_REQUEST_TIMEOUT_MS by default and honors CAREER_OPS_HTTP_TIMEOUT_MS', async (t) => {
  withEnvTimeout(t, undefined);

  const timeouts = [];
  const ctx = {
    fetchJson: async (_url, opts) => {
      timeouts.push(opts.timeoutMs);
      return { jobPostingInfo: { location: 'Boston, MA', additionalLocations: ['Austin, TX'] } };
    },
  };

  const job1 = {
    title: 'Engineer',
    url: 'https://timeoutco.wd5.myworkdayjobs.com/jobs/job/Boston/Engineer_R104',
    location: '2 Locations',
  };
  await workday.enrichLocation(job1, ctx);
  assert.equal(timeouts[0], WORKDAY_REQUEST_TIMEOUT_MS);

  process.env.CAREER_OPS_HTTP_TIMEOUT_MS = '15000';
  const job2 = {
    title: 'Engineer',
    url: 'https://timeoutco.wd5.myworkdayjobs.com/jobs/job/Boston/Engineer_R105',
    location: '2 Locations',
  };
  await workday.enrichLocation(job2, ctx);
  assert.equal(timeouts[1], 15_000);
});
