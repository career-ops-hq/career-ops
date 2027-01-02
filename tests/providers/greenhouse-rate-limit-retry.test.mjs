// tests/providers/greenhouse-rate-limit-retry.test.mjs — Greenhouse board-list
// requests are served by one host for the whole directory, so a transient 429
// (or the 403 that host also uses under load) must go through the shared retry
// helper rather than failing the board on first refusal.
//
// Run:  node --test tests/providers/greenhouse-rate-limit-retry.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const { default: greenhouse } = await import(pathToFileURL(join(ROOT, 'providers/greenhouse.mjs')).href);
const { fetchJson } = await import(pathToFileURL(join(ROOT, 'providers/_http.mjs')).href);
const { configureHostPacing, hostPacingStats, resetHostPacing } = await import(pathToFileURL(join(ROOT, 'providers/_host-pacing.mjs')).href);

const ENTRY = { name: 'Acme', careers_url: 'https://job-boards.greenhouse.io/acme' };
const BOARD = {
  jobs: [{ id: 1, title: 'Platform Engineer', absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/1' }],
};

const httpError = (status, extra = {}) => Object.assign(new Error(`HTTP ${status}`), { status, ...extra });

function ctxReturning(steps) {
  const remaining = [...steps];
  const calls = [];
  const sleeps = [];
  return {
    calls,
    sleeps,
    ctx: {
      fetchJson: async (url) => {
        calls.push(url);
        if (remaining.length === 0) throw new Error('unexpected extra fetch');
        const next = remaining.shift();
        if (next instanceof Error) throw next;
        return next;
      },
      sleep: async (ms) => { sleeps.push(ms); },
    },
  };
}

test('fetchListing retries a 429, honors Retry-After, and reaches the board', async () => {
  const { ctx, calls, sleeps } = ctxReturning([
    httpError(429, { retryAfter: '1' }),
    BOARD,
  ]);

  const listing = await greenhouse.fetchListing(ENTRY, ctx);

  assert.equal(calls.length, 2);
  assert.deepEqual(sleeps, [1000]);
  assert.equal(listing.length, 1);
  assert.equal(listing[0].title, 'Platform Engineer');
});

test('fetch retries a rate-limit 403 on the content=true board list', async () => {
  const { ctx, calls } = ctxReturning([
    httpError(403),
    BOARD,
  ]);

  const jobs = await greenhouse.fetch(ENTRY, ctx);

  assert.equal(calls.length, 2);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Platform Engineer');
});

test('the oversized-board fallback retries a 429 on the plain board list', async () => {
  const tooLarge = Object.assign(new Error('HTTP body exceeded maxBytes'), { code: 'response_too_large' });
  const { ctx, calls } = ctxReturning([
    tooLarge,
    httpError(429),
    BOARD,
  ]);

  const jobs = await greenhouse.fetch(ENTRY, ctx);

  assert.equal(calls.length, 3);
  assert.equal(new URL(calls[0]).searchParams.get('content'), 'true');
  assert.equal(new URL(calls[1]).searchParams.get('content'), null);
  assert.equal(new URL(calls[2]).searchParams.get('content'), null);
  assert.equal(jobs.length, 1);
});

test('with host pacing on, the retry after a 429 waits until the family hold ends and reads the board', async () => {
  // Greenhouse sends no Retry-After, and its limit ends within about 20 s, so
  // the retry backoff alone (well under 10 s) ends inside it. The family hold
  // (30 s) makes the retry wait instead.
  let t = 1_000_000;
  configureHostPacing({}, { now: () => t, sleep: async (ms) => { t += ms; } });
  const realFetch = globalThis.fetch;
  const statuses = [429, 200];
  globalThis.fetch = async () => {
    const status = statuses.shift();
    const body = status === 200 ? JSON.stringify(BOARD) : '{"error":"Rate limit exceeded."}';
    return new Response(body, { status, headers: { 'content-type': 'application/json' } });
  };
  try {
    const jobs = await greenhouse.fetch(ENTRY, { fetchJson, sleep: async () => {} });
    assert.equal(jobs.length, 1);
    const st = hostPacingStats().greenhouse;
    assert.equal(st.requests, 2);
    assert.equal(st.rateLimited, 1);
    assert.ok(st.waitedMs >= 30_000, `the retry waited ${st.waitedMs} ms, expected the 30 s hold`);
  } finally {
    globalThis.fetch = realFetch;
    resetHostPacing();
  }
});

test('a rate-limit refusal that exhausts retries is marked for the sweep summary', async () => {
  const { ctx, calls } = ctxReturning([
    httpError(403),
    httpError(403),
    httpError(403),
  ]);

  await assert.rejects(
    () => greenhouse.fetch(ENTRY, ctx),
    (err) => err.status === 403 && err.rateLimited === true && err.attempts === 3,
  );
  assert.equal(calls.length, 3);
});
