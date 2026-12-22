// tests/batch-runner-lock-reclaim.test.mjs — batch-runner.pid is published with
// its PID already in it, and only one run at a time may replace a stale one.
import { pass, fail, rmSync, getBash } from './helpers.mjs';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

console.log('\nbatch-runner.sh — taking and reclaiming batch-runner.pid');

const bash = getBash();
if (!bash) {
  pass('functional checks skipped: no bash available on this platform');
} else {
  const work = mkdtempSync(join(tmpdir(), 'co-lock-reclaim-'));
  try {
    const batchDir = join(work, 'batch');
    const binDir = join(work, 'bin');
    mkdirSync(batchDir);
    mkdirSync(binDir);
    copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batchDir, 'batch-runner.sh'));
    writeFileSync(join(batchDir, 'batch-prompt.md'), 'Test prompt');
    // An empty queue ends each run right after it takes the lock.
    writeFileSync(join(batchDir, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n');
    // A real CLI must never run.
    writeFileSync(join(binDir, 'claude'), '#!/usr/bin/env bash\nexit 99\n', { mode: 0o755 });

    const lock = join(batchDir, 'batch-runner.pid');
    const RUN = '"$BASH" ./batch-runner.sh --model test-model';
    const read = (name) => existsSync(join(batchDir, name)) ? readFileSync(join(batchDir, name), 'utf-8') : '';
    // Shell functions exported to the runner stand in for a command it calls.
    const run = (stub) => spawnSync(bash, ['-c', stub + RUN], {
      cwd: batchDir, encoding: 'utf-8', timeout: 30000,
      env: { ...process.env, LC_ALL: 'C', PATH: binDir + delimiter + process.env.PATH },
    });
    const leftovers = () => readdirSync(batchDir).filter((name) => name.startsWith('batch-runner.pid'));

    // The second run starts at the moment the first is about to remove the stale
    // file, so the overlap happens every time without depending on timing.
    writeFileSync(lock, '2147483646\n');
    const first = run('rm() { if [[ "${!#}" == */batch-runner.pid ]]; then unset -f rm; '
      + `${RUN} > second.out 2>&1 || rc=$?; `
      + 'echo "${rc:-0}" > second.status; fi; command rm "$@"; }; export -f rm; ');
    if (first.status === 0 && read('second.status').trim() === '1'
      && /replacing a stale lock/.test(read('second.out')) && leftovers().length === 0) {
      pass('only one of two runs replaces a stale lock');
    } else {
      fail(`two runs did not contend as expected (first ${first.status}, second ${read('second.status').trim()}, left ${leftovers()}): ${read('second.out').slice(0, 400)}`);
    }

    // Record what the lock holds at the instant its name appears.
    const published = run('ln() { command ln "$@" || return; '
      + 'if [[ "${!#}" == */batch-runner.pid ]]; then cat "${!#}" > published; fi; }; export -f ln; ');
    if (published.status === 0 && /^\d+\n$/.test(read('published')) && leftovers().length === 0) {
      pass('the lock appears with its PID already in it');
    } else {
      fail(`the lock was not published whole (exit ${published.status}, content ${JSON.stringify(read('published'))}, left ${leftovers()}): ${published.stdout}${published.stderr}`);
    }

    const noLinks = run('ln() { return 1; }; export -f ln; ');
    if (noLinks.status === 1 && /hard links do not work/.test(noLinks.stdout ?? '') && leftovers().length === 0) {
      pass('a directory without hard link support is reported as such');
    } else {
      fail(`a failing ln was not reported (exit ${noLinks.status}, left ${leftovers()}): ${noLinks.stdout}${noLinks.stderr}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
