// tests/scan-topdev-empty-keyword.test.mjs — `--keyword ""` is a usage error,
// as `--keyword=` already is and as scan-interamt.mjs already treats it.
//
// requireOperand refuses `--keyword=` and a swallowed flag, but an empty
// string after the flag (a shell variable that expanded to nothing) read as
// absent, so the scan ran every configured TopDev search instead of the one
// keyword asked for.
//
// portals.yml here has no topdev_searches. A run without --keyword stops at
// the configuration check and nothing is fetched; a run with a named
// --keyword needs no configured block at all (the resolver tests in
// tests/scan-topdev.test.mjs pin that), so the spawn control below uses the
// no-keyword form.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'scan-topdev-empty-keyword-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'data'));
writeFileSync(join(root, 'portals.yml'), 'tracked_companies: []\n');

function run(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'scan-topdev.mjs'), ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

test('--keyword "" exits 1 before reading portals.yml, like --keyword=', () => {
  for (const args of [['--keyword', ''], ['--keyword', '  '], ['--keyword='], ['--dry-run', '--keyword', '']]) {
    const r = run(...args);
    assert.equal(r.status, 1, `${JSON.stringify(args)}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /--keyword requires a value/);
    assert.doesNotMatch(r.stderr, /topdev_searches/);
  }
});

test('--keyword "" fails before --help exits 0', () => {
  for (const args of [['--keyword', '', '--help'], ['-h', '--keyword', '']]) {
    const r = run(...args);
    assert.equal(r.status, 1, `${JSON.stringify(args)}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /--keyword requires a value/);
  }
});

test('control: a run without --keyword stops at the configuration check', () => {
  const r = run('--dry-run');
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /No `topdev_searches` configured/);
});
