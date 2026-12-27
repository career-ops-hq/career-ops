// tests/test-all-only-queue.test.mjs — comma-separated --only and its queue lane.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRunnerSandbox, helpers } from './test-all-sandbox.mjs';
import { NODE } from './helpers.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const QUEUE_URL = pathToFileURL(join(ROOT, 'lib', 'test-queue.mjs')).href;

function holdLane(lockDir, lane) {
  const script = `
    import { holdTestQueue } from ${JSON.stringify(QUEUE_URL)};
    await holdTestQueue({ lane: ${JSON.stringify(lane)}, retryMs: 20 });
    console.log('HELD');
    await new Promise((resolve) => process.stdin.once('data', resolve));
    process.stdin.destroy();
  `;
  const child = spawn(NODE, ['--input-type=module', '-e', script], {
    env: { ...process.env, CAREER_OPS_TEST_QUEUE: '', CAREER_OPS_TEST_QUEUE_LOCK: lockDir },
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const held = new Promise((resolve, reject) => {
    const onData = () => { if (/HELD/.test(out)) resolve(); };
    child.stdout.on('data', onData);
    child.on('close', (status) => reject(new Error(`holder exited (${status}) before HELD:\n${out}`)));
  });
  held.catch(() => {});
  const done = new Promise((resolve) => child.on('close', (status) => resolve({ status, out })));
  return {
    child,
    held,
    done,
    release: () => child.stdin.write('release\n'),
  };
}

test('comma-separated --only runs matching files in discovery order and fails naming any unmatched part', (t) => {
  const sb = createRunnerSandbox('career-ops-only-parts-');
  t.after(() => sb.remove());

  sb.suite('group/alpha.test.mjs', [helpers(1), "pass('alpha ran');"]);
  sb.suite('group/beta.test.mjs', [helpers(1), "pass('beta ran');"]);
  sb.suite('group/gamma.test.mjs', [helpers(1), "pass('gamma ran');"]);

  const multi = sb.runner(['--only', 'gamma, alpha, alpha']);
  assert.equal(multi.status, 0, multi.all);
  assert.deepEqual(multi.verdicts, ['✅ alpha ran', '✅ gamma ran']);

  const partialMissing = sb.runner(['--only', 'alpha,missing-part']);
  assert.equal(partialMissing.status, 1, partialMissing.all);
  assert.match(partialMissing.stdout, /no test files matched --only "missing-part"/);
  assert.doesNotMatch(partialMissing.stdout, /alpha ran/);

  const multiMissing = sb.runner(['--only', 'alpha,nope-one,nope-two']);
  assert.equal(multiMissing.status, 1, multiMissing.all);
  assert.match(multiMissing.stdout, /nope-one/);
  assert.match(multiMissing.stdout, /nope-two/);

  const emptyParts = sb.runner(['--only', ' , ']);
  assert.equal(emptyParts.status, 1, emptyParts.all);
  assert.match(emptyParts.stdout, /--only requires a path substring/);
});

test('single-file --only bypasses the queue; multi-file --only queues in its own lane and respects CAREER_OPS_TEST_QUEUE=0', async (t) => {
  const sb = createRunnerSandbox('career-ops-only-queue-');
  const lockBase = mkdtempSync(join(tmpdir(), 'career-ops-only-lock-'));
  const lockDir = join(lockBase, 'queue.lock');
  t.after(() => {
    sb.remove();
    rmSync(lockBase, { recursive: true, force: true });
  });

  sb.suite('lane/one.test.mjs', [helpers(1), "pass('one ran');"]);
  sb.suite('lane/two.test.mjs', [helpers(1), "pass('two ran');"]);

  // Hold the full-run lock: multi-file --only must NOT wait behind it.
  const fullHolder = holdLane(lockDir, 'full');
  t.after(() => fullHolder.child.kill());
  await fullHolder.held;

  const multiWhileFullHeld = sb.runner(
    ['--only', 'lane/'],
    { CAREER_OPS_TEST_QUEUE: '', CAREER_OPS_TEST_QUEUE_LOCK: lockDir },
  );
  assert.equal(multiWhileFullHeld.status, 0, multiWhileFullHeld.all);
  assert.doesNotMatch(multiWhileFullHeld.stdout, /holds the queue/);
  assert.deepEqual(multiWhileFullHeld.verdicts, ['✅ one ran', '✅ two ran']);

  fullHolder.release();
  await fullHolder.done;

  // Hold the --only lock: single-file --only bypasses it, while multi-file --only
  // waits (unless CAREER_OPS_TEST_QUEUE=0).
  const onlyHolder = holdLane(lockDir, 'only');
  t.after(() => onlyHolder.child.kill());
  await onlyHolder.held;

  const singleWhileOnlyHeld = sb.runner(
    ['--only', 'lane/one'],
    { CAREER_OPS_TEST_QUEUE: '', CAREER_OPS_TEST_QUEUE_LOCK: lockDir },
  );
  assert.equal(singleWhileOnlyHeld.status, 0, singleWhileOnlyHeld.all);
  assert.doesNotMatch(singleWhileOnlyHeld.stdout, /holds the queue/);
  assert.deepEqual(singleWhileOnlyHeld.verdicts, ['✅ one ran']);

  const bypassWithEnv = sb.runner(
    ['--only', 'lane/'],
    { CAREER_OPS_TEST_QUEUE: '0', CAREER_OPS_TEST_QUEUE_LOCK: lockDir },
  );
  assert.equal(bypassWithEnv.status, 0, bypassWithEnv.all);
  assert.doesNotMatch(bypassWithEnv.stdout, /holds the queue/);
  assert.deepEqual(bypassWithEnv.verdicts, ['✅ one ran', '✅ two ran']);

  // Spawn a multi-file --only run with the --only lock held and confirm it waits
  // until the holder releases.
  const waiter = spawn(NODE, [join(sb.sandbox, 'test-all.mjs'), '--only', 'lane/'], {
    cwd: sb.sandbox,
    env: {
      ...process.env,
      CAREER_OPS_TEST_JOBS: '',
      CAREER_OPS_TEST_QUEUE: '',
      CAREER_OPS_TEST_QUEUE_LOCK: lockDir,
    },
  });
  let waiterOut = '';
  const waiterSawQueue = new Promise((resolve, reject) => {
    const onData = (d) => {
      waiterOut += d;
      if (/another --only test-all\.mjs run holds the queue/.test(waiterOut)) resolve();
    };
    waiter.stdout.on('data', onData);
    waiter.stderr.on('data', onData);
    waiter.on('close', (status) => reject(new Error(`waiter exited (${status}) without queueing:\n${waiterOut}`)));
  });
  waiterSawQueue.catch(() => {});
  const waiterDone = new Promise((resolve) => waiter.on('close', (status) => resolve(status)));

  await waiterSawQueue;
  onlyHolder.release();
  await onlyHolder.done;
  const waiterStatus = await waiterDone;
  assert.equal(waiterStatus, 0, waiterOut);
  assert.match(waiterOut, /test queue free after \d+s — starting/);
  assert.match(waiterOut, /✅ one ran/);
  assert.match(waiterOut, /✅ two ran/);
});
