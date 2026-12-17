// tests/check-output-names-cli-flags.test.mjs — the check-output-names CLI
// refuses a flag it does not know instead of silently running the audit.
//
// tests/check-output-names.test.mjs covers the audit itself; the CLI layer
// had no check, so `--jsn` fell through every `args.includes(...)` and ran
// the audit in plain text mode — a mistyped --json looked like "no machine
// output today" instead of an error. --help was handled, but only by a
// separate pre-check; both now go through lib/cli-flags validateFlags.
//
// Run:  node --test tests/check-output-names-cli-flags.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';

const run = (...args) => spawnSync(NODE, [join(ROOT, 'check-output-names.mjs'), ...args], {
  cwd: ROOT, encoding: 'utf-8', timeout: 60000,
});

test('a mistyped --jsn is refused instead of running the audit in text mode', () => {
  const r = run('--jsn');
  assert.equal(r.status, 1, `exit ${r.status}\n${r.stdout}`);
  assert.match(r.stderr, /unrecognized flag.*--jsn/s, r.stderr);
});

test('an unknown flag errors even when --help is present', () => {
  const r = run('--help', '--bogus');
  assert.equal(r.status, 1, `exit ${r.status}\n${r.stdout}`);
  assert.match(r.stderr, /unrecognized flag.*--bogus/s, r.stderr);
});

test('--help still prints usage and exits 0', () => {
  const r = run('--help');
  assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}`);
  assert.match(r.stdout, /check-output-names\.mjs \[--json\]/, r.stdout);
});

test('control: the built-in self-test still passes', () => {
  const r = run('--self-test');
  assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}${r.stderr}`);
});
