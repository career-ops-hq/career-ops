// archive-posting.mjs opens addresses the user pastes in, so it must not reach
// an internal one: not directly, not by redirect, not through DNS (#1956).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { archiveUrl } from '../archive-posting.mjs';
import { setHostResolver } from '../liveness-browser.mjs';

const POSTING = 'https://example.com/job/1';
const METADATA = 'http://169.254.169.254/latest/meta-data/';

/** Archive `url` in a stand-in browser that stops once the page has loaded. */
async function visit(url, { landed = url } = {}) {
  const seen = { contexts: 0, closed: false, error: null };
  const page = {
    goto: async () => ({ status: () => 200 }),
    url: () => landed,
    waitForTimeout: async () => { throw new Error('page loaded'); },
  };
  const context = {
    route: async (pattern, handler) => { Object.assign(seen, { pattern, handler }); },
    newPage: async () => page,
    close: async () => { seen.closed = true; },
  };
  await archiveUrl({ newContext: async () => { seen.contexts++; return context; } }, url).catch((err) => { seen.error = err.message; });
  return seen;
}

/** What the guard does with one request the page makes. */
async function request(url) {
  const { handler } = await visit(POSTING);
  let verdict;
  await handler({
    request: () => ({ url: () => url }),
    abort: async (code) => { verdict = `abort ${code}`; },
    continue: async () => { verdict = 'continue'; },
  });
  return verdict;
}

test('an internal address is refused before a browser context opens', async () => {
  const { contexts, error } = await visit(METADATA);
  assert.match(error, /restricted destination/);
  assert.equal(contexts, 0);
});

test('the guard covers every request, and a public posting loads', async () => {
  const { pattern, error, closed } = await visit(POSTING);
  assert.equal(pattern, '**/*');
  assert.equal(error, 'page loaded');
  assert.equal(closed, true);
});

test('a page that lands on an internal address is refused', async () => {
  const { error } = await visit(POSTING, { landed: METADATA });
  assert.match(error, /restricted destination after redirect/);
});

test('requests are allowed or blocked by where they go', async (t) => {
  t.after(setHostResolver(async (host) => [host === 'internal.example' ? '127.0.0.1' : '93.184.216.34']));
  assert.equal(await request('https://example.com/assets/logo.png'), 'continue');
  assert.equal(await request('http://10.0.0.5/internal'), 'abort blockedbyclient', 'a private address');
  assert.equal(await request('http://internal.example/admin'), 'abort blockedbyclient', 'a public name for a private address');
});
