// tests/web-stats-route-cache.test.mjs — /api/stats caches its payload keyed
// on the stats.mjs input files' stamps (#8396).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStatsRouteCache, localImportClosure, statsDepsToken, STATS_DEP_FILES } from '../../src/lib/stats-cache.mjs';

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

test('createStatsRouteCache shares one in-flight compute between concurrent misses', async () => {
  const cache = createStatsRouteCache();
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const compute = async () => { calls += 1; await gate; return { available: true, n: calls }; };
  const burst = [cache.get('t1', compute), cache.get('t1', compute), cache.get('t1', compute)];
  release();
  const bodies = await Promise.all(burst);
  assert.equal(calls, 1, 'three concurrent misses spawn once');
  assert.deepEqual(bodies[1], bodies[0]);
  assert.deepEqual(bodies[2], bodies[0]);

  // A different token does not join the other token's compute.
  let other = 0;
  await cache.get('t2', async () => { other += 1; return { ok: true }; });
  assert.equal(other, 1);

  // A failed shared compute is shared by the burst but not remembered.
  let failures = 0;
  const failing = async () => { failures += 1; await Promise.resolve(); return null; };
  await Promise.all([cache.get('t3', failing), cache.get('t3', failing)]);
  assert.equal(failures, 1);
  await cache.get('t3', failing);
  assert.equal(failures, 2, 'the failure was not cached');
});

test('statsDepsToken changes with the local day, so a payload does not outlive midnight', () => {
  const root = makeRoot();
  const tracker = path.join(root, 'data', 'applications.md');
  fs.writeFileSync(tracker, '# tracker\n');
  const evening = statsDepsToken(root, tracker, { now: new Date(2026, 11, 6, 23, 59) });
  assert.equal(statsDepsToken(root, tracker, { now: new Date(2026, 11, 6, 0, 1) }), evening, 'same local day, same token');
  assert.notEqual(statsDepsToken(root, tracker, { now: new Date(2026, 11, 7, 0, 1) }), evening, 'next local day invalidates');
});

test('statsDepsToken tracks the profile file, including a CAREER_OPS_PROFILE override', () => {
  const root = makeRoot();
  const tracker = path.join(root, 'data', 'applications.md');
  fs.writeFileSync(tracker, '# tracker\n');
  const profile = path.join(root, 'config', 'profile.yml');
  fs.mkdirSync(path.dirname(profile), { recursive: true });
  fs.writeFileSync(profile, 'follow_ups:\n  enabled: true\n');
  // A runner that exports CAREER_OPS_PROFILE would point the default lookup at
  // its own file: clear it for the default-profile half, restore it after.
  const saved = process.env.CAREER_OPS_PROFILE;
  delete process.env.CAREER_OPS_PROFILE;
  try {
    const before = statsDepsToken(root, tracker);
    fs.writeFileSync(profile, 'follow_ups:\n  enabled: false\n');
    assert.notEqual(statsDepsToken(root, tracker), before, 'a profile edit invalidates');

    const override = path.join(root, 'elsewhere.yml');
    fs.writeFileSync(override, 'follow_ups:\n  enabled: true\n');
    process.env.CAREER_OPS_PROFILE = override;
    const viaOverride = statsDepsToken(root, tracker);
    fs.writeFileSync(override, 'follow_ups:\n  enabled: false\n');
    assert.notEqual(statsDepsToken(root, tracker), viaOverride, 'an edit to the override file invalidates');
  } finally {
    if (saved === undefined) delete process.env.CAREER_OPS_PROFILE;
    else process.env.CAREER_OPS_PROFILE = saved;
  }
});

test('statsDepsToken changes when a checkout file the payload is computed from changes', () => {
  const root = makeRoot();
  const tracker = path.join(root, 'data', 'applications.md');
  fs.writeFileSync(tracker, '# tracker\n');
  const script = path.join(root, 'stats.mjs');
  const states = path.join(root, 'states.yml');
  fs.writeFileSync(script, '// v1\n');
  fs.writeFileSync(states, 'states: []\n');
  const codeFiles = [script, states];
  const before = statsDepsToken(root, tracker, { codeFiles });
  assert.equal(statsDepsToken(root, tracker, { codeFiles }), before, 'unchanged code, same token');
  fs.writeFileSync(script, '// v2, longer\n');
  const afterScript = statsDepsToken(root, tracker, { codeFiles });
  assert.notEqual(afterScript, before, 'a replaced stats.mjs invalidates');
  fs.writeFileSync(states, 'states:\n  - id: applied\n');
  assert.notEqual(statsDepsToken(root, tracker, { codeFiles }), afterScript, 'an edited states.yml invalidates');
});

test('localImportClosure follows relative imports transitively, through cycles, and notices a new import', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-closure-'));
  fs.mkdirSync(path.join(dir, 'lib'));
  const w = (rel, text) => fs.writeFileSync(path.join(dir, rel), text);
  w('entry.mjs', "import { b } from './b.mjs';\nimport fs from 'node:fs';\nimport yaml from 'js-yaml';\n");
  w('b.mjs', "import { c } from './lib/c.mjs';\nexport const b = 1;\n");
  w('lib/c.mjs', "export * from '../b.mjs';\nconst d = await import('./d.mjs');\n");
  w('lib/d.mjs', "export const d = 1;\n");
  w('unrelated.mjs', 'export const x = 1;\n');
  const rel = (files) => files.map((f) => path.relative(dir, f).split(path.sep).join('/'));
  assert.deepEqual(rel(localImportClosure(path.join(dir, 'entry.mjs'))), ['b.mjs', 'entry.mjs', 'lib/c.mjs', 'lib/d.mjs']);

  // An import added to a dependency shows up on the next call.
  w('lib/d.mjs', "import './e.mjs';\nexport const d = 2;\n");
  w('lib/e.mjs', 'export const e = 1;\n');
  assert.ok(rel(localImportClosure(path.join(dir, 'entry.mjs'))).includes('lib/e.mjs'));
});

test('localImportClosure keeps an unreadable dependency listed so its restoration is noticed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-closure-gone-'));
  const w = (rel, text) => fs.writeFileSync(path.join(dir, rel), text);
  const names = (files) => files.map((f) => path.basename(f));
  w('entry.mjs', "import './b.mjs';\n");
  w('b.mjs', "export const b = 1;\n");
  const entry = path.join(dir, 'entry.mjs');
  assert.deepEqual(names(localImportClosure(entry)), ['b.mjs', 'entry.mjs']);

  fs.rmSync(path.join(dir, 'b.mjs'));
  assert.deepEqual(names(localImportClosure(entry)), ['b.mjs', 'entry.mjs'], 'a vanished import stays in the list');

  // Back again, now importing something new: the closure must follow.
  w('b.mjs', "import './c.mjs';\nexport const b = 2;\n");
  w('c.mjs', 'export const c = 1;\n');
  assert.deepEqual(names(localImportClosure(entry)), ['b.mjs', 'c.mjs', 'entry.mjs']);
});

test('the real stats.mjs closure covers the modules that shape its payload', () => {
  const checkout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const names = localImportClosure(path.join(checkout, 'stats.mjs')).map((f) => path.relative(checkout, f).split(path.sep).join('/'));
  for (const expected of ['stats.mjs', 'followup-cadence.mjs', 'funnel-stages.mjs', 'tracker-parse.mjs', 'path-resolver.mjs', 'lib/local-today.mjs', 'lib/yaml-document.mjs']) {
    assert.ok(names.includes(expected), `${expected} missing from ${names.join(', ')}`);
  }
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
  const checkout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  await import('../helpers/web-ts-alias-loader.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-route-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'scan-history.tsv'), 'url\tdiscovered\tstatus\tdate\n');
  fs.writeFileSync(path.join(root, 'portals.yml'), 'job_boards: []\n');
  fs.writeFileSync(path.join(root, 'data', 'applications.md'), '# Applications\n');
  // CAREER_OPS_ROOT beats CAREER_OPS_DATA_DIR in the core's resolver, so a runner
  // that exports it would have this test read its own tree: pin both, restore both.
  const saved = { root: process.env.CAREER_OPS_ROOT, dataDir: process.env.CAREER_OPS_DATA_DIR, profile: process.env.CAREER_OPS_PROFILE, tracker: process.env.CAREER_OPS_TRACKER };
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_DATA_DIR = root;
  delete process.env.CAREER_OPS_PROFILE;
  // CAREER_OPS_TRACKER relocates the tracker for both the route and stats.mjs.
  delete process.env.CAREER_OPS_TRACKER;
  process.chdir(path.join(checkout, 'web'));

  try {
    const { GET } = await import('../../src/app/api/stats/route.ts');
    const first = await (await GET()).json();
    assert.equal(first.available, true, 'first call runs stats.mjs');
    assert.ok(first.stats && typeof first.stats === 'object');

    const second = await (await GET()).json();
    assert.deepEqual(second, first, 'unchanged inputs return the same payload');

    fs.appendFileSync(path.join(root, 'data', 'scan-history.tsv'), 'https://example.com/j/1\t2026-01-01\tfound\t2026-01-01\n');
    const third = await (await GET()).json();
    assert.equal(third.available, true, 'a changed input recomputes');
    assert.notDeepEqual(third, first, 'the recomputed payload reflects the new row');

    // The profile's cadence feeds the cold count, so editing it must show up
    // without touching any other input file.
    fs.writeFileSync(path.join(root, 'data', 'applications.md'), '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 1 | 2026-11-01 | A | R | 4.0/5 | Applied | | | |\n');
    fs.writeFileSync(path.join(root, 'data', 'follow-ups.md'), '| # | App# | Date | Company | Role | Channel | Contact | Notes |\n|---|---|---|---|---|---|---|---|\n| 1 | 1 | 2026-11-08 | A | R | email | x | |\n| 2 | 1 | 2026-11-15 | A | R | email | x | |\n');
    fs.mkdirSync(path.join(root, 'config'), { recursive: true });
    fs.writeFileSync(path.join(root, 'config', 'profile.yml'), 'followup_cadence:\n  applied_max_followups: 2\n');
    const cold = await (await GET()).json();
    assert.equal(cold.stats.tracker.activeAppsCold, 1, 'two follow-ups at a limit of 2 is cold');
    fs.writeFileSync(path.join(root, 'config', 'profile.yml'), 'followup_cadence:\n  applied_max_followups: 5\n');
    const warm = await (await GET()).json();
    assert.equal(warm.stats.tracker.activeAppsCold, 0, 'a profile change recomputes the cold count');
  } finally {
    for (const [name, value] of [['CAREER_OPS_ROOT', saved.root], ['CAREER_OPS_DATA_DIR', saved.dataDir], ['CAREER_OPS_PROFILE', saved.profile], ['CAREER_OPS_TRACKER', saved.tracker]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    process.chdir(checkout);
  }
});
