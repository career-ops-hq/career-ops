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

function run(args, { claudeExit, stateRows = [], breakStateWrites = false, breakRecovery = false, clockStepsBack = false, breakMarks = "", inputRows, workerProbe = "" }) {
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
    const rows = inputRows ?? ['1\thttps://jobs.example.test/acme/1\tfixture\t-', '2\thttps://jobs.example.test/acme/2\tfixture\t-'];
    writeFileSync(join(batchDir, 'batch-input.tsv'), `${['id\turl\tsource\tnotes', ...rows].join('\n')}\n`);
    writeFileSync(join(batchDir, 'batch-state.tsv'), `${[STATE_HEADER, ...stateRows].join('\n')}\n`);
    // The worker leaves a marker, so every state write after it fails and the
    // final status reaches only the recovery record.
    // A file where the recovery directory belongs makes that write fail too.
    const marker = (breakStateWrites ? 'touch "$STUB_DIR/broken"\n' : '')
      + (claudeExit === 0 ? 'echo "**Score:** 4.0/5" > "$STUB_DIR/reports/042-acme-2026-01-01.md"\n' : '')
      + (clockStepsBack ? 'touch "$STUB_DIR/stepped"\n' : '')
      + (breakMarks === 'unwritable' ? 'for d in "$TMPDIR"/batch-failed.*; do mkdir -p "$d/1" "$d/2"; done\n' : '')
      + (breakMarks === 'first' ? 'for d in "$TMPDIR"/batch-failed.*; do mkdir -p "$d/1"; done\n' : '')
      + (breakMarks === 'removed' ? 'rm -rf "$TMPDIR"/batch-failed.*\n' : '')
      + (breakRecovery ? 'touch "$STUB_DIR/batch/batch-state-recovery.d"\n' : '');
    writeFileSync(join(dir, 'bin', 'claude'), `#!/usr/bin/env bash\necho "fixture worker"\n${workerProbe}${marker}exit ${claudeExit}\n`, { mode: 0o755 });
    writeFileSync(join(dir, 'bin', 'mv'), '#!/usr/bin/env bash\n[[ -f "$STUB_DIR/broken" && "${!#}" == */batch-state.tsv ]] && exit 1\nPATH="$REAL_PATH" exec mv "$@"\n', { mode: 0o755 });
    writeFileSync(join(dir, 'bin', 'date'), '#!/usr/bin/env bash\n[[ -f "$STUB_DIR/stepped" && "$*" == "-u +%Y-%m-%dT%H:%M:%SZ" ]] && { echo 2000-01-01T00:00:00Z; exit 0; }\nPATH="$REAL_PATH" exec date "$@"\n', { mode: 0o755 });
    const env = { ...process.env, STUB_DIR: dir, REAL_PATH: process.env.PATH, PATH: `${join(dir, 'bin')}${delimiter}${process.env.PATH}`, TMPDIR: join(dir, 'tmp') };
    mkdirSync(env.TMPDIR);
    const res = spawnSync(getBash(), [copy, '--parallel', '1', ...args], { cwd: dir, encoding: 'utf8', timeout: 60000, env });
    return { status: res.status, out: res.stdout + res.stderr, overlap: existsSync(join(dir, 'overlap')) };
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


// Two workers on one id could write its state in one order and its failure mark
// in the other, so a later failure was lost behind an earlier success.
const twice = '1\thttps://jobs.example.test/acme/1\tfixture\t-';
const probe = 'if mkdir "$STUB_DIR/busy" 2>/dev/null; then sleep 3; rmdir "$STUB_DIR/busy"; else touch "$STUB_DIR/overlap"; fi\n';
const listedTwice = run(['--fail-on-error', '--parallel', '2'], { claudeExit: 1, inputRows: [twice, twice], workerProbe: probe });
check('an id listed twice with two workers still reports its failure', listedTwice, 65);
if (listedTwice.out.includes('ERROR: 1 offer(s) failed')) pass('an id listed twice counts as one failed offer');
else fail(`an id listed twice was miscounted: ${JSON.stringify(listedTwice.out.match(/ERROR: \d+ offer\(s\) failed/)?.[0])}`);
if (!listedTwice.overlap) pass('an id listed twice never runs on two workers at once');
else fail('an id listed twice ran on two workers at once');

// One worker's lost mark must not reach the workers started after it, or their
// CLI failures stop counting and an outage runs through the whole queue.
const queue = Array.from({ length: 8 }, (_, i) => `${i + 1}\thttps://jobs.example.test/acme/${i + 1}\tfixture\t-`);
const outage = run(['--fail-on-error', '--parallel', '2'], { claudeExit: 1, breakMarks: 'first', inputRows: queue });
const attempted = (outage.out.match(/Failed \(attempt/g) || []).length;
if (outage.status === 1 && outage.out.includes('=== Stopped:') && attempted < 8) pass('a lost mark does not hide later CLI failures');
else fail(`lost mark hid the outage: exit ${outage.status}, ${attempted} offers run`);

// With the failure record gone, every worker loses its mark. A failed CLI must
// still reach the scheduler, or the outage stop never fires.
const gone = run(['--fail-on-error', '--parallel', '2'], { claudeExit: 1, breakMarks: 'removed', inputRows: queue });
const goneAttempted = (gone.out.match(/Failed \(attempt/g) || []).length;
if (gone.status === 1 && gone.out.includes('=== Stopped:') && goneAttempted < 8) pass('a lost mark does not hide its own worker\'s CLI failure');
else fail(`removed failure record hid the outage: exit ${gone.status}, ${goneAttempted} offers run`);
