// tests/reeval-candidates-empty-tracker.test.mjs — an empty --tracker is
// refused instead of being read as "no flag".
//
// requireOperand refuses `--tracker=` and a swallowed flag, but not an empty
// string after the flag, which is what an unset shell variable produces. The
// CLI read `trackerArg ? canonicalizeTrackerPath(trackerArg) : resolveTrackerPath(dataRoot)`,
// so `--tracker ""` listed the data root's re-evaluation candidates instead of
// the tracker it was pointed at, at exit 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';
import { canonicalizeTrackerPath } from '../path-resolver.mjs';

const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-11-01 | Acme | Data Engineer | 4.0/5 | Evaluated | ❌ | — | |',
  '',
].join('\n');

function withRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), 'reeval-empty-tracker-'));
  try {
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'applications.md'), TRACKER);
    const run = (...args) => spawnSync(NODE, [join(ROOT, 'reeval-candidates.mjs'), ...args], {
      cwd: tmpdir(), encoding: 'utf-8', timeout: 60000,
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '', CAREER_OPS_PROFILE: '' },
    });
    return fn(run, root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('an empty or blank --tracker exits 1 and prints no report', () => {
  withRoot((run) => {
    for (const args of [['--tracker', ''], ['--tracker', '   '], ['--json', '--tracker', ''], ['--tracker', '', '--help']]) {
      const r = run(...args);
      assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /--tracker requires a value/, r.stderr);
      assert.equal(r.stdout, '', `${JSON.stringify(args)} printed a report`);
    }
  });
});

test('control: a real --tracker path and no flag still read the tracker', () => {
  withRoot((run, root) => {
    for (const args of [['--json'], ['--json', '--tracker', join(root, 'data', 'applications.md')]]) {
      const r = run(...args);
      assert.equal(r.status, 0, `${JSON.stringify(args)}: exit ${r.status}\n${r.stderr}`);
      assert.equal(JSON.parse(r.stdout).metadata.rowsChecked, 1, r.stdout);
    }
  });
});

test('a missing explicit tracker fails without printing an empty report', () => {
  withRoot((run, root) => {
    const missing = join(root, 'data', 'typo.md');
    const result = run('--json', '--tracker', missing);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /--tracker not found/);
    assert.ok(result.stderr.includes(canonicalizeTrackerPath(missing)));
    assert.equal(result.stdout, '');
  });
});
