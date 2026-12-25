// Ctrl+C and SIGTERM leave process_offer through `exit 130` in stop_offer,
// which skips the rm at the end of process_offer. The resolved prompt, the JD
// file and the task file hold the scoring manual, the profile and the posting,
// so an interrupted run must remove them too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { getBash, rmSync, ROOT } from './helpers.mjs';

const bash = getBash();
const SRC = readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf8').replace(/\r\n/g, '\n');
const runWorker = SRC.match(/^run_worker\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];
const endProcesses = SRC.match(/^end_processes\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];
const stopOffer = SRC.match(/^stop_offer\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];
const tracker = SRC.match(/^OFFER_TEMP_FILES=\(\)\n[\s\S]*?^remove_offer_files\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];

test('process_offer registers every prompt and JD file it writes', () => {
  const body = SRC.match(/^process_offer\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];
  assert.ok(body, 'process_offer() missing');
  assert.match(body, /^process_offer\(\) \{\n  trap stop_offer INT TERM HUP\n/, 'a signal has to reach stop_offer');
  assert.match(body, /track_offer_file "\$jd_file"/);
  assert.match(body, /track_offer_file "\$resolved_prompt"/);
  assert.match(body, /track_offer_file "\$task_file"/);
});

test('SIGTERM during a worker removes the registered files', { skip: (!bash && 'bash is required') || (process.platform === 'win32' && 'signals are not reliable on win32') }, async () => {
  assert.ok(runWorker, 'run_worker() missing');
  assert.ok(endProcesses, 'end_processes() missing');
  assert.ok(stopOffer, 'stop_offer() missing');
  assert.ok(tracker, 'OFFER_TEMP_FILES helpers missing');
  const dir = mkdtempSync(join(tmpdir(), 'batch-interrupt-'));
  try {
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    const started = join(dir, 'started');
    const stub = join(bin, 'stubcli');
    writeFileSync(stub, `#!/bin/sh\ntouch ${JSON.stringify(started)}\nexec sleep 30\n`);
    chmodSync(stub, 0o755);
    const promptFile = join(dir, '.resolved-prompt-1.md');
    const jdFile = join(dir, 'batch-jd-1.txt');
    const taskFile = join(dir, '.task-1.txt');
    const script = join(dir, 'run.sh');
    writeFileSync(script, [
      'set -euo pipefail',
      'WORKER_TIMEOUT=0',
      tracker,
      endProcesses,
      stopOffer,
      runWorker,
      'trap stop_offer INT TERM HUP',
      `printf 'private profile text' > ${JSON.stringify(promptFile)}`,
      `printf 'posting text' > ${JSON.stringify(jdFile)}`,
      `printf 'profile and posting' > ${JSON.stringify(taskFile)}`,
      `track_offer_file ${JSON.stringify(promptFile)} ${JSON.stringify(jdFile)}`,
      `track_offer_file ${JSON.stringify(taskFile)}`,
      'run_worker stubcli',
      `rm -f ${JSON.stringify(promptFile)}`,
    ].join('\n'));
    const child = spawn(bash, [script], { env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` }, stdio: 'ignore' });
    const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
    for (let i = 0; i < 100 && !existsSync(started); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(existsSync(started), 'the stub worker never started');
    child.kill('SIGTERM');
    const result = await exited;
    assert.equal(result.code, 130, `runner exited ${JSON.stringify(result)}`);
    assert.ok(!existsSync(promptFile), 'the resolved prompt was left behind');
    assert.ok(!existsSync(jdFile), 'the JD file was left behind');
    assert.ok(!existsSync(taskFile), 'the task file was left behind');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
