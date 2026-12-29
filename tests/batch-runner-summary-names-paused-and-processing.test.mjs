// tests/batch-runner-summary-names-paused-and-processing.test.mjs — the summary
// a run ends with must not call a paused or crashed offer "pending".
//
// print_status_table() (--status) names every state the runner writes:
// completed, processing, failed, skipped, rate_limited, paused_rate_limit,
// needs_confirmation. print_summary() — the block printed at the end of every
// run — counted only completed, skipped, failed and needs_confirmation, and put
// everything else under "Pending". So the same state file read two ways gave two
// answers: `Paused: 1` from --status and `Pending: 1` from the run's own summary.
//
// That is not cosmetic. A paused offer is not picked up by the next run at all
// (it needs --resume-paused); a pending one is. The run that paused it says so,
// but the next run's summary — the one the user actually reads after the limit
// resets — reports the offer as pending and says nothing about resuming it.
//
// Run:  node --test tests/batch-runner-summary-names-paused-and-processing.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'batch-summary-states-'));
  const batch = join(root, 'batch');
  const bin = join(root, 'bin');
  mkdirSync(batch);
  mkdirSync(bin);
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  // Every offer is already accounted for, so this run starts none of them and
  // only the summary is under test.
  writeFileSync(join(batch, 'batch-input.tsv'),
    'id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\tpaused\n2\thttp://localhost/jobs/2\ttest\tcrashed\n3\thttp://localhost/jobs/3\ttest\tdone\n');
  writeFileSync(join(batch, 'batch-state.tsv'), [
    HEADER,
    '1\thttp://localhost/jobs/1\tpaused_rate_limit\t2026-12-28T10:00:00Z\t2026-12-28T10:00:00Z\t001\t-\tsession limit\t1',
    '2\thttp://localhost/jobs/2\tprocessing\t2026-12-28T10:00:00Z\t-\t002\t-\t-\t1',
    '3\thttp://localhost/jobs/3\tcompleted\t2026-12-28T09:00:00Z\t2026-12-28T09:05:00Z\t003\t4.0\t-\t0',
    '',
  ].join('\n'));
  writeFileSync(join(root, 'reserve-report-num.mjs'), 'console.log("004");\n');
  for (const name of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) writeFileSync(join(root, name), '// stub\n');
  writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\necho "worker must not run"\nexit 1\n', { mode: 0o755 });
  return {
    root,
    // --start-from skips the first two offers, so this run starts nothing and
    // the states under test survive to the summary untouched.
    run: (args = []) => spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model', '--start-from', '3', ...args], {
      encoding: 'utf8', timeout: 120000, cwd: root,
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH, TMPDIR: root },
    }),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const summaryLine = (stdout) => stdout.split('\n').find((line) => /^Total:/.test(line)) ?? '';

test('the run summary names a paused offer and a crashed attempt apart from pending', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const result = f.run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, describeSpawn(result, '\n'));

  const line = summaryLine(result.stdout);
  assert.match(line, /Paused: 1\b/, `the summary names the paused offer: ${line}`);
  assert.match(line, /Processing: 1\b/, `the summary names the crashed attempt: ${line}`);
  assert.match(line, /Pending: 0\b/, `and counts neither as pending: ${line}`);
  assert.match(line, /Completed: 1\b/);
});

test('the summary tells the reader a paused offer needs --resume-paused', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const result = f.run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, describeSpawn(result, '\n'));

  assert.match(result.stdout, /--resume-paused/,
    'a paused offer is not picked up by the next run, so the summary has to say how to resume it');
});

test('the run summary and --status agree on the same state file', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const run = f.run();
  const status = f.run(['--status']);
  assert.ifError(run.error);
  assert.ifError(status.error);

  const named = (line) => ['Completed', 'Failed', 'Skipped', 'Paused', 'Processing', 'Needs confirmation']
    .map((label) => [label, Number((line.match(new RegExp(`${label}: (\\d+)`)) ?? [])[1] ?? 0)]);
  const runCounts = Object.fromEntries(named(summaryLine(run.stdout)));
  const statusCounts = Object.fromEntries(named(summaryLine(status.stdout)));
  for (const label of Object.keys(runCounts)) {
    assert.equal(runCounts[label], statusCounts[label], `both views agree on ${label}`);
  }
});

// A state file that went through a CRLF tool — copied from a Windows editor,
// pasted through one — keeps a carriage return on every field. The status then
// matches no case in the counter, so every offer reads as pending and the score
// parses as nothing, while the per-job table (which strips the return) still
// names them. The two views of one file disagreed on the whole run.
test('a state file with CRLF line endings reads the same in the summary and in --status', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  writeFileSync(join(f.root, 'batch', 'batch-state.tsv'), [
    HEADER,
    '1\thttp://localhost/jobs/1\tpaused_rate_limit\t2026-12-28T10:00:00Z\t2026-12-28T10:00:00Z\t001\t-\tsession limit\t1',
    '2\thttp://localhost/jobs/2\tprocessing\t2026-12-28T10:00:00Z\t-\t002\t-\t-\t1',
    '3\thttp://localhost/jobs/3\tcompleted\t2026-12-28T09:00:00Z\t2026-12-28T09:05:00Z\t003\t4.0\t-\t0',
    '',
  ].join('\r\n'));

  const run = f.run();
  assert.ifError(run.error);
  assert.equal(run.status, 0, describeSpawn(run, '\n'));

  const line = summaryLine(run.stdout);
  assert.match(line, /Completed: 1\b/, `a completed offer stays completed: ${line}`);
  assert.match(line, /Paused: 1\b/, `a paused offer stays paused: ${line}`);
  assert.match(line, /Processing: 1\b/, `a crashed attempt stays processing: ${line}`);
  assert.match(line, /Pending: 0\b/, `and none of them becomes pending: ${line}`);
  assert.match(run.stdout, /Average score: 4\.0\/5 \(1 scored\)/, 'the score survives the carriage return');
});

// print_status_table() skipped its first line as the header whatever that line
// was, so a state file with no header row lost one offer from the totals and
// from the table: the offer was still there and never listed.
test('--status counts a headerless state file instead of dropping its first offer', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  writeFileSync(join(f.root, 'batch', 'batch-state.tsv'),
    '9\thttp://localhost/jobs/9\tskipped\t2026-12-02T12:00:00Z\t2026-12-02T12:01:00Z\t005\t-\tdealbreaker: "travel > 25%"\t0\n');

  const status = f.run(['--status']);
  assert.ifError(status.error);
  assert.equal(status.status, 0, describeSpawn(status, '\n'));
  const line = summaryLine(status.stdout);
  assert.match(line, /Total: 1\b/, `the one offer in the file is counted: ${line}`);
  assert.match(line, /Skipped: 1\b/, `and keeps its state: ${line}`);
  assert.match(status.stdout, /localhost\/jobs\/9/, 'and appears in the per-job table');
});
