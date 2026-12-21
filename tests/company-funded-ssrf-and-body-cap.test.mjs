// tests/company-funded-ssrf-and-body-cap.test.mjs
//
// Regression tests for company-funded.mjs HTTP / SSRF / resource-cap hardening:
//   1. Trailing-dot hostnames (localhost., 127.0.0.1., sub.localhost.) and scoped
//      IPv6 zone IDs (fe80::1%eth0) are treated as internal/private, while valid
//      FQDN trailing dots on allowlisted source domains still match cleanly.
//   2. fetchTextMeta() executes inside providerFetchContext so providers/_dns-cache.mjs
//      enforces connect-time IP checks against DNS rebinding / internal answers.
//   3. Rejected redirects and untrusted final responses cancel the stream rather
//      than buffering the full body with arrayBuffer() — including rejecting
//      res.url values pointing at internal hostnames.
//   4. Streaming 2xx feeds exceeding maxBytes are aborted early via readBodyCapped()
//      while non-2xx block pages are still read safely up to MAX_ERROR_BODY_BYTES.
//
// HERMETIC: mocked fetch / streams only; zero network traffic.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  fetchTextMeta,
  isPrivateOrInternalHostname,
  matchesDomain,
} from '../company-funded.mjs';
import { inProviderFetch, providerFetchContext } from '../providers/_ip-guard.mjs';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('isPrivateOrInternalHostname and matchesDomain normalize trailing dots and IPv6 zone IDs', () => {
  for (const internal of [
    'localhost.',
    'sub.localhost.',
    '127.0.0.1.',
    '0177.0.0.1.',
    'fe80::1%eth0',
    '[fe80::1%eth0]',
  ]) {
    assert.equal(isPrivateOrInternalHostname(internal), true, `expected internal host rejected: ${internal}`);
  }

  assert.equal(matchesDomain('techcrunch.com.', 'techcrunch.com'), true);
  assert.equal(matchesDomain('feeds.techcrunch.com.', 'techcrunch.com'), true);
  assert.equal(matchesDomain('techcrunch.com.evil.example.', 'techcrunch.com'), false);
});

test('fetchTextMeta enters providerFetchContext so connect-time DNS SSRF guard is armed', async () => {
  let sawProviderContext = false;
  let observedTargetHost = '';

  globalThis.fetch = async () => {
    sawProviderContext = inProviderFetch();
    observedTargetHost = providerFetchContext.getStore()?.targetHost ?? '';
    return new Response('<rss/>', {
      status: 200,
      headers: { 'content-type': 'application/xml' },
    });
  };

  const meta = await fetchTextMeta('https://techcrunch.com./feed/', { source: 'techcrunch' });
  assert.equal(meta.ok, true);
  assert.equal(sawProviderContext, true);
  assert.equal(observedTargetHost, 'techcrunch.com');
});

test('fetchTextMeta cancels rejected redirect/untrusted streams without buffering and rejects internal res.url', async () => {
  let canceled = false;
  let buffered = false;

  globalThis.fetch = async () => {
    const stream = new ReadableStream({
      cancel() {
        canceled = true;
      },
    });
    const res = new Response(stream, {
      status: 302,
      headers: { location: 'https://127.0.0.1./feed/' },
    });
    res.arrayBuffer = async () => {
      buffered = true;
      return new ArrayBuffer(0);
    };
    return res;
  };

  const redirectMeta = await fetchTextMeta('https://techcrunch.com/feed/', { source: 'techcrunch' });
  assert.equal(redirectMeta.ok, false);
  assert.match(redirectMeta.error, /internal redirect target rejected/);
  assert.equal(canceled, true, 'rejected redirect stream must be canceled');
  assert.equal(buffered, false, 'rejected redirect must never call arrayBuffer()');

  canceled = false;
  globalThis.fetch = async () => {
    const stream = new ReadableStream({
      cancel() {
        canceled = true;
      },
    });
    const res = new Response(stream, {
      status: 200,
      headers: { 'content-type': 'application/xml' },
    });
    Object.defineProperty(res, 'url', { value: 'https://localhost./feed/' });
    return res;
  };

  const finalMeta = await fetchTextMeta('https://techcrunch.com/feed/', { source: 'techcrunch' });
  assert.equal(finalMeta.ok, false);
  assert.match(finalMeta.error, /internal source URL rejected/);
  assert.equal(canceled, true);
});

test('fetchTextMeta caps oversized 2xx streams without pulling further chunks and keeps 403 block signals', async () => {
  let pulls = 0;
  let canceled = false;
  globalThis.fetch = async () => {
    const stream = new ReadableStream({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(64).fill(97));
      },
      cancel() {
        canceled = true;
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'application/xml' },
    });
  };

  const oversized = await fetchTextMeta('https://techcrunch.com/feed/', {
    source: 'techcrunch',
    maxBytes: 100,
  });
  assert.equal(oversized.ok, false);
  assert.match(oversized.error, /maxBytes/);
  assert.equal(canceled, true);
  assert.ok(pulls <= 5, `stream kept pulling unbounded chunks: pulls=${pulls}`);

  globalThis.fetch = async () =>
    new Response('<html><title>Access denied</title><body>Verify you are human</body></html>', {
      status: 403,
      headers: { 'content-type': 'text/html' },
    });

  const blocked = await fetchTextMeta('https://techcrunch.com/feed/', {
    source: 'techcrunch',
    maxBytes: 100,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.status, 403);
});

test('fetchTextMeta drops a leading UTF-8 BOM so BOM-prefixed JSON and XML bodies still parse', async () => {
  globalThis.fetch = async () => new Response('\uFEFF{"hits":[{"title":"Acme raises $5M"}]}', {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  const ok = await fetchTextMeta('https://techcrunch.com/feed/', { source: 'techcrunch' });
  assert.equal(ok.ok, true);
  assert.equal(ok.text.charCodeAt(0), 0x7b);
  assert.deepEqual(JSON.parse(ok.text), { hits: [{ title: 'Acme raises $5M' }] });

  // A BOM in the middle of a body is content, not a marker.
  globalThis.fetch = async () => new Response('a\uFEFFb', { status: 200 });
  const mid = await fetchTextMeta('https://techcrunch.com/feed/', { source: 'techcrunch' });
  assert.equal(mid.text, 'a\uFEFFb');

  // The error-body path matches res.text() too.
  globalThis.fetch = async () => new Response('\uFEFFForbidden', { status: 403 });
  const blocked = await fetchTextMeta('https://techcrunch.com/feed/', { source: 'techcrunch' });
  assert.equal(blocked.text, 'Forbidden');
});
