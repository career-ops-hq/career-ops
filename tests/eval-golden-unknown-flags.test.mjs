// tests/eval-golden-unknown-flags.test.mjs — eval-golden refuses a flag it
// does not know instead of grading with the defaults.
//
// tests/eval-golden-flags.test.mjs pinned the value spellings; the remaining
// hole was a mistyped flag: `--modle gpt-4o-mini --allow-missing` was silently
// ignored, the run graded the cheap-stub fixtures under the default model id,
// and printed PASS at exit 0 — a CI verdict on a model nobody asked about.
//
// Run:  node --test tests/eval-golden-unknown-flags.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';

const run = (...args) => spawnSync(NODE, [join(ROOT, 'eval-golden.mjs'), ...args], {
  cwd: ROOT, encoding: 'utf-8', timeout: 60000,
});

test('a mistyped flag is refused instead of silently graded as the default model', () => {
  const r = run('--modle', 'gpt-4o-mini', '--allow-missing');
  assert.equal(r.status, 1, `exit ${r.status}\n${r.stdout}`);
  assert.match(r.stderr, /unrecognized flag.*--modle/s, r.stderr);
  assert.equal(r.stdout, '', 'the mistyped run still graded the golden set');
});

test('an unknown boolean flag is refused too', () => {
  const r = run('--replay', '--allowmissed');
  assert.equal(r.status, 1, `exit ${r.status}\n${r.stdout}`);
  assert.match(r.stderr, /unrecognized flag.*--allowmissed/s, r.stderr);
});

test('an unknown flag errors even when --help is present', () => {
  const r = run('--help', '--bogus');
  assert.equal(r.status, 1, `exit ${r.status}\n${r.stdout}`);
  assert.match(r.stderr, /unrecognized flag.*--bogus/s, r.stderr);
});

test('--help still prints usage and exits 0', () => {
  const r = run('--help');
  assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}`);
  assert.match(r.stdout, /golden-set eval harness/, r.stdout);
});

test('control: the documented replay run still passes', () => {
  const r = run('--replay', '--model', 'cheap-stub', '--allow-missing');
  assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /model "cheap-stub"/, r.stdout);
});
