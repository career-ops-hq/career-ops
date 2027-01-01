// Regression coverage for providers/_http.mjs, _host-pacing.mjs, and _http-cache.mjs:
// - parseRetryAfterMs ignores whitespace/negative numeric headers instead of returning 0ms
// - fetchTextHead strictly enforces maxBytes on oversized chunks, !reader stubs, and UTF-8 boundaries
// - boolean config values cannot coerce to 1ms/1rpm in timeout/TTL/pacer resolvers
// - createPacer.acquire returns 0 without advancing nextAt when signal is already aborted
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchTextHead,
  fetchJsonWithRetry,
  parseRetryAfterMs,
  resolveDefaultTimeoutMs,
} from '../../providers/_http.mjs';
import {
  createPacer,
  resolveRequestsPerMinute,
} from '../../providers/_host-pacing.mjs';
import { resolveHttpCacheTtlMs } from '../../providers/_http-cache.mjs';

test('parseRetryAfterMs returns null on blank and negative numeric headers (no 0ms backoff bypass)', async () => {
  for (const raw of [null, undefined, '', '   ', '\t\n', '-5', '-120', '-0.5', -5, NaN, Infinity, -Infinity, true, false, 'not-a-date']) {
    assert.equal(parseRetryAfterMs(raw), null, `expected null for ${JSON.stringify(raw)}`);
  }

  assert.equal(parseRetryAfterMs('0'), 0);
  assert.equal(parseRetryAfterMs('5'), 5000);
  assert.equal(parseRetryAfterMs(' 2.5 '), 2500);
  assert.equal(parseRetryAfterMs('+3'), 3000);
  assert.equal(parseRetryAfterMs(4), 4000);

  const futureDate = new Date(Date.now() + 60_000).toUTCString();
  const delta = parseRetryAfterMs(futureDate);
  assert.ok(delta !== null && delta > 30_000 && delta <= 61_000, `unexpected future delta ${delta}`);
  assert.equal(parseRetryAfterMs('Wed, 21 Oct 2015 07:28:00 GMT'), 0);

  // Verify withRetry falls back to exponential backoff rather than 0ms when Retry-After is "-5"
  const sleeps = [];
  let calls = 0;
  const ctx = {
    sleep: async (ms) => { sleeps.push(ms); },
    fetchJson: async () => {
      calls++;
      if (calls === 1) {
        const err = new Error('HTTP 429 Too Many Requests');
        err.status = 429;
        err.retryAfter = '-5';
        throw err;
      }
      return { ok: true };
    },
  };
  const res = await fetchJsonWithRetry(ctx, 'https://example.com/jobs', {}, { retries: 2, baseDelayMs: 500, maxDelayMs: 4000 });
  assert.deepEqual(res, { ok: true });
  assert.equal(sleeps.length, 1);
  assert.ok(sleeps[0] >= 500, `expected exponential backoff >= 500ms, got ${sleeps[0]}ms`);
});

test('fetchTextHead enforces maxBytes on oversized stream chunks, UTF-8 boundaries, and !reader responses', async () => {
  const realFetch = globalThis.fetch;
  try {
    let cancelled = false;
    globalThis.fetch = async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('A'.repeat(1024)));
        controller.enqueue(new TextEncoder().encode('B'.repeat(1024)));
      },
      cancel() { cancelled = true; },
    }), { status: 200 });

    const head = await fetchTextHead('https://example.com/careers', { maxBytes: 128 });
    assert.equal(Buffer.byteLength(head, 'utf8'), 128);
    assert.equal(head, 'A'.repeat(128));
    assert.equal(cancelled, true, 'stream body should be cancelled after reaching maxBytes');

    // Multi-byte UTF-8 boundary ('abcd😀' = 4 + 4 bytes; cutting at 6 must drop partial emoji cleanly)
    globalThis.fetch = async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('abcd😀tail'));
        controller.close();
      },
    }), { status: 200 });
    const utf8StreamHead = await fetchTextHead('https://example.com/utf8', { maxBytes: 6 });
    assert.equal(utf8StreamHead, 'abcd');
    assert.ok(!utf8StreamHead.includes('\uFFFD'));

    // Non-stream response stub without .body.getReader() must still cap by UTF-8 bytes
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: null,
      text: async () => 'abcd😀tail',
    });
    const noReaderHead = await fetchTextHead('https://example.com/stub', { maxBytes: 6 });
    assert.equal(noReaderHead, 'abcd');
    assert.ok(!noReaderHead.includes('\uFFFD'));

    // Invalid maxBytes rejects eagerly instead of returning empty text or misbehaving
    for (const bad of [0, -1, NaN, 'abc', true]) {
      await assert.rejects(fetchTextHead('https://example.com/bad', { maxBytes: bad }), TypeError);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('config resolvers reject booleans and treat whitespace requests_per_minute as unset', () => {
  assert.equal(resolveDefaultTimeoutMs(true), 10_000);
  assert.equal(resolveDefaultTimeoutMs(false), 10_000);
  assert.equal(resolveHttpCacheTtlMs(true), 900_000);
  assert.equal(resolveHttpCacheTtlMs(false), 900_000);

  const warnings = [];
  assert.equal(resolveRequestsPerMinute('   ', (m) => warnings.push(m), 'workday'), null);
  assert.equal(warnings.length, 0, 'blank string must not emit warning');
  assert.equal(resolveRequestsPerMinute(true, (m) => warnings.push(m), 'workday'), null);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /NOT paced/);
});

test('createPacer.acquire returns early for pre-aborted signals without reserving a slot', async () => {
  let t = 1_000_000;
  const pacer = createPacer({ requestsPerMinute: 60, now: () => t, sleep: async (ms) => { t += ms; } });
  const aborted = new AbortController();
  aborted.abort();

  assert.equal(await pacer.acquire(aborted.signal), 0);
  assert.equal(await pacer.acquire(aborted.signal), 0);

  // First live caller should start immediately (wait === 0) because aborted callers consumed no slots
  assert.equal(await pacer.acquire(), 0);
  assert.equal(pacer.stats().requests, 1);
});
