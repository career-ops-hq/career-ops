// tests/batch-runner-lock-release.test.mjs — only the run that holds
// batch-runner.pid may remove it. The EXIT trap also fires for a run that was
// refused the lock and for --status / --watch / --dry-run, which never take it.
import { pass, fail, rmSync, getBash } from './helpers.mjs';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

console.log('\nbatch-runner.sh — batch-runner.pid belongs to the run that took it');

const bash = getBash();
if (!bash) {
  pass('functional checks skipped: no bash available on this platform');
} else {
  const work = mkdtempSync(join(tmpdir(), 'co-lock-release-'));
  try {
    const batchDir = join(work, 'batch');
    const binDir = join(work, 'bin');
    mkdirSync(batchDir);
    mkdirSync(binDir);
    copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batchDir, 'batch-runner.sh'));
    writeFileSync(join(batchDir, 'batch-prompt.md'), 'Test prompt');
    // A real CLI must never run, even if a broken lock lets a run through.
    writeFileSync(join(binDir, 'claude'), '#!/usr/bin/env bash\necho unexpected-worker >&2\nexit 99\n', { mode: 0o755 });

    const lock = join(batchDir, 'batch-runner.pid');
    const HEADER = 'id\turl\tsource\tnotes\n';
    const OFFER = '1\thttps://example.com/1\ttest\tfirst\n';
    const seed = (input) => {
      writeFileSync(join(batchDir, 'batch-input.tsv'), input);
      writeFileSync(join(batchDir, 'batch-state.tsv'),
        'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n');
    };
    const options = {
      cwd: batchDir, encoding: 'utf-8', timeout: 30000,
      env: { ...process.env, LC_ALL: 'C', PATH: binDir + delimiter + process.env.PATH },
    };

    // The lock's owner is a sleep started by the same shell, so its PID is one
    // `kill -0` can see on every platform (a Node PID is not, in Git Bash).
    // "$BASH" keeps the inner run on the bash getBash() picked.
    const HELD = 'sleep "$1" & owner=$!; shift; trap \'kill "$owner" 2>/dev/null\' EXIT; '
      + 'printf "%s\\n" "$owner" > batch-runner.pid; '
      + '"$BASH" ./batch-runner.sh "$@"; rc=$?; '
      + '[ "$(cat batch-runner.pid 2>/dev/null)" = "$owner" ] && echo LOCK-KEPT || echo LOCK-LOST; '
      + 'exit "$rc"';
    const whileHeldFor = (seconds, ...args) => {
      seed(HEADER + OFFER);
      const r = spawnSync(bash, ['-c', HELD, 'held', String(seconds), ...args], options);
      rmSync(lock, { force: true });
      return { ...r, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
    };
    const whileHeld = (...args) => whileHeldFor(60, ...args);

    const refused = whileHeld('--model', 'test-model');
    if (refused.status === 1 && /Another batch-runner is already running/.test(refused.out)
      && !/unexpected-worker/.test(refused.out)) {
      pass('a second run is refused while the lock is held');
    } else {
      fail(`a second run was not refused (exit ${refused.status}): ${refused.out.slice(0, 400)}`);
    }

    // Each run must also have done its job: one that died before the EXIT trap
    // was set would leave the lock alone too. --watch ends once the owner does.
    for (const [name, r, status, ran] of [
      ['a refused run', refused, 1, /Another batch-runner is already running/],
      ['--status', whileHeld('--status'), 0, /Batch Progress/],
      ['--watch', whileHeldFor(2, '--watch'), 0, /Batch Progress/],
      ['--dry-run', whileHeld('--dry-run', '--model', 'test-model'), 0, /DRY RUN/],
    ]) {
      if (r.status === status && ran.test(r.out) && /LOCK-KEPT/.test(r.out)) {
        pass(`${name} leaves the active run's lock in place`);
      } else {
        fail(`${name} did not leave the active run's lock in place (exit ${r.status}): ${r.out.slice(-400)}`);
      }
    }

    // The owner still cleans up after itself, whether the lock was free or stale.
    // An empty queue ends the run right after it takes the lock.
    const ownRun = () => spawnSync(bash, ['./batch-runner.sh', '--model', 'test-model'], options);
    seed(HEADER);
    const free = ownRun();
    if (!free.error && free.status === 0 && !existsSync(lock)) pass('a run removes its own lock on exit');
    else fail(`a run left its own lock behind (exit ${free.status}): ${free.stdout}${free.stderr}`);

    // A PID above every platform's limit is never alive.
    writeFileSync(lock, '2147483646\n');
    const stale = ownRun();
    if (/Stale lock file found/.test(stale.stdout ?? '') && stale.status === 0 && !existsSync(lock)) {
      pass('a run that replaces a stale lock removes its own lock on exit');
    } else {
      const left = existsSync(lock) ? readFileSync(lock, 'utf-8').trim() : 'none';
      fail(`stale lock was not replaced and released (exit ${stale.status}, lock: ${left}): ${stale.stdout}${stale.stderr}`);
    }

    // Two runs that read the same dead PID must not both get the lock. The
    // second run starts at the moment the first is about to remove the stale
    // file, so the overlap happens every time without depending on timing.
    const RACE = 'rm() { if [[ "$*" == *batch-runner.pid ]]; then unset -f rm; '
      + '"$BASH" ./batch-runner.sh --model test-model > second.out 2>&1 || rc=$?; '
      + 'echo "${rc:-0}" > second.status; fi; command rm "$@"; }; export -f rm; '
      + '"$BASH" ./batch-runner.sh --model test-model';
    writeFileSync(lock, '2147483646\n');
    const first = spawnSync(bash, ['-c', RACE], options);
    const read = (name) => existsSync(join(batchDir, name)) ? readFileSync(join(batchDir, name), 'utf-8') : '';
    if (first.status === 0 && read('second.status').trim() === '1'
      && /replacing a stale lock/.test(read('second.out')) && !existsSync(`${lock}.recover`)) {
      pass('only one of two runs replaces a stale lock');
    } else {
      fail(`both runs got past the stale lock (first ${first.status}, second ${read('second.status').trim()}): ${read('second.out').slice(0, 400)}`);
    }

    // An empty lock can be another run's, created and not yet written. The stub
    // stands in for that write landing while this run waits.
    const LATE_WRITE = 'command sleep 30 & owner=$!; export owner; trap \'kill "$owner" 2>/dev/null\' EXIT; '
      + 'sleep() { printf "%s\\n" "$owner" > batch-runner.pid; }; export -f sleep; '
      + '"$BASH" ./batch-runner.sh --model test-model';
    writeFileSync(lock, '');
    const late = spawnSync(bash, ['-c', LATE_WRITE], options);
    if (late.status === 1 && /already running/.test(late.stdout ?? '') && !existsSync(`${lock}.recover`)) {
      pass('an empty lock is re-read before it is treated as stale');
    } else {
      fail(`a run took over a lock that was still being written (exit ${late.status}): ${late.stdout}${late.stderr}`);
    }
    rmSync(lock, { force: true });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
