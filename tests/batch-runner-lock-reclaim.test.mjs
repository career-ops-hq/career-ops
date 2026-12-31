// tests/batch-runner-lock-reclaim.test.mjs — batch-runner.pid is published with
// its PID already in it, and only one run at a time may replace a stale one.
import { pass, fail, rmSync, getBash, installHeadlessLaunch } from './helpers.mjs';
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
    installHeadlessLaunch(work);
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

    const noWrite = run('printf() { [[ "${2:-}" != "${BASHPID:-$$}" ]] || return 1; builtin printf "$@"; }; export -f printf; ');
    if (noWrite.status === 1 && /writing .* failed/.test(noWrite.stdout ?? '') && leftovers().length === 0) {
      pass('a lock is not published when its PID cannot be written');
    } else {
      fail(`a failed PID write was not rejected (exit ${noWrite.status}, left ${leftovers()}): ${noWrite.stdout}${noWrite.stderr}`);
    }

    // Another, live run takes the lock while this one is replacing a stale one.
    // Each stub publishes it from inside one of the gaps before the removal.
    const takenInGap = (stub) => {
      writeFileSync(lock, '2147483646\n');
      const result = run('sleep 60 >/dev/null 2>&1 & export LIVE=$!; echo "$LIVE" > live.pid; '
        + `trap 'builtin kill "$LIVE"' EXIT; ${stub}`);
      const survived = read('batch-runner.pid') === read('live.pid');
      if (result.status === 1 && /took the lock first/.test(result.stdout ?? '') && survived
        && leftovers().join() === 'batch-runner.pid') {
        return true;
      }
      fail(`another run's lock was not kept (exit ${result.status}, survived ${survived}, left ${leftovers()}): ${result.stdout}${result.stderr}`);
      return false;
    };

    // The old holder releases the lock, so the reread under the guard finds none.
    if (takenInGap('mkdir() { [[ "${!#}" != *.recover ]] || command rm -f "$LOCK_FILE"; command mkdir "$@"; }; '
      + 'cat() { local rc=0; command cat "$@" || rc=$?; '
      + 'if [[ "${1:-}" == "${LOCK_FILE:-}" && -d "$LOCK_GUARD_DIR" && ! -e "$LOCK_FILE" ]]; '
      + 'then echo "$LIVE" > "$LOCK_FILE"; fi; return "$rc"; }; export -f mkdir cat; ')) {
      pass('a lock taken after the reread found none is kept');
    }
    rmSync(lock, { force: true });

    // The holder exits between the reread and the liveness test.
    if (takenInGap('kill() { if [[ "${1:-}" == -0 && "${2:-}" == 2147483646 && -d "$LOCK_GUARD_DIR" ]]; '
      + 'then echo "$LIVE" > "$LOCK_FILE"; return 1; fi; builtin kill "$@"; }; export -f kill; ')) {
      pass('a lock taken before the liveness test is kept');
    }
    rmSync(lock, { force: true });

    writeFileSync(lock, '2147483646\n');
    const stuck = run('rmdir() { [[ "${!#}" != *.recover ]] || return 1; command rmdir "$@"; }; export -f rmdir; ');
    if (stuck.status === 0 && /Could not remove .*\.recover/.test(stuck.stderr ?? '')) {
      pass('a guard that cannot be removed is reported');
    } else {
      fail(`a stuck guard was not reported (exit ${stuck.status}): ${stuck.stdout}${stuck.stderr}`);
    }
    rmSync(join(batchDir, 'batch-runner.pid.recover'), { recursive: true, force: true });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
