// tests/batch-runner-stop-waits.test.mjs — a stopped run ends its workers
// before it gives up the lock.
//
// Workers of a parallel run are background jobs. Ctrl+C or a TERM ended only
// the coordinator, which released batch-runner.pid. The workers went on, so a
// new run could start beside them and evaluate the same offers.
//
// Run:  node --test tests/batch-runner-stop-waits.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { getBash, ownRootEnv, rmSync, ROOT, installHeadlessLaunch } from './helpers.mjs';

const skip = process.platform === 'win32' && 'signals are not reliable on win32';
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function until(what, ready) {
  for (const end = Date.now() + 60_000; !ready();) {
    if (Date.now() > end) throw new Error(`no ${what} after 60 s`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

// Start the runner on two offers with a fake CLI, wait until `ready`, then stop it.
async function stopRun({ parallel, signal, worker, ready, group = signal !== 'SIGTERM', tee = false, mkdir = '', head = '', mv = '', sleep = '' }, verify) {
  const root = mkdtempSync(join(tmpdir(), 'batch-stop-waits-'));
  const marks = join(root, 'marks');
  const seen = (kind) => readdirSync(marks).filter((name) => name.startsWith(`${kind}-`));
  const additions = join(root, 'batch/tracker-additions');
  const records = join(root, 'batch/batch-state-recovery.d');
  let pids = [];
  try {
    for (const dir of ['batch', 'bin', 'reports', 'data', 'marks']) mkdirSync(join(root, dir));
    copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(root, 'batch/batch-runner.sh'));
    installHeadlessLaunch(root);
    writeFileSync(join(root, 'batch/batch-prompt.md'), 'Fixture prompt for {{URL}} {{ID}}\n');
    writeFileSync(join(root, 'batch/batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttp://localhost/1\ttest\t-\n2\thttp://localhost/2\ttest\t-\n');
    writeFileSync(join(root, 'reserve-report-num.mjs'), "if (!process.argv.includes('--release')) console.log(String(process.pid % 900 + 100));\n");
    for (const name of ['merge-tracker', 'reconcile-pipeline', 'verify-pipeline']) writeFileSync(join(root, `${name}.mjs`), '\n');
    writeFileSync(join(root, 'bin/claude'), `#!/usr/bin/env bash\nmarks='${marks}'\n${worker}\n`, { mode: 0o755 });
    // Without a flock that works, the runner locks the state file with mkdir.
    if (mkdir) writeFileSync(join(root, 'bin/flock'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
    if (mkdir) writeFileSync(join(root, 'bin/mkdir'), `#!/usr/bin/env bash\nmarks='${marks}'\n${mkdir}\n`, { mode: 0o755 });
    if (head) writeFileSync(join(root, 'bin/head'), `#!/usr/bin/env bash\nmarks='${marks}'\n${head}\n`, { mode: 0o755 });
    if (sleep) writeFileSync(join(root, 'bin/sleep'), `#!/usr/bin/env bash\nmarks='${marks}'\n${sleep}\n`, { mode: 0o755 });
    if (mv) writeFileSync(join(root, 'bin/mv'), `#!/usr/bin/env bash\nmarks='${marks}'\n${mv}\n`, { mode: 0o755 });
    const args = [join(root, 'batch/batch-runner.sh'), '--model', 'test-model', '--parallel', String(parallel), '--rate-limit-sleep', '60'];
    if (tee) args.unshift('-c', 'bash "$@" 2>&1 | tee "$0"; exit "${PIPESTATUS[0]}"', join(root, 'tee.log'));
    // A group of its own, as a terminal gives it: Ctrl+C and a closed terminal
    // reach every process in it.
    const child = spawn(getBash(), args, {
      cwd: root, detached: true, env: ownRootEnv({ PATH: join(root, 'bin') + delimiter + process.env.PATH }),
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    let code;
    const ended = new Promise((resolve) => child.on('exit', (c, s) => { code = c ?? s; resolve(); }));
    try {
      await until(`start of the workers: ${out}`, () => code !== undefined || ready({ seen, out }));
      assert.equal(code, undefined, out);
      pids = seen('started').map((name) => Number(name.split('-')[1]));
      process.kill(group ? -child.pid : child.pid, signal);
      writeFileSync(join(marks, 'signalled'), '');
      const sent = Date.now();
      await ended;
      // With tee, the shell around the pipe ends before the runner does.
      if (tee) await until('end of the runner', () => !existsSync(join(root, 'batch/batch-runner.pid')));
      verify({
        code, out, seen, ms: Date.now() - sent, running: pids.filter(alive),
        locked: existsSync(join(root, 'batch/batch-runner.pid')),
        state: readFileSync(join(root, 'batch/batch-state.tsv'), 'utf-8'),
        prompts: readdirSync(join(root, 'batch')).filter((name) => name.startsWith('.resolved-prompt')),
        stateLock: existsSync(join(root, 'batch/.batch-state.lock')),
        additions: existsSync(additions) ? readdirSync(additions) : [],
        records: existsSync(records) ? readdirSync(records).map((name) => readFileSync(join(records, name), 'utf-8')) : [],
      });
    } finally {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// Hold a step open until the signal is out, however slow the test process is.
const UNTIL_SIGNALLED = 'for (( i = 0; i < 600; i++ )); do [[ -e "$marks/signalled" ]] && break; sleep 0.1; done';

const SLOW_TO_STOP = `trap 'sleep 1; touch "$marks/stopped-$$"; exit 1' TERM HUP
touch "$marks/started-$$"
for (( i = 0; i < 300; i++ )); do sleep 0.1; done`;

for (const [parallel, signal] of [[2, 'SIGTERM'], [2, 'SIGINT'], [2, 'SIGHUP'], [1, 'SIGTERM'], [1, 'SIGINT'], [1, 'SIGHUP']]) {
  test(`${signal} with --parallel ${parallel}: no worker outlives the lock`, { skip }, async () => {
    await stopRun({ parallel, signal, worker: SLOW_TO_STOP, ready: ({ seen }) => seen('started').length === parallel }, (end) => {
      assert.deepEqual(end.running, [], `a worker is still running: ${end.out}`);
      assert.equal(end.seen('stopped').length, parallel, 'every worker got the time to stop');
      assert.equal(end.locked, false);
      assert.equal(end.code, 130, end.out);
      assert.deepEqual(end.prompts, [], 'the resolved prompts are removed');
      assert.equal(end.state.match(/\tprocessing\t/g)?.length, parallel, end.state);
    });
  });
}

test('Ctrl+C with the output piped to tee ends the workers too', { skip }, async () => {
  await stopRun({ parallel: 2, signal: 'SIGINT', tee: true, worker: SLOW_TO_STOP, ready: ({ seen }) => seen('started').length === 2 }, (end) => {
    assert.deepEqual(end.running, [], end.out);
    assert.equal(end.seen('stopped').length, 2);
    assert.deepEqual(end.prompts, []);
  });
});

test('a stop while a worker takes the state lock leaves no lock behind', { skip }, async () => {
  // Hold the window between making the lock directory and naming its owner open.
  const mkdir = 'command -p mkdir "$@" || exit\n[[ "$*" == *batch-state.lock ]] && ls "$marks" | grep -q started && { touch "$marks/locking-1"; ' + UNTIL_SIGNALLED + '; sleep 1; }\nexit 0';
  const worker = 'touch "$marks/started-$$"\nexit 1';
  await stopRun({ parallel: 2, signal: 'SIGTERM', mkdir, worker, ready: ({ seen, out }) => seen('locking').length > 0 || /Summary/.test(out) }, (end) => {
    assert.equal(end.stateLock, false, end.out);
    assert.equal(end.locked, false, `exit ${end.code} after ${end.ms} ms: ${end.out}`);
  });
});

for (const signal of ['SIGINT', 'SIGHUP']) {
  test(`${signal} during an update of the state file keeps its header`, { skip }, async () => {
    // The signal reaches the head that copies the header as well.
    const head = '[[ "$*" == *batch-state.tsv ]] && ls "$marks" | grep -q started && { touch "$marks/copying-1"; ' + UNTIL_SIGNALLED + '; }\ncommand -p head "$@"';
    const worker = 'touch "$marks/started-$$"\nexit 1';
    await stopRun({ parallel: 1, signal, head, worker, ready: ({ seen, out }) => seen('copying').length > 0 || /Summary/.test(out) }, (end) => {
      const lines = end.state.trimEnd().split('\n');
      assert.match(lines[0], /^id\turl\t/, end.state);
      assert.equal(lines.length, 2, end.state);
      assert.equal(end.code, 130, end.out);
      assert.equal(end.locked, false);
    });
  });
}

for (const parallel of [1, 2]) {
  test(`a result whose write fails during a stop keeps its recovery record, with --parallel ${parallel}`, { skip }, async () => {
    // Only the save of a result: the other worker may still be saving its start.
    const mv = '[[ "$*" == *batch-state.tsv ]] && grep -q "\tfailed\t" "${@: -2:1}" && { touch "$marks/saving-1"; ' + UNTIL_SIGNALLED + '; exit 1; }\ncommand -p mv "$@"';
    const worker = 'touch "$marks/started-$$"\nexit 1';
    await stopRun({ parallel, signal: 'SIGTERM', mv, worker, ready: ({ seen, out }) => seen('saving').length > 0 || /Summary/.test(out) }, (end) => {
      assert.ok(end.records.some((record) => record.includes('failed')), `${JSON.stringify(end.records)} ${end.out}`);
      assert.equal(end.code, 130, end.out);
      assert.equal(end.locked, false);
      assert.deepEqual(end.running, []);
    });
  });
}

test('a stop between two tries to save a result does not try again', { skip }, async () => {
  const mv = '[[ "$*" == *batch-state.tsv ]] && ls "$marks" | grep -q started && { touch "$marks/saving-$$"; exit 1; }\ncommand -p mv "$@"';
  const worker = 'touch "$marks/started-$$"\nexit 1';
  // The wait between two tries, held open until the signal is out.
  const sleep = '[[ "$1" == 2 ]] && { touch "$marks/pausing-1"; ' + UNTIL_SIGNALLED + '; }\ncommand -p sleep "$@"';
  await stopRun({ parallel: 1, signal: 'SIGTERM', mv, sleep, worker, ready: ({ seen }) => seen('pausing').length > 0 }, (end) => {
    assert.equal(end.seen('saving').length, 1, end.out);
    assert.ok(end.records.some((record) => record.includes('failed')), end.out);
    assert.equal(end.code, 130, end.out);
  });
});

test('a stop while a rate limit is saved leaves nothing of that attempt to merge', { skip }, async () => {
  const mv = '[[ "$*" == *batch-state.tsv ]] && ls "$marks" | grep -q started && { touch "$marks/saving-1"; ' + UNTIL_SIGNALLED + '; }\ncommand -p mv "$@"';
  const worker = 'mkdir -p batch/tracker-additions; echo draft > batch/tracker-additions/1.tsv\ntouch "$marks/started-$$"\necho "API Error: 429 rate limit exceeded. Retry-After: 45"\nexit 1';
  await stopRun({ parallel: 1, signal: 'SIGTERM', mv, worker, ready: ({ seen }) => seen('saving').length > 0 }, (end) => {
    assert.match(end.state, /\trate_limited\t/, end.out);
    assert.deepEqual(end.additions, [], end.out);
    assert.equal(end.code, 130, end.out);
  });
});

for (const parallel of [1, 2]) {
  test(`a run that waits to retry stops at once, with --parallel ${parallel}`, { skip }, async () => {
    const worker = 'touch "$marks/started-$$"\necho "API Error: 429 rate limit exceeded. Retry-After: 45"\nexit 1';
    await stopRun({ parallel, signal: 'SIGTERM', worker, ready: ({ out }) => /before retry/.test(out) }, (end) => {
      assert.equal(end.code, 130, end.out);
      assert.ok(end.ms < 15_000, `took ${end.ms} ms`);
      assert.equal(end.locked, false);
      assert.deepEqual(end.prompts, []);
    });
  });
}
