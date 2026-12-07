// tests/check-table-freshness-bare-flags.test.mjs — a trailing --today or
// --max-age-months with no value is a usage error.
//
// flagValue() returns undefined both for an absent flag and for one given as
// the last argument, so `check-table-freshness.mjs --today` ran on the local
// day and `--max-age-months` on the configured threshold, at exit 0. An empty
// value (`--today=`) and a flag-looking one (`--today --summary`) were already
// refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../check-table-freshness.mjs', import.meta.url));

function run(t, args) {
  const root = mkdtempSync(join(tmpdir(), 'co-table-freshness-bare-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    env: { ...env, CAREER_OPS_ROOT: root },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.error, undefined, result.error?.message);
  return result;
}

for (const args of [
  ['--today'],
  ['--max-age-months'],
  ['--summary', '--today'],
  ['--today', '2026-08-18', '--max-age-months'],
  ['--max-age-months', '6', '--today'],
  ['--today', '2026-08-18', '--today'],
]) {
  test(`${args.join(' ')} exits 1 naming the flag with no value`, (t) => {
    const result = run(t, args);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), `Error: ${args[args.length - 1]} requires a value`);
  });
}

test('control: values given in either form are used', (t) => {
  for (const args of [['--today', '2026-08-18', '--max-age-months', '6'], ['--today=2026-08-18', '--max-age-months=6']]) {
    const result = run(t, args);
    assert.notEqual(result.status, null, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.today, '2026-08-18');
    assert.equal(report.maxAgeMonths, 6);
  }
});

test('control: empty and flag-looking values keep their own messages', (t) => {
  assert.match(run(t, ['--today=']).stderr, /Invalid --today value "" — expected YYYY-MM-DD/);
  assert.match(run(t, ['--max-age-months', '--summary']).stderr, /invalid --max-age-months value "--summary"/);
});
