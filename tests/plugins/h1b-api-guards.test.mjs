// tests/plugins/h1b-api-guards.test.mjs — offline security regression tests
// for plugins/h1b-sponsor/lib/api.mjs: CRLF token checks, timeout/maxRedirects
// clamping, unread 3xx stream cancellation, and credentialed redirect rejection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchWithTimeout, searchEmployers } from '../../plugins/h1b-sponsor/lib/api.mjs';

test('fetchWithTimeout cancels unread redirect bodies, clamps invalid timeoutMs/maxRedirects, and blocks credentialed redirects', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  let cancelled = false;
  globalThis.fetch = async () => {
    const stream = new ReadableStream({
      cancel() { cancelled = true; },
    });
    return new Response(stream, {
      status: 302,
      headers: { location: 'https://user:secret@api.surakshith.com/immigration/v1/other' },
    });
  };

  await assert.rejects(
    fetchWithTimeout('https://api.surakshith.com/immigration/v1/employers', {
      allowedOrigins: ['https://api.surakshith.com'],
      timeoutMs: 2_147_483_648,
      maxRedirects: Number.NaN,
    }),
    (err) => err.code === 'REDIRECT_OFF_HOST',
  );
  assert.equal(cancelled, true);

  let hops = 0;
  globalThis.fetch = async () => {
    hops += 1;
    return new Response('', {
      status: 302,
      headers: { location: `https://api.surakshith.com/immigration/v1/hop-${hops}` },
    });
  };
  await assert.rejects(
    fetchWithTimeout('https://api.surakshith.com/immigration/v1/start', {
      allowedOrigins: ['https://api.surakshith.com'],
      maxRedirects: Number.NaN,
    }),
    (err) => err.code === 'REDIRECT_LOOP',
  );
  assert.equal(hops, 4);
});

test('searchEmployers rejects CRLF/NUL tokens and avoids 1ms abort on out-of-range timeoutMs', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  await assert.rejects(
    searchEmployers('Acme Corp', { token: 'bad\r\ntoken' }),
    /control characters/,
  );

  let seenAbort = null;
  globalThis.fetch = async (_url, init) => {
    await new Promise((r) => setTimeout(r, 25));
    seenAbort = init.signal.aborted;
    return new Response(JSON.stringify({ total: 0, results: [] }), { status: 200 });
  };
  const out = await searchEmployers('Acme Corp', { token: 'ok-token', timeoutMs: 2_147_483_648 });
  assert.equal(seenAbort, false);
  assert.deepEqual(out, { total: 0, results: [] });
});
