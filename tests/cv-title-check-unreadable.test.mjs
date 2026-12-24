import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../cv-title-check.mjs', import.meta.url));

test('the CLI reports an unreadable canonical CV without throwing', () => {
  const root = mkdtempSync(join(tmpdir(), 'cv-title-check-unreadable-'));
  try {
    const cv = join(root, 'cv.md');
    const payload = join(root, 'payload.json');
    mkdirSync(cv);
    writeFileSync(payload, '{}');
    const result = spawnSync(process.execPath, [script, payload], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: root },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Error: could not read canonical CV/);
    assert.ok(result.stderr.includes(cv));
    assert.doesNotMatch(result.stderr, /\n\s+at /);
    assert.equal(result.stdout, '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
