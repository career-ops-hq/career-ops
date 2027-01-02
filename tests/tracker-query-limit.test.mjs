// tests/tracker-query-limit.test.mjs — `tracker.mjs query --limit` takes a
// positive integer, the same rule as --id.
//
// parseInt read `--limit abc`, `--limit -1` and `--limit ""` as no limit, so
// a mistyped limit printed every row at exit 0, and `--limit 1.5` as 1. The
// `--limit=` form was already refused.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'tracker-query-limit-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'data'));
writeFileSync(join(root, 'data', 'applications.md'), [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-09-01 | Acme | Engineer | 4.2/5 | Applied | ❌ | — | fictional |',
  '| 2 | 2026-09-02 | Globex | Designer | 3.1/5 | Applied | ❌ | — | fictional |',
  '| 3 | 2026-09-03 | Initech | Analyst | 3.5/5 | Applied | ❌ | — | fictional |',
].join('\n') + '\n');

function query(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'tracker.mjs'), 'query', ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

test('a --limit that is not a positive integer exits 1 instead of printing every row', () => {
  for (const value of ['abc', '-1', '', '0', '1.5']) {
    const r = query('--json', '--limit', value);
    assert.equal(r.status, 1, `--limit ${JSON.stringify(value)}\n${describeSpawn(r)}`);
    // An empty value is refused by the shared flag guard (lib/cli-flags.mjs).
    assert.match(r.stderr, value === '' ? /--limit requires a value/ : /--limit must be a positive integer/);
  }
});

test('control: --limit N still caps the rows, in both spellings', () => {
  for (const args of [['--limit', '2'], ['--limit=2']]) {
    const r = query('--json', ...args);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(JSON.parse(r.stdout).length, 2);
  }
  const all = query('--json');
  assert.equal(all.status, 0, describeSpawn(all));
  assert.equal(JSON.parse(all.stdout).length, 3);
});
