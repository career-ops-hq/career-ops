// tests/batch-runner-start-sets-aside-cut-off.test.mjs — at the start of a run,
// what a stopped run's unfinished offers left in the live folders is set aside.
//
// A worker writes its report and tracker addition straight into reports/ and
// batch/tracker-additions/. If the run is stopped before the runner accepts the
// result, the offer stays `processing` (or `rate_limited` while a retry runs)
// and its files stay live. A rerun of that offer moves them aside first, but a
// run that does not include it (--company, --limit, --retry-failed, an offer
// gone from batch-input.tsv) merged them at its end as if the offer had
// finished. They now go to batch/logs/quarantine/ when the run starts, whether
// or not it picks the offer up. Nothing is deleted, the state row stays as it
// is, and the offer is evaluated again the next time a run includes it.
//
// Run:  node --test tests/batch-runner-start-sets-aside-cut-off.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, installHeadlessLaunch, ownRootEnv, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const noModes = (process.platform === 'win32' || process.getuid?.() === 0) && 'file modes do not apply';
const HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries';
// localhost is refused by the JD prefetch guard, so nothing touches the network.
const row = (id, status, num = `00${id}`) => `${id}\thttp://localhost/${id}\t${status}\t-\t-\t${num}\t-\t-\t0`;
const REPORT = '002-globex-2026-01-31.md';
const ENTRY = `| 2 | 2026-01-31 | Globex | Engineer | 4.0/5 | Evaluated | ❌ | [002](../reports/${REPORT}) | |\n`;

// Offer 1 is the only one in batch-input.tsv, and it is completed, so the run
// has nothing to process and ends right after startup. `reports` are the
// report files the unfinished offer left.
function start(states, { leftovers = ['2', '002-globex'], reports = [REPORT], linked = false, args = [], readOnlyReports = false, readOnlyAdditions = false, lockedReport = '', recovery = '' } = {}, verify) {
  const root = mkdtempSync(join(tmpdir(), 'batch-start-aside-'));
  try {
    const batch = join(root, 'batch');
    const bin = join(root, 'bin');
    const additions = join(batch, 'tracker-additions');
    for (const dir of [additions, bin, join(root, 'reports')]) mkdirSync(dir, { recursive: true });
    copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
    installHeadlessLaunch(root);
    writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
    writeFileSync(join(batch, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttp://localhost/1\ttest\t-\n');
    writeFileSync(join(batch, 'batch-state.tsv'), [HEADER, row('1', 'completed'), ...states, ''].join('\n'));
    for (const name of leftovers) writeFileSync(join(additions, `${name}.tsv`), 'row\n');
    for (const name of reports) writeFileSync(join(root, 'reports', name), '# Fictional report\n');
    // A folder nobody may write to cannot be moved to another folder, while the
    // files beside it can.
    if (lockedReport) mkdirSync(join(root, 'reports', lockedReport), { mode: 0o555 });
    if (linked) {
      copyFileSync(join(ROOT, 'path-resolver.mjs'), join(root, 'path-resolver.mjs'));
      mkdirSync(join(root, 'data'), { recursive: true });
      writeFileSync(join(root, 'data', 'applications.md'), ENTRY);
    }
    if (recovery) {
      // A record the reconcile cannot merge: every rewrite of the state file
      // fails, as when its lock stays out of reach.
      mkdirSync(join(batch, 'batch-state-recovery.d'));
      writeFileSync(join(batch, 'batch-state-recovery.d', 'rec-test01'), recovery);
      // Bash reads this file before the runner, and a function wins over the
      // program. A stand-in on PATH would not: Git Bash puts its own first.
      writeFileSync(join(root, 'fault.sh'), 'mktemp() {\n  case "$*" in *batch-state.tsv.tmp.*) return 1 ;; esac\n  command mktemp "$@"\n}\n');
    }
    if (readOnlyReports) chmodSync(join(root, 'reports'), 0o555);
    if (readOnlyAdditions) chmodSync(additions, 0o555);
    for (const name of ['merge-tracker', 'reconcile-pipeline', 'verify-pipeline']) writeFileSync(join(root, `${name}.mjs`), '');
    writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\necho unexpected-worker >&2\nexit 99\n', { mode: 0o755 });
    const r = spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model', ...args], {
      encoding: 'utf8', timeout: 60_000, env: ownRootEnv({ PATH: bin + delimiter + process.env.PATH, CAREER_OPS_TRACKER: '', ...(recovery && { BASH_ENV: join(root, 'fault.sh').replaceAll('\\', '/') }) }),
    });
    assert.ifError(r.error);
    const list = (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((f) => f !== 'merged').sort() : []);
    verify(
      { additions: list('batch/tracker-additions'), reports: list('reports'), quarantine: list('batch/logs/quarantine') },
      { out: r.stdout + r.stderr, state: readFileSync(join(batch, 'batch-state.tsv'), 'utf8'), r },
    );
  } finally {
    if (readOnlyReports) chmodSync(join(root, 'reports'), 0o755);
    if (lockedReport) chmodSync(join(root, 'reports', lockedReport), 0o755);
    if (readOnlyAdditions) chmodSync(join(root, 'batch', 'tracker-additions'), 0o755);
    rmSync(root, { recursive: true, force: true });
  }
}

for (const status of ['processing', 'rate_limited']) {
  test(`a ${status} offer this run does not include has its files set aside at start`, () => {
    start([row('2', status)], {}, (now, { out, state, r }) => {
      assert.match(out, /No offers to process\./, describeSpawn(r));
      assert.deepEqual(now, {
        additions: [],
        reports: [],
        quarantine: [`2-cut-off-002-${REPORT}`, '2-cut-off-002-002-globex.tsv', '2-cut-off-002-2.tsv'],
      });
      assert.match(out, /Set aside what 1 unfinished offer\(s\) from an earlier run left: .*quarantine/);
      assert.match(state, new RegExp(`^2\\t[^\\t]*\\t${status}\\t`, 'm'), 'the state row is left as it was');
    });
  });
}

test('a report the tracker already links stays; its rows are set aside', () => {
  start([row('2', 'processing')], { linked: true }, (now) => {
    assert.deepEqual(now, { additions: [], reports: [REPORT], quarantine: ['2-cut-off-002-002-globex.tsv', '2-cut-off-002-2.tsv'] });
  });
});

test('a report number another state row also holds moves only the id-named row', () => {
  // batch-state.tsv from an older runner that handed one number to two offers.
  start([row('2', 'processing'), row('3', 'completed', '002')], {}, (now) => {
    assert.deepEqual(now, { additions: ['002-globex.tsv'], reports: [REPORT], quarantine: ['2-cut-off-002-2.tsv'] });
  });
});

test('an id that also has a completed state row keeps the row named after it', () => {
  // An older or hand-joined state file can hold two rows for one offer. The
  // id-named row may be the finished attempt's result; the files under the
  // unfinished attempt's own number still move.
  start([row('2', 'processing'), row('2', 'completed', '003')], {}, (now) => {
    assert.deepEqual(now, { additions: ['2.tsv'], reports: [], quarantine: [`2-cut-off-002-${REPORT}`, '2-cut-off-002-002-globex.tsv'] });
  });
  // A second row that is not finished has no result the id-named row could be.
  start([row('2', 'processing'), row('2', 'failed', '003')], {}, (now) => {
    assert.deepEqual(now.additions, []);
  });
});

for (const status of ['completed', 'paused_rate_limit', 'failed']) {
  test(`a ${status} offer's files are left where they are`, () => {
    // completed: #9831's leftover merge takes them. paused_rate_limit: the pause
    // already set its attempt aside. failed: merge-tracker refuses the row.
    start([row('2', status)], {}, (now, { out }) => {
      assert.deepEqual(now, { additions: ['002-globex.tsv', '2.tsv'], reports: [REPORT], quarantine: [] });
      assert.doesNotMatch(out, /Set aside what/);
    });
  });
}

test('a dry run moves nothing', () => {
  start([row('2', 'processing')], { args: ['--dry-run'] }, (now) => {
    assert.deepEqual(now, { additions: ['002-globex.tsv', '2.tsv'], reports: [REPORT], quarantine: [] });
  });
});

test('a state row whose id or number is not a plain number names no path', () => {
  // Without an id, the number must not be read as one: offer 2's row stays.
  start([row('../2', 'processing', '002'), row('2x', 'processing', '../002'), row('', 'processing', '2')], { leftovers: ['2', '002-globex', '../2'] }, (now) => {
    assert.deepEqual(now.quarantine, []);
    assert.deepEqual(now.additions, ['002-globex.tsv', '2.tsv']);
  });
});

test('a file that cannot be moved is reported, and the run goes on', { skip: noModes }, () => {
  start([row('2', 'processing')], { readOnlyReports: true }, (now, { out, r }) => {
    assert.match(out, /No offers to process\./, describeSpawn(r));
    assert.deepEqual(now, { additions: [], reports: [REPORT], quarantine: ['2-cut-off-002-002-globex.tsv', '2-cut-off-002-2.tsv'] });
    assert.match(out, /WARN: could not set aside everything offer #2 left/);
  });
});

test('a row that cannot be moved keeps its report beside it', { skip: noModes }, () => {
  // Moved alone, the report would leave the row linking to a missing file.
  start([row('2', 'processing')], { readOnlyAdditions: true }, (now, { out, r }) => {
    assert.match(out, /No offers to process\./, describeSpawn(r));
    assert.deepEqual(now, { additions: ['002-globex.tsv', '2.tsv'], reports: [REPORT], quarantine: [] });
    assert.match(out, /WARN: could not set aside everything offer #2 left/);
  });
});

test('a report that cannot be moved does not keep the next report in place', { skip: noModes }, () => {
  // Only a row left behind keeps a report beside it. Here every row moved.
  const locked = '002-acme-2026-01-31.md';
  start([row('2', 'processing')], { lockedReport: locked }, (now, { out, r }) => {
    assert.match(out, /No offers to process\./, describeSpawn(r));
    assert.deepEqual(now, { additions: [], reports: [locked], quarantine: [`2-cut-off-002-${REPORT}`, '2-cut-off-002-002-globex.tsv', '2-cut-off-002-2.tsv'] });
    assert.match(out, /WARN: could not set aside everything offer #2 left/);
  });
});

test('an offer whose state change still waits in a recovery record keeps its files', () => {
  // The worker may have finished: the record can still mark it completed, and
  // then its files are the result the tracker needs.
  const record = '2\thttp://localhost/2\tcompleted\t-\t-\t002\t4.0\t-\t0\n';
  start([row('2', 'processing')], { recovery: record }, (now, { out, r }) => {
    assert.match(out, /Still unrecovered: 1/, describeSpawn(r));
    assert.deepEqual(now, { additions: ['002-globex.tsv', '2.tsv'], reports: [REPORT], quarantine: [] });
    assert.match(out, /offer #2 has a state change still waiting in .*batch-state-recovery\.d/);
  });
});
