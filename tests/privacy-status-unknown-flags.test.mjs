// privacy-status must refuse a flag it does not know. `--josn` used to print the
// human table at exit 0, so a script piping it to a JSON parser failed far from
// the cause.
//
// Run:  node --test tests/privacy-status-unknown-flags.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function run(args) {
  const scratch = mkdtempSync(join(tmpdir(), 'privacy-status-flags-'));
  try {
    const env = { ...process.env, CAREER_OPS_ROOT: scratch };
    for (const key of Object.keys(env)) {
      if (/^PRIVACY_/.test(key) || key === 'CAREER_OPS_PRIVACY') delete env[key];
    }
    return spawnSync(process.execPath, [join(ROOT, 'privacy-status.mjs'), ...args], {
      cwd: scratch, env, encoding: 'utf8', windowsHide: true,
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

for (const bad of [['--josn'], ['--json=1'], ['json'], ['--json', '--verbose']]) {
  test(`${bad.join(' ')} is rejected with exit 3 (usage) and no report`, () => {
    const r = run(bad);
    assert.equal(r.status, 3, r.stderr);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /unrecognized flag|unexpected argument/);
  });
}

test('--json still prints the JSON report', () => {
  const r = run(['--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(typeof JSON.parse(r.stdout).state, 'string');
});

test('no flag still prints the human table', () => {
  const r = run([]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /privacy guard — status/);
});

test('--help prints usage and exits 0', () => {
  const r = run(['--help']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Usage: node privacy-status\.mjs/);
});
