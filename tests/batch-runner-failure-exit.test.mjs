import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';

// A run whose offers all failed printed "Failed: 1" in the summary and exited
// 0. The fatal-worker path already returned non-zero, so a worker that reports
// failure without crashing was the one case with no signal at all: a wrapper, a
// cron entry or the web batch route reading the status was told the run
// succeeded.
//
// A row left for the next run is a different outcome, though. A rate limit, a
// pause and a retryable guard are the runner working as designed, and the
// backoff suites depend on those keeping exit 0: a scheduler that treats a
// pause as a crash backs off for no reason. So the run fails only for a hard
// failure, and the summary says which of the two it saw.

const HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n';
// A stamp after any real BATCH_STARTED_AT. The summary counts only the rows this
// run wrote, so a fixture row that has to count has to look newer than the run;
// a live `new Date()` can land before the runner's own clock read and read as an
// earlier run, which is how these rows first went red a week after they were
// written.
const THIS_RUN = '2099-01-01T00:00:00Z';

function fixture({ stateRows = null, cli = '#!/usr/bin/env bash\nexit 0\n', mergeRc = 0 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'batch-failure-exit-'));
  const batch = join(root, 'batch');
  const bin = join(root, 'bin');
  mkdirSync(batch);
  mkdirSync(bin);
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  // localhost is refused by the JD prefetch guard before curl connects.
  writeFileSync(join(batch, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\tfirst\n');
  if (stateRows) writeFileSync(join(batch, 'batch-state.tsv'), stateRows);
  // The reservation succeeds so the worker launches; the worker then exits
  // cleanly having written no report, which the runner records as `failed`.
  writeFileSync(join(root, 'reserve-report-num.mjs'), 'console.log("1");\n');
  for (const name of ['reconcile-pipeline.mjs', 'verify-pipeline.mjs']) {
    writeFileSync(join(root, name), '// stub: these steps are not under test\n');
  }
  // merge-tracker.mjs is the step that records the run's rows in the tracker, so
  // its status is part of what the run reports.
  writeFileSync(join(root, 'merge-tracker.mjs'),
    mergeRc === 0
      ? '// stub: the merge succeeds and records nothing\n'
      // exitCode, not process.exit(): a discovered suite may not call
      // process.exit (test-all refuses the file), and the stub only has to
      // leave a non-zero status behind.
      : `process.exitCode = ${mergeRc};\n`);
  writeFileSync(join(bin, 'claude'), cli, { mode: 0o755 });
  return {
    root, batch,
    state: () => readFileSync(join(batch, 'batch-state.tsv'), 'utf8'),
    run: (args = []) => spawnSync(getBash(), [join(batch, 'batch-runner.sh'), ...args], {
      encoding: 'utf8', timeout: 60000,
      // cwd is the fixture root: the runner resolves its reports directory from
      // its own location, and a worker stub that writes `reports/...` has to
      // land in the same tree.
      cwd: root,
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
    }),
  };
}

test('a hard failure in the run makes the exit status non-zero', () => {
  const f = fixture();
  try {
    const r = f.run();
    assert.match(r.stdout, /Total: 1 \| Completed: 0 \| Skipped: 0 \| Failed: 1/);
    assert.match(f.state(), /\tfailed\t/);
    assert.match(r.stdout, /Hard failures: 1 — this run failed/);
    assert.equal(r.status, 1, `expected a failed run to exit 1, got ${r.status}\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /1 offer\(s\) failed hard/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a failed row that a rerun can pick up keeps exit 0', () => {
  const f = fixture({ stateRows: HEADER
    + '1\thttp://localhost/jobs/1\tfailed\t' + THIS_RUN + '\t' + THIS_RUN + '\t1\t-\tposting-guard.mjs could not run on the JD — retryable\t9\n' });
  try {
    const r = f.run();
    assert.match(r.stdout, /Failed: 1/);
    assert.match(r.stdout, /Resumable rows: 1 \(rate limit, pause or retryable\) — picked up next run, this run did not fail/);
    assert.doesNotMatch(r.stdout, /this run failed/);
    assert.equal(r.status, 0, `expected a resumable row to keep exit 0, got ${r.status}\n${r.stdout}\n${r.stderr}`);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('an error that says non-retryable is a hard failure, not a resumable row', () => {
  // is_resumable_failure matched `retryable` inside `non-retryable`, so the one
  // message that says the opposite of resumable was the one that kept exit 0.
  const f = fixture({ stateRows: HEADER
    + '1\thttp://localhost/jobs/1\tfailed\t' + THIS_RUN + '\t' + THIS_RUN + '\t1\t-\tposting-guard.mjs: the JD is non-retryable\t1\n' });
  try {
    const r = f.run();
    assert.match(r.stdout, /Hard failures: 1 — this run failed/);
    assert.equal(r.status, 1, `expected a non-retryable row to fail the run, got ${r.status}\n${r.stdout}\n${r.stderr}`);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a 429 inside an offer id is not a rate limit', () => {
  // `429` matched anywhere in the message, so a posting whose id holds it read
  // as a rate limit and the run kept exit 0 with the offer never evaluated.
  const f = fixture({ stateRows: HEADER
    + '1\thttp://localhost/jobs/1\tfailed\t' + THIS_RUN + '\t' + THIS_RUN + '\t1\t-\tposting 84291 returned no report\t1\n' });
  try {
    const r = f.run();
    assert.match(r.stdout, /Hard failures: 1 — this run failed/);
    assert.equal(r.status, 1, `expected an id holding 429 to be a hard failure, got ${r.status}\n${r.stdout}\n${r.stderr}`);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a missing Playwright install reads as resumable in the summary', () => {
  // The browser-extract branch records this row with jd_thin_retryable=1, so a
  // rerun after `npx playwright install chromium` picks it up, but its message
  // ends with "and retry" and the summary called it a hard failure. What the
  // user reads is the summary, so this pins the summary and not only the flag.
  const f = fixture();
  writeFileSync(join(f.root, 'browser-extract.mjs'),
    "console.error(JSON.stringify({ error: 'playwright not installed', code: 'no_playwright' }));\nprocess.exitCode = 1;\n");
  try {
    const r = f.run(['--thin-action', 'browser-extract']);
    assert.match(f.state(), /Playwright is not installed/);
    assert.match(r.stdout, /Failed: 1/);
    assert.match(r.stdout, /Resumable rows: 1 \(rate limit, pause or retryable\) — picked up next run, this run did not fail/);
    assert.doesNotMatch(r.stdout, /Hard failures/);
    assert.equal(r.status, 0, `expected a missing Playwright install to keep exit 0, got ${r.status}\n${r.stdout}\n${r.stderr}`);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a paused row is counted as paused, not as pending work', () => {
  const f = fixture({ stateRows: HEADER
    + '1\thttp://localhost/jobs/1\tpaused_rate_limit\t' + THIS_RUN + '\t' + THIS_RUN + '\t1\t-\trate limit; retrying\t0\n' });
  try {
    const r = f.run();
    assert.match(r.stdout, /Pending: 0 \| Needs confirmation: 0 \| Rate limited: 0 \| Paused: 1/);
    assert.match(r.stdout, /Resumable rows: 1/);
    assert.equal(r.status, 0, `expected a paused run to keep exit 0, got ${r.status}\n${r.stdout}\n${r.stderr}`);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a real rate limit pauses the batch and keeps exit 0', () => {
  // A 429 from the worker, with no backoff to wait out: the runner pauses the
  // row and the run is unfinished, not failed.
  const f = fixture({ cli: '#!/usr/bin/env bash\necho "429 Too Many Requests"\nexit 1\n' });
  try {
    const r = f.run(['--rate-limit-sleep', '0']);
    assert.match(f.state(), /\tpaused_rate_limit\t/);
    assert.match(r.stdout, /Paused: 1/);
    assert.equal(r.status, 0, `expected a paused run to keep exit 0, got ${r.status}\n${r.stdout}\n${r.stderr}`);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a run with nothing failed still exits 0', () => {
  const f = fixture({ stateRows: HEADER
    + '1\thttp://localhost/jobs/1\tcompleted\t' + THIS_RUN + '\t' + THIS_RUN + '\t1\t4.1\t\t0\n' });
  try {
    const r = f.run();
    assert.equal(r.status, 0, `expected a clean run to exit 0, got ${r.status}\n${r.stdout}\n${r.stderr}`);
    assert.doesNotMatch(r.stdout, /this run failed/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

// A worker that completes normally, so the run reaches the tracker merge.
const COMPLETING_CLI = '#!/usr/bin/env bash\n'
  + 'mkdir -p reports\n'
  + 'echo "# evaluation" > reports/1-stub-2026-01-01.md\n'
  + 'cp reports/1-stub-2026-01-01.md reports/001-stub-2026-01-01.md\n'
  + 'echo \'```json\'\n'
  + 'echo \'{"status":"completed","score":4.2}\'\n'
  + 'echo \'```\'\n'
  + 'exit 0\n';

test('a failed tracker merge makes the exit status non-zero', () => {
  // The rows are recorded as completed, so the next run will not redo them, and
  // the tracker never received them: exiting 0 loses the work without a word.
  const f = fixture({ cli: COMPLETING_CLI, mergeRc: 1 });
  try {
    const r = f.run();
    assert.match(f.state(), /\tcompleted\t/);
    assert.match(r.stderr, /the tracker merge failed \(exit 1\)/);
    assert.equal(r.status, 1, `expected a failed merge to exit 1, got ${r.status}\n${r.stdout}\n${r.stderr}`);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a completed run whose merge succeeds still exits 0', () => {
  const f = fixture({ cli: COMPLETING_CLI });
  try {
    const r = f.run();
    assert.match(f.state(), /\tcompleted\t/);
    assert.doesNotMatch(r.stderr, /tracker merge failed/);
    assert.equal(r.status, 0, `expected a clean merge to exit 0, got ${r.status}\n${r.stdout}\n${r.stderr}`);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

// The writer keeps an empty cell in place: it sanitises tabs and newlines out of
// the error text and splits rows on \x1f, with a comment recording that a
// tab-IFS read shifted every later cell. The summary read the rows with
// IFS=$'\t', so an empty cell moved every field after it one to the left.
test('a row with an empty cell is read on the right fields', () => {
  // completed_at is empty and the error is a rate limit. Collapsed, the read
  // hands the summary "9" as the error and the retries value as the report
  // number, so a resumable row counts as a hard failure.
  const f = fixture({ stateRows: HEADER
    + '1\thttp://localhost/jobs/1\tfailed\t' + THIS_RUN + '\t\t-\t-\trate limit; retrying\t9\n' });
  try {
    const r = f.run();
    assert.match(r.stdout, /Resumable rows: 1 \(rate limit, pause or retryable\)/);
    assert.doesNotMatch(r.stdout, /Hard failures/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('an empty error is a hard failure, not a resumable one', () => {
  // The runner writes a message with every failed row it records; the row it
  // can write without one is a worker that died without output, which a rerun
  // does not pick up by design.
  const f = fixture({ stateRows: HEADER
    + '1\thttp://localhost/jobs/1\tfailed\t' + THIS_RUN + '\t' + THIS_RUN + '\t-\t-\t\t9\n'
    + '2\thttp://localhost/jobs/2\tfailed\t' + THIS_RUN + '\t' + THIS_RUN + '\t-\t-\trate limit; retrying\t9\n' });
  try {
    const r = f.run();
    assert.match(r.stdout, /Hard failures: 1 — this run failed; 1 resumable row\(s\) picked up next run/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
