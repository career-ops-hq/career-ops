// tests/apify-concurrency-limit.test.mjs — a 402 from Apify's account-wide
// concurrency limit is back-pressure, not a broken entry.
//
// Apify answers 402 with "By launching this job you will exceed your limit of
// 5 concurrent Actor runs" when the account already has its maximum runs
// going. The scanner used to report that as a permanent failure for the entry,
// so a scan with more Apify entries than slots lost the surplus every time.
// The provider now waits for a slot (bounded by its own timeout_ms) and asks
// again. A 402 for another reason — an out-of-credit balance, say — must keep
// failing immediately: retrying cannot fix it.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { isConcurrencyLimitError, runActor } from '../plugins/apify/_apify.mjs';

const realFetch = globalThis.fetch;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const LIMIT_BODY = {
  error: {
    type: 'concurrent-runs-limit-exceeded',
    message: 'By launching this job you will exceed your limit of 5 concurrent Actor runs. Upgrade your plan or wait for some runs to finish.',
  },
};
const INSUFFICIENT_BODY = { error: { type: 'insufficient-funds', message: 'Insufficient funds' } };

afterEach(() => {
  globalThis.fetch = realFetch;
});

test('isConcurrencyLimitError separates the run limit from a 402 for other reasons', () => {
  assert.equal(isConcurrencyLimitError({ status: 402, message: `HTTP 402: ${JSON.stringify(LIMIT_BODY)}` }), true);
  assert.equal(isConcurrencyLimitError({ status: 402, message: `HTTP 402: ${JSON.stringify(INSUFFICIENT_BODY)}` }), false);
  assert.equal(isConcurrencyLimitError({ status: 429, message: 'concurrent limit exceeded' }), false);
  assert.equal(isConcurrencyLimitError(null), false);
});

test('a 402 concurrent-runs response waits for a free slot instead of failing the entry', async () => {
  let starts = 0;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/acts/owner~actor/runs')) {
      starts += 1;
      return starts === 1 ? json(LIMIT_BODY, 402) : json({ data: { id: 'run-1' } });
    }
    if (u.endsWith('/actor-runs/run-1')) return json({ data: { status: 'SUCCEEDED' } });
    if (u.endsWith('/actor-runs/run-1/dataset/items')) return json([{ title: 'Data Engineer' }]);
    throw new Error(`unexpected request in test: ${u}`);
  };

  const items = await runActor('owner/actor', {}, { token: 'test-token', timeoutMs: 5_000, concurrencyRetryMs: 1 });

  assert.deepEqual(items, [{ title: 'Data Engineer' }]);
  assert.equal(starts, 2, 'the run is started again once the slot is free');
});

test('a 402 that is not the concurrency limit still fails immediately', async () => {
  let starts = 0;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/acts/owner~actor/runs')) {
      starts += 1;
      return json(INSUFFICIENT_BODY, 402);
    }
    throw new Error(`unexpected request in test: ${String(url)}`);
  };

  await assert.rejects(
    () => runActor('owner/actor', {}, { token: 'test-token', timeoutMs: 5_000, concurrencyRetryMs: 1 }),
    /HTTP 402/,
  );
  assert.equal(starts, 1);
});

test('the wait is bounded by the run budget and names the configuration fix', async () => {
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/acts/owner~actor/runs')) return json(LIMIT_BODY, 402);
    throw new Error(`unexpected request in test: ${String(url)}`);
  };

  await assert.rejects(
    () => runActor('owner/actor', {}, { token: 'test-token', timeoutMs: 80, concurrencyRetryMs: 10 }),
    (err) => {
      assert.match(err.message, /concurrency limit/);
      assert.match(err.message, /provider_concurrency/);
      return true;
    },
  );
});
