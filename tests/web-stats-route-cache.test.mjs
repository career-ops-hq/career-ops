// tests/web-stats-route-cache.test.mjs — /api/stats caches its payload keyed
// on the stats.mjs input files' stamps (#8396).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStatsRouteCache, statsDepsToken, STATS_DEP_FILES } from '../web/src/lib/stats-cache.mjs';

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-cache-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'scan-history.tsv'), 'url\tdiscovered\n');
  fs.writeFileSync(path.join(root, 'portals.yml'), 'job_boards: []\n');
  return root;
}

test('statsDepsToken changes when an input file changes, not before', () => {
  const root = makeRoot();
  const tracker = path.join(root, 'data', 'applications.md');
  fs.writeFileSync(tracker, '# tracker\n');
  const before = statsDepsToken(root, tracker);
  assert.equal(statsDepsToken(root, tracker), before, 'same files, same token');
  fs.appendFileSync(path.join(root, 'data', 'scan-history.tsv'), 'x\t2026-01-01\n');
  assert.notEqual(statsDepsToken(root, tracker), before, 'a changed input invalidates');
});

test('statsDepsToken treats a missing dependency as a stable stamp that flips when it appears', () => {
  const root = makeRoot();
  const tracker = path.join(root, 'data', 'applications.md');
  fs.writeFileSync(tracker, '# tracker\n');
  const missing = statsDepsToken(root, tracker);
  fs.writeFileSync(path.join(root, 'data', 'follow-ups.md'), '# follow-ups\n');
  assert.notEqual(statsDepsToken(root, tracker), missing, 'a dependency appearing invalidates');
});

test('createStatsRouteCache computes once per token and never caches failures', async () => {
  const cache = createStatsRouteCache();
  let calls = 0;
  const compute = async () => { calls += 1; return { available: true, stats: { calls } }; };

  const first = await cache.get('t1', compute);
  const second = await cache.get('t1', compute);
  assert.equal(calls, 1, 'a repeated token hits the cache, no second spawn');
  assert.deepEqual(second, first);

  await cache.get('t2', compute);
  assert.equal(calls, 2, 'a new token recomputes');

  // A failed compute (null) is not cached: the next call runs again.
  let failures = 0;
  const failing = async () => { failures += 1; return null; };
  assert.equal(await cache.get('t3', failing), null);
  assert.equal(await cache.get('t3', failing), null);
  assert.equal(failures, 2, 'a spawn failure is never cached');

  // A null token disables caching entirely.
  let disabled = 0;
  const uncached = async () => { disabled += 1; return { ok: true }; };
  await cache.get(null, uncached);
  await cache.get(null, uncached);
  assert.equal(disabled, 2, 'a null token never caches');
});

test('STATS_DEP_FILES names the files stats.mjs reads', () => {
  assert.deepEqual(STATS_DEP_FILES, [
    path.join('data', 'scan-history.tsv'),
    path.join('data', 'follow-ups.md'),
    path.join('data', 'scan-runs.tsv'),
    path.join('data', 'portal-health.tsv'),
    'portals.yml',
  ]);
});

// End-to-end through the real route module: the first GET spawns stats.mjs
// against a temp data root, and touching an input file invalidates the cache
// (the spawn-count semantics themselves are covered by the unit tests above).
test('GET /api/stats spawns against the data root and revalidates on input change', async (t) => {
  if (!process.features?.typescript) {
    t.skip('this Node cannot import route.ts (no type stripping)');
    return;
  }
  const checkout = path.dirname(path.dirname(new URL(import.meta.url).pathname));
  await import('../web/tests/helpers/web-ts-alias-loader.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-route-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'scan-history.tsv'), 'url\tdiscovered\tstatus\tdate\n');
  fs.writeFileSync(path.join(root, 'portals.yml'), 'job_boards: []\n');
  fs.writeFileSync(path.join(root, 'data', 'applications.md'), '# Applications\n');
  process.env.CAREER_OPS_DATA_DIR = root;
  process.chdir(path.join(checkout, 'web'));

  try {
    const { GET } = await import('../web/src/app/api/stats/route.ts');
    const first = await (await GET()).json();
    assert.equal(first.available, true, 'first call runs stats.mjs');
    assert.ok(first.stats && typeof first.stats === 'object');

    const second = await (await GET()).json();
    assert.deepEqual(second, first, 'unchanged inputs return the same payload');

    fs.appendFileSync(path.join(root, 'data', 'scan-history.tsv'), 'https://example.com/j/1\t2026-01-01\tfound\t2026-01-01\n');
    const third = await (await GET()).json();
    assert.equal(third.available, true, 'a changed input recomputes');
    assert.notDeepEqual(third, first, 'the recomputed payload reflects the new row');
  } finally {
    delete process.env.CAREER_OPS_DATA_DIR;
    process.chdir(checkout);
  }
});
