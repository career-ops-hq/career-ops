// tests/batch-runner-state-full-disk.test.mjs — a write that fails does not
// cost batch-state.tsv its rows.
//
// update_state_unlocked copies the file row by row and renames the copy over it.
// It did not check the writes, so on a full disk the cut-off copy took the
// file's place, the update counted as saved, and the offers behind the cut were
// evaluated again.
//
// Run:  node --test tests/batch-runner-state-full-disk.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, ownRootEnv, rmSync, installHeadlessLaunch } from './helpers.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries';
const done = (id) => `${id}\thttp://localhost/jobs/${id}\tcompleted\t-\t-\t00${id}\t4.2\t-\t0`;
const BEFORE = [HEADER, done(7), done(8), done(9)].join('\n');

/** One pending offer next to three finished ones. `fault` is bash that can define functions. */
function run(fault, before, verify, args = []) {
  const root = mkdtempSync(join(tmpdir(), 'batch-state-full-'));
  try {
    const batch = join(root, 'batch');
    const bin = join(root, 'bin');
    for (const dir of [batch, bin, join(root, 'reports')]) mkdirSync(dir);
    copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
    installHeadlessLaunch(root);
    writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
    // localhost is refused by the JD prefetch guard, so nothing touches the network.
    writeFileSync(join(batch, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\t-\n');
    if (before !== null) writeFileSync(join(batch, 'batch-state.tsv'), before);
    writeFileSync(join(root, 'reserve-report-num.mjs'), [
      "import fs from 'node:fs';",
      "const log = new URL('./reserve.log', import.meta.url);",
      "fs.appendFileSync(log, `${process.argv.slice(2).join(' ')}\\n`);",
      "if (process.argv[2] !== '--release') console.log('010');", '',
    ].join('\n'));
    for (const name of ['merge-tracker', 'reconcile-pipeline', 'verify-pipeline']) writeFileSync(join(root, `${name}.mjs`), '');
    writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\ntouch "$FAULT_DIR/worker-ran"\nexit 1\n', { mode: 0o755 });
    // Bash reads this file before the runner, and a function wins over a builtin.
    // A sleep that does not wait would run out the worker's time limit at once,
    // so that limit is off.
    writeFileSync(join(root, 'fault.sh'), `sleep() { :; }\n${fault}\n`);
    const posix = (path) => path.replaceAll('\\', '/');
    const r = spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model', '--worker-timeout', '0', ...args], {
      encoding: 'utf8', timeout: 60_000,
      env: ownRootEnv({ PATH: bin + delimiter + process.env.PATH, BASH_ENV: posix(join(root, 'fault.sh')), FAULT_DIR: posix(root) }),
    });
    assert.ifError(r.error);
    const read = (name) => (existsSync(join(root, name)) ? readFileSync(join(root, name), 'utf8') : '');
    verify({
      result: r,
      state: read('batch/batch-state.tsv'),
      exists: existsSync(join(batch, 'batch-state.tsv')),
      leftovers: readdirSync(batch).filter((name) => name.includes('.tmp')),
      workerRan: existsSync(join(root, 'worker-ran')),
      reservations: read('reserve.log').split('\n').filter(Boolean),
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// The disk has no room left by the time the row of offer 8 is copied.
const failRow8 = (when) => `printf() {
  if [[ "$1" == '%s\\t%s\\t%s\\t'* && "$2" == 8 ]] && ${when}; then echo 'printf: write error: No space left on device' >&2; return 1; fi
  builtin printf "$@"
}`;

test('a full disk leaves the state file as it was, and no worker starts', () => {
  run(failRow8('true'), `${BEFORE}\n`, ({ result, state, leftovers, workerRan, reservations }) => {
    assert.equal(state, `${BEFORE}\n`, describeSpawn(result));
    assert.deepEqual(leftovers, []);
    assert.equal(workerRan, false, 'a worker started without a row in the state file');
    assert.ok(reservations.includes('--release 010'), `the number was not given back: ${reservations}`);
  });
});

test('a state file that cannot be read to its end is left as it was', () => {
  const fault = `cat() {
  if [[ "$1" == *batch-state.tsv ]]; then head -2 "$1"; echo 'cat: Input/output error' >&2; return 1; fi
  command cat "$@"
}`;
  run(fault, `${BEFORE}\n`, ({ result, state, leftovers, workerRan }) => {
    assert.equal(state, `${BEFORE}\n`, describeSpawn(result));
    assert.deepEqual(leftovers, []);
    assert.equal(workerRan, false);
  });
});

test('an update that fails once is written whole by its retry', () => {
  run(failRow8('mkdir "$FAULT_DIR/failed-once" 2>/dev/null'), `${BEFORE}\n`, ({ result, state, workerRan }) => {
    const lines = state.trimEnd().split('\n');
    assert.deepEqual(lines.slice(0, 4), BEFORE.split('\n'), describeSpawn(result));
    assert.equal(lines.length, 5);
    assert.match(lines[4], /^1\t.*\tfailed\t/);
    assert.equal(workerRan, true, describeSpawn(result));
  });
});

test('a state file whose last line has no newline keeps that offer', () => {
  run('', BEFORE, ({ result, state }) => {
    assert.deepEqual(state.trimEnd().split('\n').slice(0, 4), BEFORE.split('\n'), describeSpawn(result));
  });
});

test('a header that is cut off does not stay behind', () => {
  const fault = `printf() {
  if [[ "$1" == 'id\\turl'* ]]; then builtin printf 'id\\turl'; return 1; fi
  builtin printf "$@"
}`;
  run(fault, '', ({ result, state, leftovers, workerRan }) => {
    assert.equal(state, '', describeSpawn(result));
    assert.deepEqual(leftovers, []);
    assert.ok(exitedNonZero(result), describeSpawn(result));
    assert.equal(workerRan, false);
  });
});

for (const [what, before] of [['no', null], ['an empty', '']]) {
  test(`a dry run with ${what} state file lists the offer and writes nothing`, () => {
    // Every rename and temporary file for the state fails, as on a full disk.
    const fault = `mktemp() { echo 'mktemp: No space left on device' >&2; return 1; }
mv() { touch "$FAULT_DIR/moved"; return 1; }`;
    run(fault, before, ({ result, state, exists, leftovers, workerRan }) => {
      assert.equal(result.status, 0, describeSpawn(result));
      assert.match(result.stdout, /#1: http:\/\/localhost\/jobs\/1/);
      assert.equal(exists, before !== null, 'the preview created the state file');
      assert.equal(state, '');
      assert.deepEqual(leftovers, []);
      assert.equal(workerRan, false);
    }, ['--dry-run']);
  });
}
