// tests/closing-soon-empty-paths.test.mjs — an empty --tracker, --jds or
// --interviews is refused instead of being read as "no flag".
//
// requireOperand refuses `--tracker=` and a swallowed flag, but not an empty
// string after the flag, which is what an unset shell variable produces.
// closing-soon read `valueOf('--tracker') || resolveTrackerPath(dataRoot)`, so
// `--tracker ""` listed the data root's closing dates instead of the tracker it
// was pointed at, at exit 0. --jds and --interviews fell back the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';

const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-11-01 | Acme | Data Engineer | 4.0/5 | Evaluated | ❌ | — | closes 2026-12-03 |',
  '',
].join('\n');

function withRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), 'closing-soon-empty-'));
  try {
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'applications.md'), TRACKER);
    // Only the temp root: an inherited CAREER_OPS_TRACKER (or any other
    // CAREER_OPS_* setting) would point the no-flag control at the developer's
    // own tracker.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
    const run = (...args) => spawnSync(NODE, [join(ROOT, 'closing-soon.mjs'), '--today', '2026-12-01', ...args], {
      encoding: 'utf-8', timeout: 30000, env: { ...env, CAREER_OPS_ROOT: root },
    });
    return fn(run, root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('an empty or blank path flag exits 1 and prints no report', () => {
  withRoot((run) => {
    for (const args of [
      ['--tracker', ''], ['--tracker', '   '], ['--json', '--tracker', ''],
      ['--jds', ''], ['--clashes', '--interviews', ''], ['--tracker', '', '--help'],
    ]) {
      const r = run(...args);
      const flag = args.find((a) => ['--tracker', '--jds', '--interviews'].includes(a));
      assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.stdout}${r.stderr}`);
      assert.match(r.stderr, new RegExp(`${flag} requires a value`), r.stderr);
      assert.equal(r.stdout, '', `${JSON.stringify(args)} printed a report`);
    }
  });
});

test('control: a real --tracker path and no flag still report', () => {
  withRoot((run, root) => {
    for (const args of [['--json'], ['--json', '--tracker', join(root, 'data', 'applications.md')]]) {
      const r = run(...args);
      assert.equal(r.status, 0, `${JSON.stringify(args)}: exit ${r.status}\n${r.stderr}`);
      assert.equal(JSON.parse(r.stdout).metadata.closingSoon, 1, r.stdout);
    }
  });
});
