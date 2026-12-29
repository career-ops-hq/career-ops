// tests/batch-runner-paused-holds-leftover-merge.test.mjs — a run that leaves an
// offer paused by a session or rate limit must not merge the results an earlier
// attempt of that offer left behind.
//
// merge_leftover_results() exists for exactly that: a run that stopped early did
// not start the offers in its input, and the merge takes every waiting row, so
// the merge waits while an unfinished offer is still in the input and says so.
// Its guard matched `processing` and `rate_limited` but not the status the
// runner actually writes when a session or rate limit stops the batch —
// `paused_rate_limit` (mark_paused_rate_limit). So the next run, which skips the
// paused offer unless --resume-paused is given, merged that offer's leftover
// tracker addition and reported nothing about it: the row of an offer that is
// still unfinished, and was not part of this run.
//
// Run:  node --test tests/batch-runner-paused-holds-leftover-merge.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries';
const ADDITION = 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n'
  + '001\t2026-12-28\tCo\tRole\tEvaluated\t4.0/5\t-\t[001](reports/001-co-role-2026-12-28.md)\tbatch\n';

/**
 * A data root whose state file already holds one unfinished offer with a
 * tracker addition waiting from its interrupted attempt, and one finished offer.
 */
function fixture(status) {
  const root = mkdtempSync(join(tmpdir(), 'batch-paused-merge-'));
  const batch = join(root, 'batch');
  const bin = join(root, 'bin');
  mkdirSync(batch);
  mkdirSync(bin);
  mkdirSync(join(root, 'reports'));
  mkdirSync(join(batch, 'tracker-additions'));
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  writeFileSync(join(batch, 'batch-input.tsv'),
    'id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\tfirst\n2\thttp://localhost/jobs/2\ttest\tsecond\n');
  writeFileSync(join(batch, 'batch-state.tsv'), [
    HEADER,
    `1\thttp://localhost/jobs/1\t${status}\t2026-12-28T10:00:00Z\t2026-12-28T10:00:00Z\t001\t-\tsession limit\t1`,
    '2\thttp://localhost/jobs/2\tcompleted\t2026-12-28T09:00:00Z\t2026-12-28T09:05:00Z\t002\t4.0/5\t-\t0',
    '',
  ].join('\n'));
  // What the interrupted attempt left: a report and its tracker addition.
  writeFileSync(join(batch, 'tracker-additions', '001-co.tsv'), ADDITION);
  writeFileSync(join(root, 'reports', '001-co-role-2026-12-28.md'), '# Evaluation: Co — Role\n');
  writeFileSync(join(root, 'reserve-report-num.mjs'), 'console.log("001");\n');
  // The merge writes this marker when it runs, so the test can tell.
  writeFileSync(join(root, 'merge-tracker.mjs'), [
    "import { writeFileSync } from 'node:fs';",
    "writeFileSync(new URL('./merge-ran.txt', import.meta.url), 'merged');",
    "console.log('stub merge ran');",
    '',
  ].join('\n'));
  for (const name of ['reconcile-pipeline.mjs', 'verify-pipeline.mjs']) writeFileSync(join(root, name), '// stub\n');
  writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\necho "worker must not run"\nexit 1\n', { mode: 0o755 });
  return {
    root,
    mergeRan: () => existsSync(join(root, 'merge-ran.txt')),
    run: (args = []) => spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model', ...args], {
      encoding: 'utf8', timeout: 120000, cwd: root,
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH, TMPDIR: root },
    }),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('a paused offer holds the merge of the results its earlier attempt left', (t) => {
  const f = fixture('paused_rate_limit');
  t.after(f.cleanup);
  const result = f.run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, describeSpawn(result, '\n'));

  assert.equal(f.mergeRan(), false, 'the leftover row of an unfinished offer is not merged');
  assert.match(result.stdout, /offer #1 is paused/,
    'the run says which offer is holding the merge, and that it is paused');
  assert.doesNotMatch(result.stdout, /Merging results that an earlier run left/,
    'and does not claim to be merging them');
});

test('with nothing left unfinished, the same leftovers are merged', (t) => {
  // The guard is about an unfinished offer, not about leftovers in general: once
  // the offer that produced them is finished, the waiting row is merged.
  const f = fixture('failed');
  t.after(f.cleanup);
  const result = f.run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, describeSpawn(result, '\n'));

  assert.equal(f.mergeRan(), true, 'leftovers of a finished offer are merged');
});

test('the held message names the flag that gets a paused offer finished', (t) => {
  // A plain rerun skips a paused offer, so the merge would stay held on every
  // rerun of the command the message used to print.
  const f = fixture('paused_rate_limit');
  t.after(f.cleanup);
  const result = f.run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, describeSpawn(result, '\n'));

  assert.match(result.stdout, /--resume-paused/,
    'a paused offer needs --resume-paused, and the message has to say so');
  assert.doesNotMatch(result.stdout, /Run batch-runner\.sh without filters to finish it/,
    'and must not send the reader to a command that leaves the merge held');
});

test('a run that starts other offers still holds a paused offer\'s waiting row', (t) => {
  // The leftover guard only runs when nothing is pending. With a paused offer
  // and a pending one, the run processes the pending offer and its end-of-run
  // merge takes every waiting row, the paused offer's included.
  const f = fixture('paused_rate_limit');
  t.after(f.cleanup);
  // Offer 2 is pending, so this run starts it; the stub worker fails it, which
  // is enough to reach the merge decision.
  writeFileSync(join(f.root, 'batch', 'batch-state.tsv'), [
    HEADER,
    `1\thttp://localhost/jobs/1\tpaused_rate_limit\t2026-12-28T10:00:00Z\t2026-12-28T10:00:00Z\t001\t-\tsession limit\t1`,
    '',
  ].join('\n'));
  const result = f.run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, describeSpawn(result, '\n'));

  assert.equal(f.mergeRan(), false, 'the paused offer row is not merged by a run that started another offer');
  assert.match(result.stdout, /offer #1 /, 'and the run says which offer holds it');
  assert.match(result.stdout, /--resume-paused/, 'and how to finish it');
});
