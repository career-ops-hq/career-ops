import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('discard-analytics --since refuses a future date, matching github-evidence', () => {
  const r = spawnSync(process.execPath, ['discard-analytics.mjs', '--since', '2099-01-01'], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--since must be on or before today/);
});
