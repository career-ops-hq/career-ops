import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

test('calibration drops undone interviews and offers but keeps surviving interview evidence', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'calibrate-ledger-undo-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  mkdirSync(data);
  const tracker = join(data, 'applications.md');
  writeFileSync(tracker, [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-09-01 | Acme | Engineer | 4.6/5 | Applied | — | — | |',
    '| 2 | 2026-09-01 | Globex | Engineer | 4.7/5 | Applied | — | — | |',
    '',
  ].join('\n'));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const run = (script, ...args) => {
    const path = fileURLToPath(new URL(`../${script}`, import.meta.url));
    const result = spawnSync(process.execPath, [path, ...args], { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.status, 0, describeSpawn(result, `${script} ${args.join(' ')}`));
    return result.stdout;
  };

  run('set-status.mjs', '--row', '1', 'Interview');
  run('set-status.mjs', '--row', '1', '--undo');
  run('set-status.mjs', '--row', '2', 'Interview');
  run('set-status.mjs', '--row', '2', 'Offer');
  run('set-status.mjs', '--row', '2', '--undo');
  run('set-status.mjs', '--row', '2', 'Rejected');

  const result = JSON.parse(run('calibrate.mjs', '--json', '--min-band-n', '1'));
  assert.equal(result.inFlight, 1);
  assert.equal(result.resolved, 1);
  assert.deepEqual(result.bands.find((band) => band.band === '>=4.5'), {
    band: '>=4.5', n: 1, interviews: 1, offers: 0, interviewRate: 100, offerRate: 0,
  });
});
