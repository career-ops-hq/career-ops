// tests/batch-runner-state-readers-crlf.test.mjs — a state file that went
// through a CRLF tool must not make the runner re-run a finished offer.
//
// The runner decides what to run from batch/batch-state.tsv, through two plain
// awk reads with no carriage-return strip: get_status() (column 3) and
// get_retries() (column 9). The writers and print_status_table() do strip it.
//
// Two shapes were misread. A state file whose lines end in CRLF (a Windows
// editor, a spreadsheet export, a tool that rewrote it) keeps the return on its
// LAST column, so the retry count came back as "2\r". Bash answers that with an
// arithmetic error, `(( retries >= MAX_RETRIES ))` is false, and an offer that
// had used up its retries was run again: another worker, another report number.
// A file that holds two rows for one id (an older reader piled them up when the
// file lost its header) answered with both rows, which matches no status, so a
// finished offer was queued again.
//
// Run:  node --test tests/batch-runner-state-readers-crlf.test.mjs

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
  const root = mkdtempSync(join(tmpdir(), 'batch-state-crlf-'));
  const batch = join(root, 'batch');
  const bin = join(root, 'bin');
  mkdirSync(batch);
  mkdirSync(bin);
  mkdirSync(join(root, 'reports'));
  mkdirSync(join(batch, 'tracker-additions'));
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  writeFileSync(join(batch, 'batch-input.tsv'),
    'id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\tdone\n2\thttp://localhost/jobs/2\ttest\tnext\n');
  // The state file a CRLF tool left behind: offer 1 is completed, offer 2 is new.
  writeFileSync(join(batch, 'batch-state.tsv'), [
    HEADER,
    '1\thttp://localhost/jobs/1\tcompleted\t2026-12-28T09:00:00Z\t2026-12-28T09:05:00Z\t001\t4.0\t-\t0',
    '',
  ].join('\r\n'));
  writeFileSync(join(root, 'reserve-report-num.mjs'), 'console.log("002");\n');
  for (const name of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) {
    writeFileSync(join(root, name), '// stub\n');
  }
  // A worker that records which offer it was asked to run and fails, so the run
  // stays short and the record shows exactly what was started.
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env bash\nfor arg in "$@"; do case "$arg" in *jobs/*) echo "$arg" >> "${join(root, 'started.txt')}" ;; esac; done\nexit 1\n`, { mode: 0o755 });
  return {
    root,
    started: () => {
      try { return spawnSync('cat', [join(root, 'started.txt')], { encoding: 'utf8' }).stdout; } catch { return ''; }
    },
    run: (args = []) => spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model', ...args], {
      encoding: 'utf8', timeout: 120000, cwd: root,
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH, TMPDIR: root },
    }),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('a completed offer in a CRLF state file is not run again', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const result = f.run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, describeSpawn(result, '\n'));

  assert.doesNotMatch(result.stdout, /Processing offer #1\b/,
    `the completed offer is not queued again: ${result.stdout}`);
  assert.match(result.stdout, /Processing offer #2\b/, 'the pending offer still runs');
  assert.match(result.stdout, /Total: 2 \| Completed: 1 \| Skipped: 0 \| Failed: \d/,
    `and the summary keeps offer 1 completed: ${result.stdout}`);
});

test('a CRLF state file does not lose an offer its retry count', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  // Offer 2 failed twice already, so a plain run leaves it alone at the default
  // --max-retries 2. With the carriage return it read as 0 and ran again.
  writeFileSync(join(f.root, 'batch', 'batch-state.tsv'), [
    HEADER,
    '1\thttp://localhost/jobs/1\tcompleted\t2026-12-28T09:00:00Z\t2026-12-28T09:05:00Z\t001\t4.0\t-\t0',
    '2\thttp://localhost/jobs/2\tfailed\t2026-12-28T10:00:00Z\t2026-12-28T10:05:00Z\t002\t-\tworker crashed\t2',
    '',
  ].join('\r\n'));
  const result = f.run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, describeSpawn(result, '\n'));

  assert.doesNotMatch(result.stdout, /Processing offer #2\b/,
    `an offer at its retry limit is left alone: ${result.stdout}`);
  assert.match(result.stdout, /SKIP #2: failed and max retries reached \(2 used, limit 2/,
    `and the run says why: ${result.stdout}`);
});

test('two rows for one offer are read from the row written last', (t) => {
  // A state file can hold two rows for one id: an older reader piled them up
  // when the file lost its header. Reading both answers "completed\npending",
  // which matches no status, so the finished offer was queued again.
  const f = fixture();
  t.after(f.cleanup);
  writeFileSync(join(f.root, 'batch', 'batch-state.tsv'), [
    HEADER,
    '1\thttp://localhost/jobs/1\tpending\t-\t-\t-\t-\t-\t0',
    '1\thttp://localhost/jobs/1\tcompleted\t2026-12-28T09:00:00Z\t2026-12-28T09:05:00Z\t001\t4.0\t-\t0',
    '',
  ].join('\n'));
  const result = f.run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, describeSpawn(result, '\n'));

  assert.doesNotMatch(result.stdout, /Processing offer #1\b/,
    `the newest row says completed, so the offer is not run again: ${result.stdout}`);
});

test('a zero-padded retry count is compared as decimal, not octal', (t) => {
  // "08" passes the digits check and bash reads it as octal inside (( ... )),
  // where it is a syntax error: the limit check fell through and the offer ran
  // again. A hand-edited state file is exactly where a padded count comes from.
  const f = fixture();
  t.after(f.cleanup);
  writeFileSync(join(f.root, 'batch', 'batch-state.tsv'), [
    HEADER,
    '1\thttp://localhost/jobs/1\tcompleted\t2026-12-28T09:00:00Z\t2026-12-28T09:05:00Z\t001\t4.0\t-\t0',
    '2\thttp://localhost/jobs/2\tfailed\t2026-12-28T10:00:00Z\t2026-12-28T10:05:00Z\t002\t-\tworker crashed\t08',
    '',
  ].join('\n'));
  const result = f.run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, describeSpawn(result, '\n'));

  assert.doesNotMatch(result.stdout, /Processing offer #2\b/,
    `a count of 08 is past the limit of 2: ${result.stdout}`);
  assert.match(result.stdout, /SKIP #2: failed and max retries reached \(8 used, limit 2/,
    `and the run says so, in decimal: ${result.stdout}`);
});

test('two rows for one offer quarantine the superseded attempt, not both numbers at once', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  writeFileSync(join(f.root, 'batch', 'batch-state.tsv'), [
    HEADER,
    '1\thttp://localhost/jobs/1\tfailed\t2026-12-28T09:00:00Z\t2026-12-28T09:05:00Z\t001\t-\tworker crashed\t0',
    '1\thttp://localhost/jobs/1\tfailed\t2026-12-28T09:30:00Z\t2026-12-28T09:35:00Z\t002\t-\tworker crashed\t0',
    '',
  ].join('\n'));
  writeFileSync(join(f.root, 'reports', '002-globex-2026-12-28.md'), '# Globex\n');
  const result = f.run(['--retry-failed']);
  assert.ifError(result.error);
  assert.equal(result.status, 0, describeSpawn(result, '\n'));

  // The newest row's report is the superseded attempt's, so the rerun moves it
  // aside; a report number read as "001\n002" matches no file and moves nothing.
  const quarantine = spawnSync('ls', [join(f.root, 'batch', 'logs', 'quarantine')], { encoding: 'utf8' }).stdout;
  assert.match(quarantine, /002-globex-2026-12-28\.md/, `the superseded report is quarantined: ${quarantine}\n${result.stdout}`);
});
