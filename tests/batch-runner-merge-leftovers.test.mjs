import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync, installHeadlessLaunch } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

// The runner merges tracker additions once, at the end of a run. Stop a
// parallel run and its workers can still finish and record `completed`, so the
// next run found nothing to select and exited before the merge: the reports
// existed, the tracker rows never did.
// `unlisted` offers are in the state file but no longer in the input.
function run({ states, tsvs = [1], args = [], unlisted = [], nums = [] }) {
  const root = mkdtempSync(join(tmpdir(), 'batch-leftovers-'));
  try {
    const batch = join(root, 'batch');
    const bin = join(root, 'bin');
    const additions = join(batch, 'tracker-additions');
    mkdirSync(additions, { recursive: true });
    mkdirSync(bin);
    copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
    installHeadlessLaunch(root);
    writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
    const url = (id) => `http://localhost/jobs/${id}`;
    writeFileSync(join(batch, 'batch-input.tsv'),
      'id\turl\tsource\tnotes\n' + states.map((_, i) => (unlisted.includes(i + 1) ? '' : `${i + 1}\t${url(i + 1)}\ttest\t-\n`)).join(''));
    writeFileSync(join(batch, 'batch-state.tsv'),
      'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
      + states.map((s, i) => `${i + 1}\t${url(i + 1)}\t${s}\t-\t-\t${nums[i] ?? `00${i + 1}`}\t4.2\t-\t2\n`).join(''));
    for (const id of tsvs) writeFileSync(join(additions, `${id}.tsv`), 'num\n1\n');
    writeFileSync(join(root, 'reserve-report-num.mjs'), "if (!process.argv.includes('--release')) console.log('009');\n");
    writeFileSync(join(root, 'merge-tracker.mjs'),
      "import fs from 'node:fs';\nfs.writeFileSync(new URL('./merged.flag', import.meta.url), '');\n");
    for (const name of ['reconcile-pipeline.mjs', 'verify-pipeline.mjs']) writeFileSync(join(root, name), '\n');
    writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
    const result = spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model', ...args], {
      encoding: 'utf8', timeout: 120000,
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, describeSpawn(result, '\n'));
    assert.match(result.stdout, /No offers to process\./, describeSpawn(result, '\n'));
    assert.match(result.stdout, /=== Batch Summary ===/);
    return { merged: existsSync(join(root, 'merged.flag')), stdout: result.stdout };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('a rerun with nothing left to process merges what a stopped run left behind', () => {
  assert.equal(run({ states: ['completed', 'completed'], tsvs: [1, 2] }).merged, true);
});

test('nothing is merged when no tracker addition is waiting', () => {
  assert.equal(run({ states: ['completed'], tsvs: [] }).merged, false);
});

test('--dry-run leaves the waiting results alone', () => {
  assert.equal(run({ states: ['completed'], args: ['--dry-run'] }).merged, false);
});

test('the merge waits, and says so, while an offer in the input is unfinished', () => {
  // Its worker may have outlived the stopped run and could write its result
  // after any check for one, so it does not matter that none is waiting yet.
  // --retry-failed selects neither state, so nothing is pending here. A row
  // stays rate_limited while the retry after the wait is running.
  for (const status of ['processing', 'rate_limited']) {
    for (const tsvs of [[1], [1, 2]]) {
      const { merged, stdout } = run({ states: ['completed', status], tsvs, args: ['--retry-failed'] });
      assert.equal(merged, false, `${status} ${tsvs}`);
      assert.match(stdout, /offer #2 is not finished\.\n.*without filters/, `${status} ${tsvs}`);
    }
  }
});

test('an unfinished offer that left the input does not hold the merge back', () => {
  // No run selects it again, so it must not block the others for good. A
  // result it left before this run started is set aside at the start, so the
  // others merge. A result named after the offer or after its report number
  // that its worker writes later still holds the merge back.
  const states = ['completed', 'processing'];
  assert.equal(run({ states, unlisted: [2] }).merged, true);
  for (const waiting of ['2', '002-acme']) {
    const { merged, stdout } = run({ states, unlisted: [2], tsvs: [1, waiting] });
    assert.equal(merged, true, waiting);
    assert.match(stdout, /Set aside what 1 unfinished offer\(s\) from an earlier run left/, waiting);
    assert.doesNotMatch(stdout, /no longer in/, waiting);
  }
});

test('a result set-aside cannot move holds the merge back and points to merge-tracker', () => {
  // An older runner handed #003 to offers 2 and 3, so the start leaves the
  // file named after that number; merge-tracker.mjs names the number and the
  // status it waits on. No later run moves that file, so none is promised.
  const { merged, stdout } = run({ states: ['completed', 'processing', 'completed'], unlisted: [2], nums: [, '003', '003'], tsvs: [1, '003-acme'] });
  assert.equal(merged, false);
  assert.match(stdout, /offer #2 is not finished and is no longer in .*\n.*node merge-tracker\.mjs.* holds back a row named after an unfinished offer, or linking its report/);
});
