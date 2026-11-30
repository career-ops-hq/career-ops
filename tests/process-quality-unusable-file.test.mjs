import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../process-quality.mjs', import.meta.url));

test('process-quality reports a non-file interview source without a stack trace', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-process-quality-unusable-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'data', 'active-interviews.md');
  mkdirSync(source, { recursive: true });

  for (const args of [[], ['--file', source]]) {
    const result = spawnSync(process.execPath, [script, ...args], {
      env: { ...process.env, CAREER_OPS_ROOT: dir },
      encoding: 'utf8',
      timeout: 5000,
    });

    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), `process-quality: cannot read ${source}: expected a regular file`);
  }
});
