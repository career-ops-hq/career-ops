// tests/workday-429-breaker.test.mjs — the Workday provider stops all Workday
// requests for the run once consecutive 429s span WORKDAY_BREAKER_HOSTS distinct
// tenant hosts, and logs Retry-After plus a body prefix once per host.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import workday, {
  resetWorkdayRetryBudgets,
  WORKDAY_BREAKER_HOSTS,
  workdayBreakerOpen,
} from '../providers/workday.mjs';

const entry = (host) => ({
  name: host,
  api: `https://${host}.wd1.myworkdayjobs.com/wday/cxs/${host}/Ext/jobs`,
  careers_url: `https://${host}.wd1.myworkdayjobs.com/Ext`,
});

function make429(headers = {}) {
  const err = new Error('HTTP 429 Too Many Requests');
  err.status = 429;
  err.retryAfter = headers.retryAfter ?? '5';
  err.body = headers.body ?? 'x'.repeat(300);
  return err;
}

function makeCtx(handler) {
  const calls = [];
  return {
    calls,
    ctx: {
      titleFilterPositive: ['AML'],
      sleep: async () => {},
      fetchJson: async (url, opts) => {
        calls.push(new URL(url).host);
        return handler(new URL(url).host, opts);
      },
    },
  };
}

let logs;
const realError = console.error;
const realLog = console.log;
beforeEach(() => {
  resetWorkdayRetryBudgets();
  logs = [];
  console.error = (...a) => logs.push(a.join(' '));
  console.log = () => {};
});
afterEach(() => {
  console.error = realError;
  console.log = realLog;
});

async function scan(ctx, host) {
  try {
    return await workday.fetch(entry(host), ctx);
  } catch (err) {
    return err;
  }
}

test('breaker threshold is 3 distinct tenant hosts', () => {
  assert.equal(WORKDAY_BREAKER_HOSTS, 3);
});

test('429s on N distinct hosts open the breaker and later tenants make no request', async () => {
  const { ctx, calls } = makeCtx(() => { throw make429(); });
  for (const h of ['alpha', 'bravo', 'charlie']) await scan(ctx, h);
  assert.equal(workdayBreakerOpen(), true);
  const before = calls.length;
  await scan(ctx, 'delta');
  assert.equal(calls.length, before, 'no request after the breaker opens');
  const lines = logs.filter((l) => l.includes('circuit breaker'));
  assert.equal(lines.length, 1, 'one clear breaker line');
});

test('a success between 429s resets the streak', async () => {
  const ok = { total: 0, jobPostings: [] };
  const { ctx } = makeCtx((host) => {
    if (host.startsWith('charlie.')) return ok;
    throw make429();
  });
  for (const h of ['alpha', 'bravo', 'charlie', 'delta', 'echo']) await scan(ctx, h);
  assert.equal(workdayBreakerOpen(), false);
});

test('repeated 429s on one host do not open the breaker', async () => {
  const { ctx } = makeCtx(() => { throw make429(); });
  await scan(ctx, 'alpha');
  await scan(ctx, 'alpha');
  await scan(ctx, 'alpha');
  assert.equal(workdayBreakerOpen(), false);
});

test('Retry-After and the first 200 body bytes are logged once per host', async () => {
  const { ctx } = makeCtx(() => { throw make429({ retryAfter: '17', body: 'A'.repeat(150) + 'B'.repeat(150) }); });
  await scan(ctx, 'alpha');
  await scan(ctx, 'alpha');
  const lines = logs.filter((l) => l.includes('Retry-After'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /alpha\.wd1\.myworkdayjobs\.com/);
  assert.match(lines[0], /Retry-After 17/);
  assert.ok(lines[0].includes('A'.repeat(150) + 'B'.repeat(50)));
  assert.ok(!lines[0].includes('B'.repeat(51)));
});

test('a retry in backoff does not send once the breaker has opened', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  let slowCalls = 0;
  const slow = {
    titleFilterPositive: ['AML'],
    sleep: async () => { await gate; },
    fetchJson: async () => { slowCalls++; throw make429({ retryAfter: '1' }); },
  };
  const pending = scan(slow, 'slow');
  await new Promise((r) => setTimeout(r, 20));
  const { ctx } = makeCtx(() => { throw make429(); });
  for (const h of ['b1', 'b2', 'b3']) await scan(ctx, h);
  assert.equal(workdayBreakerOpen(), true);
  const before = slowCalls;
  release();
  await pending;
  assert.equal(slowCalls, before);
});

test('detail enrichment stops once the tenant is skipped for the run', async () => {
  const sleeps = [];
  const ctx = {
    titleFilterPositive: ['AML'],
    sleep: async (ms) => { sleeps.push(ms); },
    fetchJson: async (url, opts) => {
      if (opts?.method === 'POST') {
        return {
          total: 6,
          jobPostings: Array.from({ length: 6 }, (_, i) => ({
            title: `AML Analyst ${i}`, externalPath: `/job/Multi/AML-Analyst_R${i}`, locationsText: '2 Locations',
          })),
        };
      }
      throw make429({ retryAfter: '120' });
    },
  };
  await scan(ctx, 'detail');
  assert.ok(logs.some((l) => l.includes('skipped for the rest of this run')));
  // 150 is INTER_PAGE_DELAY_MS in workday.mjs: enrichment pauses once between
  // detail requests and then stops, because the tenant is skipped.
  assert.equal(sleeps.filter((ms) => ms === 150).length, 1);
});
