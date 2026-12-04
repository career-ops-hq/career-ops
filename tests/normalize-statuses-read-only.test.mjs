import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scriptUrl = new URL('../normalize-statuses.mjs', import.meta.url);
const script = fileURLToPath(scriptUrl);

for (const [invocation, args, expectedStatus] of [
  ['import', ['--input-type=module', '-e', `await import(${JSON.stringify(scriptUrl.href)})`], 0],
  ['help', [script, '--help'], 0],
  ['dry-run without a tracker', [script, '--dry-run'], 0],
  ['invalid flags', [script, '--dryrun'], 1],
]) {
  test(`normalize-statuses leaves the data directory alone on ${invocation}`, (t) => {
    const dataRoot = mkdtempSync(join(tmpdir(), 'co-normalize-read-only-'));
    t.after(() => rmSync(dataRoot, { recursive: true, force: true }));

    const run = spawnSync(process.execPath, args, {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_TRACKER: '' },
    });
    assert.equal(run.status, expectedStatus, run.stderr);
    assert.deepEqual(readdirSync(dataRoot), []);
  });
}
