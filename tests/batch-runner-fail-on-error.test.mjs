// A failed offer does not change the batch runner's exit code, so an unattended
// caller read a run with failed scoring as a success. --fail-on-error makes the
// runner exit 65 when an offer this run processed ended failed: a code of its own,
// so a caller can tell it from a run that broke. Failures left over from earlier
// runs do not count.
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, chmodSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { ROOT, pass, fail, rmSync, getBash } from './helpers.mjs';

console.log('\nBatch: --fail-on-error');

const runner = readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf8').replace(/\r\n/g, '\n');
const STATE_HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries';

function run(args, { claudeExit, stateRows = [], breakStateWrites = false, breakRecovery = false, clockStepsBack = false, breakMarks = "", jdText = "", leftover = false, env: extraEnv = {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'career-batch-strict-'));
  try {
    const batchDir = join(dir, 'batch');
    for (const d of ['batch', 'reports', 'data', 'bin']) mkdirSync(join(dir, d), { recursive: true });
    const copy = join(batchDir, 'batch-runner.sh');
    writeFileSync(copy, runner);
    chmodSync(copy, 0o755);
    // The checkout scripts the runner calls around a worker.
    writeFileSync(join(dir, 'reserve-report-num.mjs'), "if (!process.argv.includes('--release')) console.log('042');\n");
    for (const script of ['merge-tracker.mjs', 'verify-pipeline.mjs']) writeFileSync(join(dir, script), '');
    writeFileSync(join(batchDir, 'batch-prompt.md'), 'Fixture prompt for {{URL}} {{ID}}\n');
    writeFileSync(join(batchDir, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://jobs.example.test/acme/1\tfixture\t-\n2\thttps://jobs.example.test/acme/2\tfixture\t-\n');
    writeFileSync(join(batchDir, 'batch-state.tsv'), `${[STATE_HEADER, ...stateRows].join('\n')}\n`);
    // The worker leaves a marker, so every state write after it fails and the
    // final status reaches only the recovery record.
    // A file where the recovery directory belongs makes that write fail too.
    const marker = (breakStateWrites ? 'touch "$STUB_DIR/broken"\n' : '')
      + (claudeExit === 0 ? 'echo "**Score:** 4.0/5" > "$STUB_DIR/reports/042-acme-2026-01-01.md"\n' : '')
      + (clockStepsBack ? 'touch "$STUB_DIR/stepped"\n' : '')
      + (breakMarks === 'unwritable' ? 'for d in "$TMPDIR"/batch-failed.*; do mkdir -p "$d/1" "$d/2"; done\n' : '')
      + (breakMarks === 'removed' ? 'rm -rf "$TMPDIR"/batch-failed.*\n' : '')
      + 'if [[ -n "${CAREER_OPS_SCAN_LOCK_FILE:-}" ]] && ! flock -n "$CAREER_OPS_SCAN_LOCK_FILE" true; then touch "$STUB_DIR/held"; fi\n'
      + (breakRecovery ? 'touch "$STUB_DIR/batch/batch-state-recovery.d"\n' : '');
    writeFileSync(join(dir, 'bin', 'claude'), `#!/usr/bin/env bash\necho "fixture worker"\n${marker}exit ${claudeExit}\n`, { mode: 0o755 });
    writeFileSync(join(dir, 'bin', 'mv'), '#!/usr/bin/env bash\n[[ -f "$STUB_DIR/broken" && "${!#}" == */batch-state.tsv ]] && exit 1\nPATH="$REAL_PATH" exec mv "$@"\n', { mode: 0o755 });
    writeFileSync(join(dir, 'bin', 'date'), '#!/usr/bin/env bash\n[[ -f "$STUB_DIR/stepped" && "$*" == "-u +%Y-%m-%dT%H:%M:%SZ" ]] && { echo 2000-01-01T00:00:00Z; exit 0; }\nPATH="$REAL_PATH" exec date "$@"\n', { mode: 0o755 });
    if (jdText) {
      mkdirSync(join(dir, 'lib'));
      writeFileSync(join(dir, 'lib', 'egress-pin.mjs'), '');
      writeFileSync(join(dir, 'posting-guard.mjs'), "import fs from 'node:fs'; const a = process.argv; fs.copyFileSync(a[a.indexOf('--in') + 1], a[a.indexOf('--out') + 1]); console.log('**Integrity:** clean');\n");
      writeFileSync(join(dir, 'bin', 'curl'), `#!/usr/bin/env bash\nwhile (( $# )); do [[ "$1" == --output ]] && echo "${jdText}" > "$2"; shift; done\n`, { mode: 0o755 });
    }
    const addition = join(batchDir, 'tracker-additions', '1.tsv');
    if (leftover) {
      mkdirSync(join(batchDir, 'tracker-additions'));
      writeFileSync(addition, 'unfinished row\n');
    }
    const env = { ...process.env, STUB_DIR: dir, REAL_PATH: process.env.PATH, PATH: `${join(dir, 'bin')}${delimiter}${process.env.PATH}`, TMPDIR: join(dir, 'tmp'), CAREER_OPS_SCAN_LOCK_FILE: '' };
    mkdirSync(env.TMPDIR);
    for (const [key, value] of Object.entries(extraEnv)) env[key] = value.replace('$DIR', dir);
    const res = spawnSync(getBash(), [copy, '--parallel', '1', ...args], { cwd: dir, encoding: 'utf8', timeout: 60000, env });
    return { status: res.status, out: res.stdout + res.stderr, lockHeld: existsSync(join(dir, 'held')), additionWaiting: existsSync(addition), state: readFileSync(join(batchDir, 'batch-state.tsv'), 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const check = (name, got, want) => {
  if (got.status === want && got.out.includes('=== Batch Summary ===')) pass(name);
  else fail(`${name}: exited ${got.status}: ${JSON.stringify(got.out.slice(-600))}`);
};

check('a failed offer leaves the exit code 0 without the flag', run([], { claudeExit: 1 }), 0);
check('a failed offer exits 65 with --fail-on-error', run(['--fail-on-error'], { claudeExit: 1 }), 65);
// Offer 1 spent its retries in an earlier run; offer 2 is already done.
const old = [
  '1\thttps://jobs.example.test/acme/1\tfailed\t2026-01-30T10:00:00Z\t2026-01-30T10:00:01Z\t-\t-\tboom\t2',
  '2\thttps://jobs.example.test/acme/2\tcompleted\t2026-01-30T10:00:00Z\t2026-01-30T10:00:01Z\t041\t4.0\t-\t0',
];
check('an earlier run\'s failure does not count', run(['--fail-on-error'], { claudeExit: 1, stateRows: old }), 0);
check('a failure held only in a recovery record counts', run(['--fail-on-error', '--limit', '1'], { claudeExit: 1, breakStateWrites: true }), 65);
check('a failure neither write could record counts', run(['--fail-on-error', '--limit', '1'], { claudeExit: 1, breakStateWrites: true, breakRecovery: true }), 65);
check('a success held only in a recovery record does not count', run(['--fail-on-error', '--limit', '1'], { claudeExit: 0, breakStateWrites: true }), 0);
check('a failure still counts when the clock steps back mid-run', run(['--fail-on-error', '--limit', '1'], { claudeExit: 1, clockStepsBack: true }), 65);

// Offers run in the parent shell with one worker and in subshells with two.
for (const parallel of ['1', '2']) {
  const args = ['--fail-on-error', '--parallel', parallel];
  check(`a failed offer exits 65 on ${parallel} worker(s)`, run(args, { claudeExit: 1 }), 65);
  for (const breakMarks of ['unwritable', 'removed']) {
    for (const claudeExit of [0, 1]) {
      const got = run(args, { claudeExit, breakMarks });
      check(`a ${breakMarks} failure record is an error on ${parallel} worker(s), worker exit ${claudeExit}`, got, 1);
    }
  }
}
check('without --fail-on-error a broken failure record changes nothing', run([], { claudeExit: 1, breakMarks: 'unwritable' }), 0);

if (spawnSync(getBash(), ['-c', 'command -v flock']).status === 0) {
  // A directory cannot be opened as a lock file.
  const env = { CAREER_OPS_SCAN_LOCK_FILE: '$DIR/data' };
  const deferred = run(['--fail-on-error', '--limit', '1'], { claudeExit: 0, env });
  check('an offer deferred for the scan lock counts with --fail-on-error', deferred, 65);
  if (/left as it was for the next run, no request sent/.test(deferred.out) && !/^1\t/m.test(deferred.state)) pass('a deferred offer gets no state row and no worker');
  else fail(`a deferred offer was touched: ${JSON.stringify(deferred.state)}`);
  check('a deferred offer leaves the exit code 0 without the flag', run(['--limit', '1'], { claudeExit: 0, env }), 0);
  const lockEnv = { CAREER_OPS_SCAN_LOCK_FILE: '$DIR/scan.lock' };
  const scored = run(['--fail-on-error', '--limit', '1'], { claudeExit: 0, jdText: 'word '.repeat(100), env: lockEnv });
  if (scored.status === 0 && !scored.lockHeld) pass('the scan lock is released before the worker scores a fetched posting');
  else fail(`lock held while scoring: status ${scored.status}, held ${scored.lockHeld}`);
  // With no JD text the worker fetches the posting itself.
  const fetching = run(['--fail-on-error', '--limit', '1'], { claudeExit: 0, env: lockEnv });
  if (fetching.status === 0 && fetching.lockHeld) pass('the scan lock is held while the worker has to fetch the posting');
  else fail(`worker fetched without the lock: status ${fetching.status}, held ${fetching.lockHeld}`);
  for (const status of ['processing', 'rate_limited']) {
    const row = `1\thttps://jobs.example.test/acme/1\t${status}\t2026-01-30T10:00:00Z\t-\t041\t-\t-\t0`;
    const got = run(['--limit', '1'], { claudeExit: 0, env, stateRows: [row], leftover: true });
    if (/left as it was for the next run/.test(got.out) && !got.additionWaiting && got.state.includes(row)) pass(`a deferred ${status} offer keeps its state and its addition is not merged`);
    else fail(`deferred ${status} offer: addition waiting ${got.additionWaiting}, state ${JSON.stringify(got.state)}`);
  }
}
