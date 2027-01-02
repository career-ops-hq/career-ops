// tests/calibrate-timeout-offline.test.mjs — calibrate counts a Timeout or
// Offline row as an application that ended without an interview.
//
// Both states joined templates/states.yml in #10072. computeCalibration() had
// no entry for them, so the row reached `else continue` beside Evaluated and
// SKIP: not resolved, not in flight, not unscored. The silent applications
// left the bands and the interview rate of what remained went up.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { ROOT, NODE } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { computeCalibration } from '../calibrate.mjs';

const dirs = [];
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const row = (num, status, score = 4.6) => ({ num, company: `C${num}`, score, status });
const topBand = (result) => result.bands.find((b) => b.band === '>=4.5');

test('every state the tracker files under rejected resolves without an interview', () => {
  const { states } = load(readFileSync(join(ROOT, 'templates', 'states.yml'), 'utf-8'));
  const closed = states.filter((s) => s.dashboard_group === 'rejected').map((s) => s.label);
  assert.ok(closed.includes('Timeout') && closed.includes('Offline'), `states.yml groups under rejected: ${closed}`);
  for (const label of closed) {
    const result = computeCalibration([row(1, label)], new Map());
    assert.equal(result.resolved, 1, label);
    assert.equal(topBand(result).interviews, 0, label);
  }
});

test('an interview the ledger recorded still counts after the row went to Timeout', () => {
  const reached = new Map([[1, { reachedInterview: true, reachedOffer: false }]]);
  const result = computeCalibration([row(1, 'Timeout'), row(2, 'Timeout')], new Map(), { reached });
  assert.equal(result.resolved, 2);
  assert.equal(topBand(result).interviews, 1);
});

test('the report counts Timeout and Offline rows in the interview rate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'calibrate-timeout-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'data'));
  const statuses = ['Interview', 'Timeout', 'Timeout', 'Offline', 'Interview'];
  writeFileSync(join(dir, 'data', 'applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    ...statuses.map((s, i) => `| ${i + 1} | 2026-03-0${i + 1} | Acme ${i + 1} | Data Engineer | 4.6/5 | ${s} | ✅ | — | |`),
    '',
  ].join('\n'));
  const env = { ...process.env };
  // Inherited overrides would point the run at the developer's own files, and
  // environment names are case-insensitive on Windows.
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = dir;
  const r = spawnSync(NODE, [join(ROOT, 'calibrate.mjs')], { cwd: dir, env, encoding: 'utf-8', timeout: 30000, windowsHide: true });
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.stdout, /Resolved outcomes: 5 /, describeSpawn(r));
  assert.match(r.stdout, /\| >=4\.5 \| 5 \| 2 \| 0 \| 40% /, describeSpawn(r));
});
