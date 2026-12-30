// lib/browser-session.mjs: the shared headless page used for what plain HTTP
// could not read. A fake Chromium stands in, so nothing opens a browser or the
// network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserSession } from '../lib/browser-session.mjs';
import { configureHostPacing, pacerForHost, resetHostPacing } from '../providers/_host-pacing.mjs';
import { fakeCdpContext } from './helpers/fake-cdp.mjs';
import { isRateLimitedError, isRetryableInBrowser } from '../lib/deferred-board-retry.mjs';

/** A browser whose page answers in-page requests from `answers`, in order. */
function fakeChromium({ answers = [], landsOn } = {}) {
  const seen = { launches: 0, closed: 0, contexts: [], gotos: [], requests: [], active: 0, overlapped: false };
  let url = 'about:blank';
  const page = {
    url: () => url,
    goto: async (target) => { seen.gotos.push(target); url = landsOn ?? target; },
    context: fakeCdpContext(async (_fn, request) => {
      seen.active++;
      if (seen.active > 1) seen.overlapped = true;
      await new Promise((resolve) => setImmediate(resolve));
      seen.active--;
      seen.requests.push(request);
      return { status: 200, ok: true, retryAfter: null, cfMitigated: null, body: '{}', ...answers.shift() };
    }),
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
  const fake = fakeChromium({ answers: [{ status: 429, ok: false, retryAfter: '45', body: '<html>' }, { status: 429, ok: false, cfMitigated: 'challenge', body: '' }] });
  const s = session(fake);
  await assert.rejects(s.fetchJson(API), (err) => {
    assert.equal(err.status, 429);
    assert.equal(err.retryAfter, '45');
    assert.equal(isRateLimitedError(err), true);
    assert.equal(isRetryableInBrowser(err), true);
    return true;
  });
  await assert.rejects(s.fetchJson(API), (err) => err.code === 'bot_challenge' && !isRetryableInBrowser(err), 'a challenge is not a rate limit');
});

test('a CAPTCHA page as the API answer is final, whatever its status and headers', async () => {
  const wall = '<html><head><title>Just a moment...</title></head><body>Checking</body></html>';
  const asks = '<title>Acme</title><body><p>Please verify that you are human</p></body>';
  const s = session(fakeChromium({ answers: [{ status: 429, ok: false, body: wall }, { status: 403, ok: false, body: asks }, { body: wall }, { body: '<p>unmarked</p>', cfMitigated: 'challenge' }, { status: 429, ok: false, body: '<title>Too Many Requests</title>' }, { body: '<p>not JSON' }] }));
  for (let i = 0; i < 4; i++) await assert.rejects(s.fetchJson(API), (err) => err.code === 'bot_challenge' && !isRetryableInBrowser(err));
  await assert.rejects(s.fetchJson(API), (err) => err.code === undefined && isRetryableInBrowser(err), 'a plain 429 is waited out');
  await assert.rejects(s.fetchJson(API), SyntaxError);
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

test('a browser whose page cannot be set up is closed, and the next read starts a new one', async () => {
  const seen = { launched: 0, closed: 0 };
  const good = fakeChromium();
  const s = createBrowserSession({ paceMs: 0, loadChromium: async () => {
    seen.launched++;
    if (seen.launched > 1) return good.loadChromium();
    return { launch: async () => ({ newContext: async () => { throw new Error('context failed'); }, close: async () => { seen.closed++; } }) };
  } });
  await assert.rejects(s.fetchJson(API), /context failed/);
  assert.equal(seen.closed, 1);
  assert.equal(s.started, true, 'Chromium itself did start');
  assert.deepEqual(await s.fetchJson(API), {});
});

/** A session whose in-page function really runs, against a stubbed fetch. */
async function inPage(response, opts) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, { signal }) => response(signal);
  let url = 'about:blank';
  const page = { url: () => url, goto: async (target) => { url = target; }, context: fakeCdpContext((fn, request) => fn(request)) };
  try {
    return await createBrowserSession({ paceMs: 0, loadChromium: async () => ({ launch: async () => ({ newContext: async () => ({ newPage: async () => page }), close: async () => {} }) }) }).fetchText(API, opts);
  } finally {
    globalThis.fetch = realFetch;
  }
}
/** An endless body that counts what was pulled from it. */
const endless = (pulled) => new ReadableStream({ pull(c) { pulled.bytes += 1000; c.enqueue(new Uint8Array(1000).fill(97)); }, cancel() { pulled.cancelled = true; } });

test('the body is read whole under the limit and dropped as soon as it passes it', async () => {
  assert.equal(await inPage(() => new Response('caf\u00e9')), 'caf\u00e9');
  assert.equal(await inPage(() => new Response(null, { status: 204 })), '');
  const pulled = { bytes: 0 };
  await assert.rejects(inPage(() => new Response(endless(pulled)), { maxBytes: 5000 }), (err) => err.code === 'response_too_large');
  assert.equal(pulled.cancelled, true);
  assert.ok(pulled.bytes < 10_000, `${pulled.bytes} bytes read`);
  const error = { bytes: 0 };
  await assert.rejects(inPage(() => new Response(endless(error), { status: 503 })), (err) => err.status === 503 && err.body.length > 0);
  assert.equal(error.cancelled, true);
});

test('a 429 whose body never arrives still reads as rate-limited, with Retry-After', async () => {
  const stalled = (signal) => new Response(new ReadableStream({ start(c) { signal.addEventListener('abort', () => c.error(new Error('aborted'))); } }), { status: 429, headers: { 'retry-after': '45' } });
  const statuses = [];
  await assert.rejects(inPage(stalled, { timeoutMs: 20, onResponse: (r) => statuses.push(r.status) }), (err) => err.status === 429 && err.retryAfter === '45' && isRateLimitedError(err));
  assert.deepEqual(statuses, [429]);
});

/** A page that shows `titles` in turn, one per load, and may report a navigation. */
function shownPage({ titles = [], text = '', goesTo, response = null } = {}) {
  const seen = { gotos: 0, requests: 0 };
  let url = 'about:blank';
  let onRequest = () => {};
  const page = {
    url: () => url,
    on: (_event, fn) => { onRequest = fn; },
    mainFrame: () => page,
    title: async () => titles[Math.min(seen.gotos, titles.length) - 1] ?? 'Jobs',
    innerText: async () => text,
    goto: async (target) => {
      seen.gotos++;
      if (goesTo) {
        onRequest({ url: () => goesTo, isNavigationRequest: () => true, frame: () => page });
        throw new Error('net::ERR_TUNNEL_CONNECTION_FAILED');
      }
      url = target;
      return response;
    },
    context: fakeCdpContext(async () => { seen.requests++; return { status: 200, ok: true, body: '{}' }; }),
  };
  const s = createBrowserSession({ paceMs: 0, loadChromium: async () => ({ launch: async () => ({ newContext: async () => ({ newPage: async () => page }), close: async () => {} }) }) });
  return { s, seen };
}

test('a CAPTCHA on the landing page stops before the request, and the next read loads the page again', async () => {
  const { s, seen } = shownPage({ titles: ['Access to this page has been denied', 'Jobs'] });
  await assert.rejects(s.fetchJson(API), (err) => err.code === 'bot_challenge');
  assert.equal(seen.requests, 0);
  assert.deepEqual(await s.fetchJson(API), {});
  assert.equal(seen.gotos, 2);
  await s.close();
  const held = shownPage({ text: 'Press & Hold to confirm you are a human' });
  await assert.rejects(held.s.fetchJson(API), (err) => err.code === 'bot_challenge');
  await held.s.close();
});

test('a Cloudflare challenge on the landing page stops there; a plain 429 landing page does not', async () => {
  const titled = shownPage({ titles: ['Just a moment...'], text: 'Checking' });
  await assert.rejects(titled.s.fetchJson(API), (err) => err.code === 'bot_challenge');
  const header = shownPage({ response: { status: () => 429, headers: () => ({ 'cf-mitigated': 'challenge' }) } });
  await assert.rejects(header.s.fetchJson(API), (err) => err.code === 'bot_challenge');
  assert.equal(titled.seen.requests + header.seen.requests, 0);
  const plain = shownPage({ response: { status: () => 429, headers: () => ({}) } });
  assert.deepEqual(await plain.s.fetchJson(API), {});
  await Promise.all([titled, header, plain].map(({ s }) => s.close()));
});

test('a request after withPage() loads its own page, also when that read failed', async () => {
  const { s, seen } = shownPage();
  await s.fetchJson(API);
  await s.fetchJson(API);
  assert.equal(seen.gotos, 1, 'requests share a landing page');
  await assert.rejects(s.withPage(API, async () => { throw new Error('read failed'); }));
  await s.fetchJson(API);
  assert.equal(seen.gotos, 2);
  await s.close();
});

test("the user's proxy carries the browser only with CAREER_OPS_TRUST_PROXY_EGRESS=1", async () => {
  const { createServer } = await import('node:http');
  const { connect } = await import('node:net');
  const { promises: resolver } = await import('node:dns');
  const { lookup } = resolver;
  const asked = [];
  const theirs = createServer().on('connect', (req, socket) => { asked.push(req.url); socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); });
  await new Promise((done) => theirs.listen(0, '127.0.0.1', done));
  const keys = ['CAREER_OPS_TRUST_PROXY_EGRESS', 'https_proxy', 'HTTPS_PROXY', 'no_proxy', 'NO_PROXY'];
  const prior = keys.map((key) => [key, process.env[key]]);
  try {
    for (const key of keys) delete process.env[key];
    resolver.lookup = async (host, ...rest) => {
      if (host === 'jobs.invalid') throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
      return lookup(host, ...rest);
    };
    process.env.HTTPS_PROXY = `http://127.0.0.1:${theirs.address().port}`;
    for (const trusted of [false, true]) {
      if (trusted) process.env.CAREER_OPS_TRUST_PROXY_EGRESS = '1';
      let filter = '';
      const { loadChromium } = fakeChromium();
      const fake = await loadChromium();
      const s = createBrowserSession({ paceMs: 0, loadChromium: async () => ({ launch: async (options) => { filter = options.proxy.server; return fake.launch(); } }) });
      await s.fetchJson(API);
      // A name that never resolves: direct, it goes nowhere.
      await new Promise((done) => {
        const socket = connect(Number(new URL(filter).port), '127.0.0.1', () => socket.write('CONNECT jobs.invalid:443 HTTP/1.1\r\n\r\n'));
        socket.on('data', () => socket.destroy()).on('error', () => {}).on('close', done);
      });
      assert.equal(asked.length, trusted ? 1 : 0);
      await s.close();
    }
  } finally {
    resolver.lookup = lookup;
    for (const [key, value] of prior) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    theirs.close();
  }
});

test('a page sent to a site that does not allow automated access is named as that', async () => {
  for (const goesTo of ['https://www.finn.no/job/ad/100001', 'https://www.elempleo.com/co/x', 'https://candidate.webcruiter.com/x']) {
    const { s, seen } = shownPage({ goesTo });
    await assert.rejects(s.fetchJson(API), (err) => err.code === 'automation_refused');
    await assert.rejects(s.withPage(API, (tab) => tab.goto(API)), (err) => err.code === 'automation_refused');
    assert.equal(seen.requests, 0);
    await s.close();
  }
});

test('a site that sends the page to LinkedIn is named as that, for a request and for a page', async () => {
  const { s, seen } = shownPage({ goesTo: 'https://www.linkedin.com/jobs/view/1' });
  await assert.rejects(s.fetchJson(API), (err) => err.code === 'linkedin');
  await assert.rejects(s.withPage(API, (tab) => tab.goto(API)), (err) => err.code === 'linkedin');
  assert.equal(seen.requests, 0);
  await s.close();
});

test('a paced host family covers the browser: its slots, a hold already running, and new rate signals', async () => {
  let clock = 0;
  const sleep = async (ms) => { clock += ms; };
  configureHostPacing({ workday: { requests_per_minute: 6 } }, { now: () => clock, sleep });
  try {
    const pacer = pacerForHost(new URL(API).hostname);
    await pacer.acquire();
    pacer.onRateLimited(60_000); // the plain request before the browser pass
    const fake = fakeChromium({ answers: [{}, { status: 429, ok: false, retryAfter: '90' }, {}] });
    const s = session(fake, { now: () => clock, sleep });
    await s.fetchJson(API);
    assert.equal(clock, 80_000, 'the landing page waits out the hold, the request takes the next slot');
    await assert.rejects(s.fetchJson(API), /HTTP 429/);
    assert.equal(pacer.stats().rateLimited, 2, 'the browser reports its own refusal');
    const refusedAt = clock;
    await s.fetchJson(API);
    assert.ok(clock - refusedAt >= 90_000, 'and waits it out');
    const wall = session(fakeChromium({ answers: [{ body: '<title>Just a moment...</title><body>Checking</body>' }, { body: '{"jd":"Please verify that you are human"}' }] }), { now: () => clock, sleep });
    await assert.rejects(wall.fetchJson(API), (err) => err.code === 'bot_challenge');
    assert.equal(pacer.stats().rateLimited, 3, 'a challenge page served as 200 is a refusal too');
    await wall.fetchJson(API);
    assert.equal(pacer.stats().rateLimited, 3, 'JSON that quotes one is not');
  } finally {
    resetHostPacing();
  }
});
