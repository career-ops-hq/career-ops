// tests/robots-check-security-guards.test.mjs — offline security regression tests
// for robots-check.mjs: HTTPS->HTTP downgrade refusal, embedded credential redirect
// blocking, trailing-dot/internal host blocking, streaming body-cap enforcement, and
// timeoutMs/maxRedirects clamping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROBOTS_MAX_BYTES, robotsAllows } from '../robots-check.mjs';

const PUBLIC = ['93.184.215.14'];

test('robotsAllows refuses HTTPS->HTTP downgrade and embedded-credential redirects without fetching destination', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url === 'https://downgrade.example.com/robots.txt') {
      return new Response('', { status: 302, headers: { location: 'http://downgrade.example.com/robots.txt' } });
    }
    if (url === 'https://creds.example.com/robots.txt') {
      return new Response('', { status: 302, headers: { location: 'https://user:secret@other.example.com/robots.txt' } });
    }
    return new Response('User-agent: *\nAllow: /\n', { status: 200 });
  };

  const down = await robotsAllows('https://downgrade.example.com/jobs', {
    fetchImpl,
    resolver: async () => PUBLIC,
    cache: new Map(),
  });
  assert.deepEqual([down.allowed, down.code], [false, 'robots_redirect_refused']);

  const cred = await robotsAllows('https://creds.example.com/jobs', {
    fetchImpl,
    resolver: async () => PUBLIC,
    cache: new Map(),
  });
  assert.deepEqual([cred.allowed, cred.code], [false, 'robots_redirect_refused']);
  assert.deepEqual(seen, ['https://downgrade.example.com/robots.txt', 'https://creds.example.com/robots.txt']);
});

test('robotsAllows blocks trailing-dot loopback and .local/.internal hosts before resolving or fetching', async () => {
  let lookups = 0;
  let fetches = 0;
  const resolver = async () => { lookups += 1; return PUBLIC; };
  const fetchImpl = async () => { fetches += 1; return new Response('User-agent: *\nAllow: /\n', { status: 200 }); };

  for (const url of [
    'https://localhost./jobs',
    'https://sub.localhost/jobs',
    'https://metadata.google.internal./jobs',
    'https://service.internal/jobs',
    'https://printer.local/jobs',
    'http://127.0.0.1./jobs',
  ]) {
    const res = await robotsAllows(url, { fetchImpl, resolver, cache: new Map() });
    assert.deepEqual([res.allowed, res.code], [false, 'robots_blocked_address'], url);
  }
  assert.equal(lookups, 0);
  assert.equal(fetches, 0);
});

test('robotsAllows enforces streaming body cap before buffering unbounded streams and cancels oversized streams', async () => {
  let cancelled = false;
  let chunksProduced = 0;
  const fetchImpl = async () => {
    const stream = new ReadableStream({
      pull(controller) {
        chunksProduced += 1;
        controller.enqueue(new Uint8Array(64 * 1024).fill(65));
      },
      cancel() {
        cancelled = true;
      },
    });
    return new Response(stream, { status: 200 });
  };

  const res = await robotsAllows('https://huge.example.com/jobs', {
    fetchImpl,
    resolver: async () => PUBLIC,
    cache: new Map(),
  });
  assert.deepEqual([res.allowed, res.code], [false, 'robots_too_large']);
  assert.equal(cancelled, true);
  assert.ok(chunksProduced <= Math.ceil(ROBOTS_MAX_BYTES / (64 * 1024)) + 2);
});

test('robotsAllows ignores out-of-range timeoutMs and invalid maxRedirects without 1ms aborts or NaN stalls', async () => {
  const fetchImpl = async (_url, init) => {
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(init.signal.aborted, false);
    return new Response('User-agent: *\nAllow: /\n', { status: 200 });
  };

  for (const timeoutMs of [2_147_483_648, 0, -5, Number.NaN]) {
    const res = await robotsAllows('https://ok.example.com/jobs', {
      fetchImpl,
      resolver: async () => PUBLIC,
      cache: new Map(),
      timeoutMs,
      maxRedirects: Number.NaN,
    });
    assert.deepEqual([res.allowed, res.code], [true, 'robots_allowed']);
  }
});

test('robotsAllows bounds slow DNS resolution by timeoutMs and classifies downgrades when maxRedirects is 0', async () => {
  const slowDns = await robotsAllows('https://slow-dns.example.com/jobs', {
    fetchImpl: async () => new Response('User-agent: *\nAllow: /\n', { status: 200 }),
    resolver: () => new Promise(() => {}),
    cache: new Map(),
    timeoutMs: 25,
  });
  assert.deepEqual([slowDns.allowed, slowDns.code], [false, 'robots_timeout']);

  const downZero = await robotsAllows('https://down-zero.example.com/jobs', {
    fetchImpl: async () => new Response('', { status: 302, headers: { location: 'http://down-zero.example.com/robots.txt' } }),
    resolver: async () => PUBLIC,
    cache: new Map(),
    maxRedirects: 0,
  });
  assert.deepEqual([downZero.allowed, downZero.code], [false, 'robots_redirect_refused']);
});
