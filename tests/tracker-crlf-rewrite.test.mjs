// tests/tracker-crlf-rewrite.test.mjs: normalize-statuses.mjs and
// mark-pdf-ready.mjs rewrite one tracker row. On a CRLF tracker the row came
// back with a bare LF while every other line kept CRLF.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 3 | 2026-01-05 | PipeCo | Engineer | 4/5 | applied | ❌ | [3](reports/003-pipeco-2026-01-05.md) | seed |',
  '',
].join('\r\n');

function run(script, args) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'tracker-crlf-'));
  try {
    mkdirSync(join(dataRoot, 'data'), { recursive: true });
    const apps = join(dataRoot, 'data', 'applications.md');
    writeFileSync(apps, TRACKER);
    const r = spawnSync(process.execPath, [join(ROOT, script), ...args], {
      cwd: ROOT,
      encoding: 'utf-8',
      timeout: 60_000,
      env: { ...process.env, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_TRACKER: '' },
    });
    assert.equal(r.status, 0, describeSpawn(r, `${script} exited ${r.status}\n\n`));
    return readFileSync(apps, 'utf-8');
  } finally {
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

for (const [script, args] of [['normalize-statuses.mjs', []], ['mark-pdf-ready.mjs', ['3']]]) {
  test(`${script} keeps CRLF on the row it rewrites`, () => {
    const out = run(script, args);
    assert.notEqual(out, TRACKER, 'the row must have changed');
    assert.ok(!/[^\r]\n/.test(out), 'every line must still end in CRLF');
  });
}
