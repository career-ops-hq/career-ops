// tests/calibrate-min-band-n.test.mjs — --min-band-n is read in both flag
// spellings and has to be a whole number.
//
// The CLI found the flag with indexOf('--min-band-n') and read the next token
// with parseInt. `--min-band-n=2` was invisible to indexOf, so the report ran
// on the default floor of 5; `--min-band-n 2.5` became 2 and `--min-band-n 3abc`
// became 3. All three exited 0 with no hint that the floor was not the one asked for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';

function withRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), 'calibrate-min-band-'));
  try {
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'applications.md'), [
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|------|---------|------|-------|--------|-----|--------|-------|',
      '| 1 | 2026-11-01 | Acme | Data Engineer | 4.0/5 | Evaluated | ❌ | — | |',
      '',
    ].join('\n'));
    const run = (...args) => spawnSync(NODE, [join(ROOT, 'calibrate.mjs'), ...args], {
      cwd: root, encoding: 'utf-8', timeout: 30000,
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '' },
    });
    return fn(run);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('--min-band-n=N sets the floor, the same as --min-band-n N', () => {
  withRoot((run) => {
    for (const args of [['--min-band-n', '2'], ['--min-band-n=2'], ['--min-band-n', ' 2 ']]) {
      const r = run(...args);
      assert.equal(r.status, 0, `${JSON.stringify(args)}: exit ${r.status}\n${r.stderr}`);
      assert.match(r.stdout, /floor 2 per band/, `${JSON.stringify(args)} ran on another floor\n${r.stdout}`);
    }
  });
});

test('a --min-band-n that is not a whole number of at least 1 is refused', () => {
  withRoot((run) => {
    for (const args of [
      ['--min-band-n', '2.5'], ['--min-band-n', '3abc'], ['--min-band-n=2.5'],
      ['--min-band-n', '0'], ['--min-band-n', '-1'],
    ]) {
      const r = run(...args);
      assert.equal(r.status, 2, `${JSON.stringify(args)}: exit ${r.status}\n${r.stdout}`);
      assert.match(r.stderr, /--min-band-n must be a positive integer/, r.stderr);
      assert.equal(r.stdout, '', `${JSON.stringify(args)} printed a report`);
    }
  });
});

test('a --min-band-n with no operand at all is refused by the shared flag guard', () => {
  // Missing operand, not malformed: validateFlags(requireOperand) rejects a
  // bare trailing `--min-band-n` and an empty `--min-band-n=` with a usage
  // error before calibrate's positive-integer check runs.
  withRoot((run) => {
    for (const args of [['--min-band-n='], ['--min-band-n'], ['--min-band-n', ''], ['--min-band-n', '  '], ['--min-band-n=  '], ['--min-band-n', '', '--help']]) {
      const r = run(...args);
      assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.stdout}`);
      assert.match(r.stderr, /--min-band-n requires a value/, r.stderr);
      assert.equal(r.stdout, '', `${JSON.stringify(args)} printed a report`);
    }
    const rBad = run('--jsoon');
    assert.equal(rBad.status, 1);
    assert.match(rBad.stderr, /unrecognized flag\(s\): --jsoon/);
    // validateFlags prints the error without the usage text, the convention
    // its other callers' tests pin (usage on stderr would read as --help).
    assert.doesNotMatch(rBad.stderr, /Usage:/);
  });
});

test('control: no flag keeps the default floor of 5', () => {
  withRoot((run) => {
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /floor 5 per band/, r.stdout);
  });
});
