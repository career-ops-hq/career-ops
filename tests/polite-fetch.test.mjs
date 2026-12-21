// tests/polite-fetch.test.mjs — unit tests for lib/polite-fetch.mjs
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\npolite-fetch — rate limiting, Retry-After, cache, and circuit breaker');

const { createPoliteFetcher, DEFAULT_USER_AGENT } = await import(
  pathToFileURL(join(ROOT, 'lib/polite-fetch.mjs')).href
);

function assert(cond, msg) {
  if (cond) pass(msg);
  else fail(msg);
}

let calls = 0;
let seenUA = '';
const slept = [];

const pf = createPoliteFetcher({
  baseDelayMs: 0,
  jitterMs: 0,
  maxRetries: 2,
  blockThreshold: 2,
  cacheTtlMs: 60_000,
  sleepFn: async (ms) => { slept.push(ms); },
  fetchFn: async (url, init) => {
    calls++;
    seenUA = init.headers['User-Agent'];
    if (url.includes('retry.test')) {
      if (calls === 1) {
        return { ok: false, status: 429, headers: new Headers({ 'Retry-After': '1' }), text: async () => '' };
      }
      return { ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify({ ok: true }) };
    }
    if (url.includes('block.test')) {
      return { ok: false, status: 403, headers: new Headers(), text: async () => '' };
    }
    return { ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify({ v: 1 }) };
  },
});

const d1 = await pf.fetchJson('https://cache.test/jobs');
const d2 = await pf.fetchJson('https://cache.test/jobs');
assert(d1.v === 1 && d2.v === 1 && calls === 1, 'caches repeated GET requests within TTL');
assert(seenUA === DEFAULT_USER_AGENT, 'sends honest User-Agent header');

calls = 0;
const retried = await pf.fetchJson('https://retry.test/jobs');
assert(retried.ok === true && calls === 2, 'retries HTTP 429 once before succeeding');
assert(slept[0] === 1000, 'honors Retry-After header duration in ms');

await pf.fetch('https://block.test/1');
await pf.fetch('https://block.test/2');
assert(pf.isBlocked('https://block.test/3'), 'trips circuit breaker after repeated 403 responses');
let halted = false;
try {
  await pf.fetch('https://block.test/3');
} catch {
  halted = true;
}
assert(halted, 'halts further requests once host circuit breaker is open');
