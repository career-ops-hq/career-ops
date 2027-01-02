// The wait-and-retry rounds of the browser pass (lib/deferred-board-retry.mjs):
// every item gets its own full set of tries, whatever happened to the others.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rateLimitedItem, resolveBrowserRetry, resolveRateLimitRetry, retryRateLimitedBoards } from '../lib/deferred-board-retry.mjs';

async function run(outcomes, raw, { retryAfter } = {}) {
  let clock = 0;
  const slept = [];
  const tries = {};
  const queue = [];
  const refuse = (name) => queue.push(rateLimitedItem({ name }, Object.assign(new Error('429'), { status: 429, retryAfter }), clock));
  for (const name of Object.keys(outcomes)) refuse(name);
  await retryRateLimitedBoards({
    queue,
    policy: resolveBrowserRetry(raw),
    now: () => clock,
    sleep: async (ms) => { slept.push(ms); clock += ms; },
    runBoard: async ({ name }) => {
      tries[name] = (tries[name] ?? 0) + 1;
      if (!outcomes[name](tries[name])) refuse(name);
    },
  });
  return { tries, slept, left: queue.map((item) => item.company.name) };
}

test('refused every time: one try at once, then three retries after 30, 60 and 120 s', async () => {
  const r = await run({ A: () => false });
  assert.deepEqual(r.tries, { A: 4 });
  assert.deepEqual(r.slept.filter(Boolean), [30_000, 60_000, 120_000]);
  assert.deepEqual(r.left, ['A']);
});

test('refused twice, then read: the tries stop', async () => {
  const r = await run({ A: (n) => n === 3 });
  assert.deepEqual(r.tries, { A: 3 });
  assert.deepEqual(r.left, []);
});

test('three refused items each get all four tries and share the waits', async () => {
  const r = await run({ A: () => false, B: () => false, C: () => false });
  assert.deepEqual(r.tries, { A: 4, B: 4, C: 4 });
  assert.equal(r.slept.filter(Boolean).length, 3);
});

test('one item refused every time does not cost another its read', async () => {
  const r = await run({ A: () => false, B: () => true });
  assert.deepEqual(r.tries, { A: 4, B: 1 });
  assert.deepEqual(r.left, ['A']);
});

test('Retry-After is waited out, up to the cap', async () => {
  assert.deepEqual((await run({ A: () => false }, { retries: 1 }, { retryAfter: '90' })).slept.filter(Boolean), [90_000]);
  assert.deepEqual((await run({ A: () => false }, { retries: 1 }, { retryAfter: '86400' })).slept.filter(Boolean), [300_000]);
});

test('browser_retry: custom values, retries 0, and bad values', async () => {
  const custom = await run({ A: () => false }, { retries: 2, base_delay_s: 1 });
  assert.deepEqual([custom.tries.A, custom.slept.filter(Boolean)], [3, [1_000, 2_000]]);
  const once = await run({ A: () => false }, { retries: 0 });
  assert.deepEqual([once.tries.A, once.slept.filter(Boolean)], [1, []]);
  const warnings = [];
  const bad = resolveBrowserRetry({ retries: -1, base_delay_s: 'soon' }, (m) => warnings.push(m));
  assert.equal(bad.rounds, 4);
  assert.equal(bad.base_delay_s, 30);
  assert.equal(warnings.length, 2);
  resolveBrowserRetry([], (m) => warnings.push(m));
  assert.match(warnings[2], /must be a mapping/);
});

test('rate_limit_retry.browser is off unless it is exactly true', () => {
  const warnings = [];
  assert.notEqual(resolveRateLimitRetry(undefined).browser, true);
  assert.equal(resolveRateLimitRetry({ browser: true }).browser, true);
  assert.notEqual(resolveRateLimitRetry({ browser: 'yes' }, (m) => warnings.push(m)).browser, true);
  assert.match(warnings[0], /rate_limit_retry\.browser/);
});

test('Eightfold leaves a refusal to a caller that waits it out itself, and still waits out its own', async () => {
  const { default: eightfold } = await import('../providers/eightfold.mjs');
  const run = async (fields) => {
    let requests = 0;
    let waits = 0;
    const refuse = async () => {
      requests++;
      throw Object.assign(new Error('HTTP 429'), { status: 429, ...fields });
    };
    await assert.rejects(eightfold.fetch(
      { name: 'Acme', careers_url: 'https://acme.eightfold.ai/careers?domain=acme.com' },
      { fetchJson: refuse, fetchText: refuse, sleep: async () => { waits++; } },
    ));
    return { requests, waits };
  };
  const own = await run({});
  const callers = await run({ retriedByCaller: true });
  assert.ok(own.waits > 0);
  assert.equal(callers.waits, 0);
  assert.ok(callers.requests < own.requests, `${callers.requests} of ${own.requests}`);
});

test('an item that will not be asked again is dropped before the wait; the others keep all their tries', async () => {
  const pass = async (names) => {
    const slept = [];
    const tries = {};
    let clock = 0;
    const refuse = (name) => queue.push(rateLimitedItem({ name }, Object.assign(new Error('429'), { status: 429 }), clock));
    const queue = [];
    names.forEach(refuse);
    const { rounds } = await retryRateLimitedBoards({
      queue, policy: resolveBrowserRetry(undefined), now: () => clock,
      sleep: async (ms) => { slept.push(ms); clock += ms; },
      isSpent: ({ company }) => company.name === 'spent' && tries.spent === 1,
      runBoard: async ({ name }) => { tries[name] = (tries[name] ?? 0) + 1; refuse(name); },
    });
    return { slept, tries, rounds };
  };
  assert.deepEqual(await pass(['spent']), { slept: [], tries: { spent: 1 }, rounds: 1 });
  assert.deepEqual(await pass(['spent', 'other']), { slept: [30_000, 60_000, 120_000], tries: { spent: 1, other: 4 }, rounds: 4 });
});
