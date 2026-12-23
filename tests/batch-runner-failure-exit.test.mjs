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

function fixture({ stateRows = null, cli = '#!/usr/bin/env bash\nexit 0\n' } = {}) {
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
  for (const name of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) {
    writeFileSync(join(root, name), '// stub: the merge steps are not under test\n');
  }
  writeFileSync(join(bin, 'claude'), cli, { mode: 0o755 });
  return {
    root, batch,
    state: () => readFileSync(join(batch, 'batch-state.tsv'), 'utf8'),
    run: (args = []) => spawnSync(getBash(), [join(batch, 'batch-runner.sh'), ...args], {
      encoding: 'utf8', timeout: 60000,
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
    + '1\thttp://localhost/jobs/1\tfailed\t2026-12-23T00:00:00Z\t2026-12-23T00:01:00Z\t1\t-\tposting-guard.mjs could not run on the JD — retryable\t9\n' });
  try {
    const r = f.run();
    assert.match(r.stdout, /Failed: 1/);
    assert.match(r.stdout, /Resumable rows: 1 \(rate limit, pause or retryable\) — picked up next run, this run did not fail/);
    assert.doesNotMatch(r.stdout, /this run failed/);
    assert.equal(r.status, 0, `expected a resumable row to keep exit 0, got ${r.status}\n${r.stdout}\n${r.stderr}`);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a paused row is counted as paused, not as pending work', () => {
  const f = fixture({ stateRows: HEADER
    + '1\thttp://localhost/jobs/1\tpaused_rate_limit\t2026-12-23T00:00:00Z\t2026-12-23T00:01:00Z\t1\t-\trate limit; retrying\t0\n' });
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
    + '1\thttp://localhost/jobs/1\tcompleted\t2026-12-23T00:00:00Z\t2026-12-23T00:01:00Z\t1\t4.1\t\t0\n' });
  try {
    const r = f.run();
    assert.equal(r.status, 0, `expected a clean run to exit 0, got ${r.status}\n${r.stdout}\n${r.stderr}`);
    assert.doesNotMatch(r.stdout, /this run failed/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
