// tests/tracker-empty-filter.test.mjs — an empty `query` filter or `export
// --out` is a usage error, as the `=` form already is.
//
// requireOperand refuses `--company=` and a swallowed flag, but an empty
// string after the flag (a shell variable that expanded to nothing) read as
// absent: `query --company ""` dropped the filter and printed every row, and
// `export --out ""` wrote to stdout instead of the file asked for, at exit 0.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'tracker-empty-filter-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'data'));
writeFileSync(join(root, 'data', 'applications.md'), [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-09-01 | Acme | Engineer | 4.2/5 | Applied | ❌ | — | fictional |',
  '| 2 | 2026-09-02 | Globex | Designer | 3.1/5 | Evaluated | ❌ | — | fictional |',
].join('\n') + '\n');

function tracker(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'tracker.mjs'), ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

test('an empty query filter exits 1 instead of printing every row', () => {
  for (const flag of ['--status', '--company', '--role', '--since']) {
    for (const value of ['', '  ']) {
      const r = tracker('query', '--json', flag, value);
      assert.equal(r.status, 1, `${flag} ${JSON.stringify(value)}\n${describeSpawn(r)}`);
      assert.match(r.stderr, new RegExp(`${flag} requires a value`));
      assert.equal(r.stdout, '');
    }
  }
});

test('export --out "" exits 1 instead of writing to stdout', () => {
  const r = tracker('export', '--out', '');
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /--out requires a value/);
  assert.equal(r.stdout, '');
});

test('an empty value fails before --help exits 0', () => {
  for (const args of [['query', '--company', '', '--help'], ['export', '-h', '--out', '']]) {
    const r = tracker(...args);
    assert.equal(r.status, 1, `${args.join(' ')}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /requires a value/);
  }
});

test('control: a real filter still narrows the rows', () => {
  const r = tracker('query', '--json', '--company', 'Acme');
  assert.equal(r.status, 0, describeSpawn(r));
  assert.deepEqual(JSON.parse(r.stdout).map(row => row.company), ['Acme']);
});
