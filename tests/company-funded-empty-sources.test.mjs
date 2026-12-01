// tests/company-funded-empty-sources.test.mjs — `--sources ""` is a usage
// error, as `--sources=` already is and as an empty --limit, --months or
// --sort already is.
//
// requireOperand refuses `--sources=` and a swallowed flag, but an empty
// string after the flag (a shell variable that expanded to nothing), or a
// list of only commas, named no source and was read as the default list, so
// every default news source was fetched at exit 0.
//
// With the fix, each case below exits before anything is fetched.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'company-funded-empty-sources-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));

function run(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'company-funded.mjs'), ...args], { cwd: root, encoding: 'utf-8', env, timeout: 30_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

test('--sources naming no source exits 1 instead of fetching every default source', () => {
  for (const value of ['', '  ', ',', ' , ']) {
    const r = run('--dry-run', '--json', '--sources', value);
    assert.equal(r.status, 1, `--sources ${JSON.stringify(value)}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /--sources must name at least one of: techcrunch/);
    assert.equal(r.stdout, '');
  }
});

test('a bad value fails before --help exits 0, as the `=` form does', () => {
  for (const args of [['--sources', '', '--help'], ['-h', '--limit', '']]) {
    const r = run(...args);
    assert.equal(r.status, 1, `${JSON.stringify(args)}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /--(sources|limit) must/);
  }
});

test('control: --help alone still exits 0', () => {
  const r = run('--help');
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.stdout, /--sources <csv>/);
});
