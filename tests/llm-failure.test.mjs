// Failure classification, retry delays, and the batch evaluator's behaviour
// when the Gemini free tier's daily quota runs out mid-run.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';
import {
  classifyLlmFailure, retryDelayMs, parseRetryDelayMs, withLlmRetry, QuotaExhaustedError,
} from '../lib/llm-failure.mjs';
import { processPipelineBatch, summarizeBatch, EXIT_QUOTA } from '../batch-evaluate-gemini.mjs';

const sandboxes = [];
after(() => { for (const d of sandboxes) rmSync(d, { recursive: true, force: true }); });

// Shapes as @google/generative-ai builds them (GoogleGenerativeAIFetchError).
function geminiError(status, details) {
  const e = new Error(`[${status}] synthetic`);
  e.name = 'GoogleGenerativeAIFetchError';
  e.status = status;
  e.errorDetails = details;
  return e;
}
const PER_MINUTE_429 = geminiError(429, [
  { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] },
  { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '37s' },
]);
const PER_DAY_429 = geminiError(429, [
  { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] },
]);

test('classifies each failure kind', () => {
  const cases = [
    [PER_MINUTE_429, 'transient'],
    [PER_DAY_429, 'quota'],
    [Object.assign(new Error('Daily limit exceeded for free models'), { status: 429 }), 'quota'],
    [geminiError(503), 'transient'],
    [geminiError(500), 'transient'],
    [geminiError(504), 'transient'],
    [geminiError(400), 'permanent'],
    [geminiError(401), 'permanent'],
    [geminiError(403), 'permanent'],
    [geminiError(404), 'permanent'],
    [new Error('Error fetching from https://generativelanguage.googleapis.com: fetch failed'), 'transient'],
    [Object.assign(new Error('read'), { code: 'ECONNRESET' }), 'transient'],
    [Object.assign(new Error('x'), { name: 'GoogleGenerativeAIAbortError' }), 'transient'],
    [new Error('privacy guard: request contains a protected value'), 'permanent'],
    [new QuotaExhaustedError('done'), 'quota'],
  ];
  for (const [err, kind] of cases) {
    assert.equal(classifyLlmFailure(err).kind, kind, `${err.message} (status ${err.status})`);
  }
});

test('a privacy-guard refusal is permanent even when its message looks like a network error', async () => {
  // Shaped like lib/privacy-guard.mjs PrivacyGuardError: the detail names the
  // protected keys that matched, and a key may be called anything.
  const refusal = Object.assign(
    new Error('Privacy guard blocked an outbound LLM request: it contains a configured protected value. Found: configured protected value (protected.ECONNRESET). Nothing was sent.'),
    { name: 'PrivacyGuardError', code: 'PRIVACY_GUARD_BLOCKED' },
  );
  assert.equal(classifyLlmFailure(refusal).kind, 'permanent');
  let calls = 0;
  await assert.rejects(withLlmRetry(async () => { calls++; throw refusal; }, { sleep: async () => {} }), { code: 'PRIVACY_GUARD_BLOCKED' });
  assert.equal(calls, 1, 'never retried');
});

test('reads the server retry hint from RetryInfo and Retry-After', () => {
  assert.equal(classifyLlmFailure(PER_MINUTE_429).retryAfterMs, 37_000);
  const withHeader = Object.assign(new Error('slow down'), { status: 429, headers: new Headers({ 'retry-after': '12' }) });
  assert.equal(classifyLlmFailure(withHeader).retryAfterMs, 12_000);
  assert.equal(parseRetryDelayMs('1.5s'), 1500);
  assert.equal(parseRetryDelayMs('Thu, 01 Jan 2026 00:00:10 GMT', Date.parse('Thu, 01 Jan 2026 00:00:00 GMT')), 10_000);
  assert.equal(parseRetryDelayMs('soon'), undefined);
});

test('reads all HTTP date forms as UTC and preserves a real zero delay', () => {
  const now = Date.UTC(2026, 0, 1);
  for (const date of [
    'Thu, 01 Jan 2026 00:00:10 GMT',
    'Thursday, 01-Jan-26 00:00:10 GMT',
    'Thu Jan  1 00:00:10 2026',
  ]) {
    assert.equal(parseRetryDelayMs(date, now), 10_000, date);
  }
  assert.equal(parseRetryDelayMs('Thu, 01 Jan 2026 00:00:00 GMT', now), 0);
  assert.equal(parseRetryDelayMs('0', now), 0);
});

for (const retryAfter of ['-1', '12, 24', '2026-01-01']) {
  test(`withLlmRetry: malformed Retry-After "${retryAfter}" falls back to backoff`, async () => {
    const error = Object.assign(geminiError(429), { headers: new Headers({ 'retry-after': retryAfter }) });
    const waits = [];
    await assert.rejects(withLlmRetry(async () => { throw error; }, {
      attempts: 3,
      baseMs: 2000,
      random: () => 0.5,
      sleep: async (ms) => { waits.push(ms); },
    }), { status: 429 });
    assert.deepEqual(waits, [1000, 2000]);
  });
}

test('a malformed Gemini RetryInfo delay does not shadow a valid Retry-After', () => {
  const error = geminiError(429, [
    { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: 'Wed, 31 Dec 2025 23:59:59 GMT' },
  ]);
  error.headers = new Headers({ 'retry-after': '12' });
  assert.equal(classifyLlmFailure(error).retryAfterMs, 12_000);
});

test('backoff is capped, jittered, and clamps the server hint', () => {
  const max = () => 0.999999;
  assert.equal(retryDelayMs(1, { baseMs: 1000, capMs: 8000, random: max }), 999);
  assert.equal(retryDelayMs(3, { baseMs: 1000, capMs: 8000, random: max }), 3999);
  assert.equal(retryDelayMs(10, { baseMs: 1000, capMs: 8000, random: max }), 7999, 'never above the cap');
  assert.equal(retryDelayMs(1, { random: () => 0 }), 0, 'full jitter can pick zero');
  assert.equal(retryDelayMs(1, { retryAfterMs: 37_000, capMs: 60_000 }), 37_000);
  assert.equal(retryDelayMs(1, { retryAfterMs: 3_600_000, capMs: 60_000 }), 60_000, 'a huge hint is clamped');
});

test('withLlmRetry: transient retries then succeeds, using the hint', async () => {
  const sleeps = [];
  let calls = 0;
  const out = await withLlmRetry(async () => {
    calls++;
    if (calls < 3) throw PER_MINUTE_429;
    return 'ok';
  }, { attempts: 5, sleep: async (ms) => { sleeps.push(ms); } });
  assert.equal(out, 'ok');
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [37_000, 37_000]);
});

test('withLlmRetry: permanent fails on the first call', async () => {
  let calls = 0;
  await assert.rejects(withLlmRetry(async () => { calls++; throw geminiError(401); }, { sleep: async () => {} }), { status: 401 });
  assert.equal(calls, 1);
});

test('withLlmRetry: daily quota throws QuotaExhaustedError without retrying', async () => {
  let calls = 0;
  await assert.rejects(
    withLlmRetry(async () => { calls++; throw PER_DAY_429; }, { sleep: async () => {} }),
    (err) => err instanceof QuotaExhaustedError && err.cause === PER_DAY_429,
  );
  assert.equal(calls, 1);
});

test('withLlmRetry: gives up after the attempt budget', async () => {
  let calls = 0;
  await assert.rejects(withLlmRetry(async () => { calls++; throw geminiError(503); }, { attempts: 3, sleep: async () => {} }), { status: 503 });
  assert.equal(calls, 3);
});

test('batch stops starting offers once the quota is reported, and keeps in-flight results', async () => {
  // Concurrency 2: offers 10 and 11 start together. 11 reports the quota
  // after 5 ms; 10 is still running and finishes at 25 ms. Fixed delays, so
  // the order does not depend on timer luck.
  const delayMs = { 10: 25, 11: 5 };
  const started = [];
  const results = await processPipelineBatch([10, 11, 12, 13, 14, 15], 2, async (lineIdx) => {
    started.push(lineIdx);
    await new Promise((r) => setTimeout(r, delayMs[lineIdx] ?? 5));
    if (lineIdx === 11) return { line: 'x', processed: false, outcome: 'quota-exhausted' };
    return { line: 'x', processed: true };
  });
  // Nothing new starts after the quota report...
  assert.deepEqual(started, [10, 11]);
  // ...and the offer that was already running keeps its result.
  assert.deepEqual([...results.keys()].sort((a, b) => a - b), [10, 11]);
  assert.equal(results.get(10).processed, true);
  const summary = summarizeBatch(results, 6);
  assert.equal(summary.quotaHit, true);
  assert.equal(summary.evaluated, 1);
  assert.equal(summary.exitCode, EXIT_QUOTA);
  assert.equal(summary.notStarted, 6 - started.length);
});

test('summary exit codes: clean run 0, any failure 1, failure beats quota', () => {
  const r = (...outs) => new Map(outs.map((o, i) => [i, o]));
  assert.equal(summarizeBatch(r({ processed: true }, { processed: true, outcome: 'dead-posting' }, { processed: false, outcome: 'unconfirmed-dead-posting' }), 3).exitCode, 0);
  assert.equal(summarizeBatch(r({ processed: true }, { processed: false, outcome: 'failed' }), 2).exitCode, 1);
  assert.equal(summarizeBatch(r({ processed: false, outcome: 'failed' }, { processed: false, outcome: 'quota-exhausted' }), 2).exitCode, 1);
  assert.equal(summarizeBatch(new Map(), 0).exitCode, 0);
});

test('evaluateWithRetry stops at once on a daily quota and retries a per-minute limit', () => {
  // A child with its own data root: the privacy gate reads config/privacy.yml
  // from the data root, so in this process it would read the developer's own.
  const dir = mkdtempSync(join(tmpdir(), 'co-llm-failure-'));
  sandboxes.push(dir);
  const child = join(dir, 'retry.mjs');
  writeFileSync(child, `
import { TokenAccumulator } from ${JSON.stringify(pathToFileURL(join(ROOT, 'utils', 'token-tracker.mjs')).href)};
import { evaluateWithRetry } from ${JSON.stringify(pathToFileURL(join(ROOT, 'batch-evaluate-gemini.mjs')).href)};
const err = (status, quotaId) => Object.assign(new Error('synthetic ' + status), { status, errorDetails: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId }] }] });
const fast = { sleep: async () => {} };
const out = {};
let n = 0;
try { await evaluateWithRetry('JD', 5, async () => { n++; throw err(429, 'GenerateRequestsPerDayPerProjectPerModel-FreeTier'); }, new TokenAccumulator(), '', fast); }
catch (e) { out.daily = { name: e.name, calls: n }; }
n = 0;
const ok = { response: { text: () => 'done', usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } } };
out.minute = { text: await evaluateWithRetry('JD', 5, async () => { if (++n < 3) throw err(429, 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier'); return ok; }, new TokenAccumulator(), '', fast), calls: n };
console.log(JSON.stringify(out));
`);
  const r = spawnSync(process.execPath, [child], {
    cwd: dir, encoding: 'utf-8', timeout: 60_000,
    env: { PATH: process.env.PATH, HOME: dir, CAREER_OPS_ROOT: dir, DOTENV_CONFIG_QUIET: 'true' },
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.deepEqual(out.daily, { name: 'QuotaExhaustedError', calls: 1 });
  assert.deepEqual(out.minute, { text: 'done', calls: 3 });
});
