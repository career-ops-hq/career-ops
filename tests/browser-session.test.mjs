// lib/browser-session.mjs: the shared headless page used for what plain HTTP
// could not read. A fake Chromium stands in, so nothing opens a browser or the
// network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserSession } from '../lib/browser-session.mjs';
import { isRateLimitedError } from '../lib/deferred-board-retry.mjs';

/** A browser whose page answers in-page requests from `answers`, in order. */
function fakeChromium({ answers = [], landsOn } = {}) {
  const seen = { launches: 0, closed: 0, contexts: [], gotos: [], requests: [], active: 0, overlapped: false };
  let url = 'about:blank';
  const page = {
    url: () => url,
    goto: async (target) => { seen.gotos.push(target); url = landsOn ?? target; },
    evaluate: async (_fn, request) => {
      seen.active++;
      if (seen.active > 1) seen.overlapped = true;
      await new Promise((resolve) => setImmediate(resolve));
      seen.active--;
      seen.requests.push(request);
      return { status: 200, ok: true, retryAfter: null, cfMitigated: null, body: '{}', ...answers.shift() };
    },
  };
  const chromium = {
    launch: async () => {
      seen.launches++;
      return {
        newContext: async (options) => { seen.contexts.push(options); return { newPage: async () => page }; },
        close: async () => { seen.closed++; },
      };
    },
  };
  return { seen, loadChromium: async () => chromium };
}

function session(fake, extra = {}) {
  return createBrowserSession({ loadChromium: fake.loadChromium, paceMs: 0, ...extra });
}

const API = 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Jobs/jobs';

test('Chromium starts on the first request only, once, and close() ends it', async () => {
  const fake = fakeChromium();
  const s = session(fake);
  assert.equal(s.started, false);
  await s.close();
  assert.equal(fake.seen.launches, 0, 'a session with nothing to read never starts a browser');
  await s.fetchJson(API);
  await s.fetchJson(API);
  assert.equal(fake.seen.launches, 1);
  assert.equal(fake.seen.gotos.length, 1, 'one landing page per site');
  assert.doesNotMatch(fake.seen.contexts[0].userAgent, /Headless/);
  await s.close();
  assert.equal(fake.seen.closed, 1);
});

test('a request goes out from the board page the provider names, without browser-owned headers', async () => {
  const fake = fakeChromium({ answers: [{ body: '{"total":3}' }] });
  const referer = 'https://acme.wd5.myworkdayjobs.com/Jobs';
  const out = await session(fake).fetchJson(API, {
    method: 'POST', body: '{"limit":20}',
    headers: { 'content-type': 'application/json', referer, 'User-Agent': 'x', origin: 'https://acme.wd5.myworkdayjobs.com' },
  });
  assert.deepEqual(out, { total: 3 });
  assert.deepEqual(fake.seen.gotos, [referer]);
  assert.deepEqual(fake.seen.requests[0].headers, { 'content-type': 'application/json' });
  assert.equal(fake.seen.requests[0].method, 'POST');
  assert.equal(fake.seen.requests[0].body, '{"limit":20}');
});

test('a landing page on another site is not used', async () => {
  const fake = fakeChromium();
  await session(fake).fetchJson(API, { landingUrl: 'https://elsewhere.example/' });
  assert.deepEqual(fake.seen.gotos, ['https://acme.wd5.myworkdayjobs.com/']);
});

test('a refusal in the browser reads as rate-limited, with Retry-After kept', async () => {
  const fake = fakeChromium({ answers: [{ status: 429, ok: false, retryAfter: '45', cfMitigated: 'challenge', body: '<html>' }] });
  await assert.rejects(session(fake).fetchJson(API), (err) => {
    assert.equal(err.status, 429);
    assert.equal(err.retryAfter, '45');
    assert.equal(isRateLimitedError(err), true);
    return true;
  });
});

test('one failed request does not stop the next one', async () => {
  const fake = fakeChromium({ answers: [{ status: 500, ok: false }, { body: '{"ok":1}' }] });
  const s = session(fake);
  await assert.rejects(s.fetchJson(API), /HTTP 500/);
  assert.deepEqual(await s.fetchJson(API), { ok: 1 });
});

test('requests run one at a time and are spaced', async () => {
  const fake = fakeChromium();
  let clock = 0;
  const slept = [];
  const s = session(fake, { paceMs: 1000, now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms; } });
  await Promise.all([s.fetchJson(API), s.fetchJson(API), s.fetchJson(API)]);
  assert.equal(fake.seen.overlapped, false);
  assert.equal(slept.length, 3, 'landing page first, then a wait before each request');
  assert.ok(slept.every((ms) => ms === 1000));
});

test('private and non-http addresses are refused before a browser starts', async () => {
  const fake = fakeChromium();
  const s = session(fake);
  for (const url of ['http://127.0.0.1/x', 'http://169.254.169.254/latest', 'file:///etc/passwd']) {
    await assert.rejects(s.fetchJson(url), (err) => Boolean(err.code));
    await assert.rejects(s.withPage(url, async () => 'read'), (err) => Boolean(err.code));
  }
  assert.equal(fake.seen.launches, 0);
});

test('a landing page that leaves the site sends nothing', async () => {
  const fake = fakeChromium({ landsOn: 'https://login.example/' });
  await assert.rejects(session(fake).fetchJson(API), (err) => err.code === 'left_origin');
  assert.equal(fake.seen.requests.length, 0);
});
