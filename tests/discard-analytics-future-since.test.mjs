import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

test('discard-analytics --since refuses a future date, matching github-evidence', () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'discard-analytics.mjs'), '--since', '2099-01-01'], { encoding: 'utf8' });
  assert.ok(exitedNonZero(r), describeSpawn(r, 'a future --since must exit non-zero'));
  assert.match(r.stderr, /--since must be on or before today/);
});
