// tests/http-error-message.test.mjs — a failed request's message is the
// status and its reason phrase. A bot-check page says nothing useful and can carry
// the caller's IP address, so it stays out of the message. The body is still on
// err.body for a provider that parses it (providers/glints.mjs does).

import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { fetchJson } from '../providers/_http.mjs';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

async function failure(body, init) {
  globalThis.fetch = async () => new Response(body, init);
  try {
    await fetchJson('https://example.com/api');
  } catch (err) {
    return err;
  }
  assert.fail('fetchJson resolved');
}

test('the message is the status and reason phrase, and the page is on err.body', async () => {
  const page = '<!DOCTYPE html><html><body>Security Check. Support ID: 00000000. Client IP: 203.0.113.42</body></html>';
  const err = await failure(page, { status: 429, statusText: 'Too Many Requests', headers: { 'retry-after': '7' } });
  assert.equal(err.message, 'HTTP 429 Too Many Requests');
  assert.equal(err.status, 429);
  assert.equal(err.body, page);
  assert.equal(err.retryAfter, '7');
});

test('without a reason phrase the message is the status alone', async () => {
  assert.equal((await failure('irrelevant', { status: 503 })).message, 'HTTP 503');
});
