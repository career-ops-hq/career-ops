import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../process-quality.mjs', import.meta.url));
const legacyInterviews = '| Company | Notes |\n|---|---|\n| Fixture Employer | [process-friction] |\n';

function run(root, ...args) {
  return spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, CAREER_OPS_ROOT: root },
    encoding: 'utf8',
    timeout: 5000,
  });
}

test('process-quality reports a non-file interview source without a stack trace', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-process-quality-unusable-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'data', 'active-interviews.md');
  mkdirSync(source, { recursive: true });

  for (const args of [[], ['--file', source]]) {
    const result = run(dir, ...args);

    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), `process-quality: cannot read ${source}: expected a regular file`);
  }
});

test('process-quality falls back to the legacy file when the preferred file is absent', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-process-quality-legacy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'active-interviews.md'), legacyInterviews);

  const fallback = run(dir);
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.equal(JSON.parse(fallback.stdout).metadata.totalRows, 1);

  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'data', 'active-interviews.md'), '');
  const preferred = run(dir);
  assert.equal(preferred.status, 0, preferred.stderr);
  assert.equal(JSON.parse(preferred.stdout).metadata.totalRows, 0);
});

test('process-quality reports an inaccessible preferred path instead of reading the legacy file', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-process-quality-permissions-'));
  const data = join(dir, 'data');
  const preferred = join(data, 'active-interviews.md');
  mkdirSync(data);
  t.after(() => {
    chmodSync(data, 0o700);
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'active-interviews.md'), legacyInterviews);
  writeFileSync(preferred, '');
  chmodSync(data, 0o600);
  assert.throws(() => statSync(preferred), { code: 'EACCES' });

  const result = run(dir);
  assert.equal(result.status, 1, result.stdout || result.stderr);
  assert.equal(result.stdout, '');
  assert.ok(result.stderr.startsWith(`process-quality: cannot read ${preferred}: EACCES`), result.stderr);
});
