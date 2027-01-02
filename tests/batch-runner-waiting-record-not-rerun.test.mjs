// tests/batch-runner-waiting-record-not-rerun.test.mjs — an offer whose state
// change still waits in batch-state-recovery.d/ is not run again.
//
// When a result cannot be written to batch-state.tsv, the runner keeps it as a
// record and applies it at the next start. If that write fails too, the row
// still shows the earlier status, so the same run picked the offer up again: it
// moved the finished report and tracker row to quarantine and paid for a second
// evaluation. Once the record was applied, the offer was `completed` with its
// result still in quarantine, and nothing put it in the tracker.
//
// Run:  node --test tests/batch-runner-waiting-record-not-rerun.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, installHeadlessLaunch, ownRootEnv, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries';
// localhost is refused by the JD prefetch guard, so nothing touches the network.
const link = (id) => `http://localhost/${id}`;
const line = (id, status, { num = `00${id}`, retries = 0 } = {}) => `${id}\t${link(id)}\t${status}\t-\t-\t${num}\t-\t-\t${retries}`;
const REPORT = '002-globex-2026-01-31.md';
const ADDITION = '002-globex.tsv';

// Offer 2 has a report and a tracker addition. `record` is a state change an
// earlier run could not write. The first rewrite of the state file, the one that
// applies the record, fails; every later one works, as after a short lock jam.
function withRun({ offers = ['2'], state = [line('2', 'processing')], record, queue }, verify) {
  const root = mkdtempSync(join(tmpdir(), 'batch-waiting-record-'));
  try {
    const file = (name) => join(root, name);
    for (const dir of ['batch/tracker-additions', 'batch/batch-state-recovery.d', 'bin', 'reports']) mkdirSync(file(dir), { recursive: true });
    copyFileSync(join(ROOT, 'batch/batch-runner.sh'), file('batch/batch-runner.sh'));
    installHeadlessLaunch(root);
    writeFileSync(file('batch/batch-prompt.md'), 'Test prompt');
    writeFileSync(file('batch/batch-input.tsv'), queue ?? `id\turl\tsource\tnotes\n${offers.map((id) => `${id}\t${link(id)}\ttest\t-\n`).join('')}`);
    writeFileSync(file('batch/batch-state.tsv'), [HEADER, ...state, ''].join('\n'));
    writeFileSync(file('batch/batch-state-recovery.d/rec-test01'), `${record}\n`);
    writeFileSync(file(`batch/tracker-additions/${ADDITION}`), 'row\n');
    writeFileSync(file(`reports/${REPORT}`), '# Fictional report\n');
    writeFileSync(file('write-fails'), '');
    // Bash reads this file before the runner, and a function wins over the
    // program. A stand-in on PATH would not: Git Bash puts its own first.
    writeFileSync(file('fault.sh'), 'mktemp() {\n  case "$*" in *batch-state.tsv.tmp.*) if [[ -f write-fails ]]; then rm -f write-fails; return 1; fi ;; esac\n  command mktemp "$@"\n}\n');
    writeFileSync(file('reserve-report-num.mjs'), "if (!process.argv.includes('--release')) console.log('009');\n");
    for (const name of ['merge-tracker', 'reconcile-pipeline', 'verify-pipeline']) writeFileSync(file(`${name}.mjs`), '');
    writeFileSync(file('bin/claude'), [
      '#!/usr/bin/env bash',
      'id=$(grep -oE "Batch ID: [0-9]+" <<< "$*" | head -1 | grep -oE "[0-9]+")',
      'echo "$id" >> workers.log',
      'echo "# Fictional report" > reports/009-acme-2026-01-31.md',
      'printf \'{"status":"completed","id":"%s","report_num":"009","company":"Acme","role":"Engineer","score":4.2,"error":null}\\n\' "$id"',
      '',
    ].join('\n'), { mode: 0o755 });
    const list = (dir) => (existsSync(file(dir)) ? readdirSync(file(dir)).filter((name) => name !== 'merged').sort() : []);
    verify({
      run(...args) {
        const r = spawnSync(getBash(), [file('batch/batch-runner.sh'), '--model', 'test-model', '--worker-timeout', '0', ...args], {
          cwd: root, encoding: 'utf8', timeout: 90_000,
          env: ownRootEnv({ PATH: file('bin') + delimiter + process.env.PATH, BASH_ENV: file('fault.sh').replaceAll('\\', '/'), CAREER_OPS_TRACKER: '', CAREER_OPS_PROFILE: '', CAREER_OPS_BATCH_STATE: '', CAREER_OPS_BLOCKLIST: '', CAREER_OPS_BLACKLIST: '' }),
        });
        assert.ifError(r.error);
        assert.equal(r.status, 0, describeSpawn(r));
        return r.stdout + r.stderr;
      },
      // The offers that were evaluated, in order.
      workers: () => (existsSync(file('workers.log')) ? readFileSync(file('workers.log'), 'utf8').trim().split('\n') : []),
      status: (id) => readFileSync(file('batch/batch-state.tsv'), 'utf8').split('\n').map((l) => l.split('\t')).find((l) => l[0] === id)?.[2],
      retries: (id) => readFileSync(file('batch/batch-state.tsv'), 'utf8').split('\n').map((l) => l.split('\t')).find((l) => l[0] === id)?.[8],
      records: () => list('batch/batch-state-recovery.d'),
      result: () => ({ report: existsSync(file(`reports/${REPORT}`)), addition: existsSync(file(`batch/tracker-additions/${ADDITION}`)), quarantine: list('batch/logs/quarantine') }),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const KEPT = { report: true, addition: true, quarantine: [] };

test('a finished offer whose record could not be applied is not run again, and its result stays for the next run', () => {
  withRun({ record: line('2', 'completed') }, (f) => {
    const out = f.run();
    assert.match(out, /Still unrecovered: 1/);
    assert.deepEqual(f.workers(), []);
    assert.deepEqual(f.result(), KEPT);
    assert.deepEqual(f.records(), ['rec-test01']);
    assert.match(out, /SKIP #2: .*batch-state-recovery\.d/);
    assert.match(out, /A result of it still waits in .*once .*batch-state\.tsv can be written/);
    // The next start can write, so the offer is finished with its files in place.
    assert.match(f.run(), /Merging results that an earlier run left/);
    assert.equal(f.status('2'), 'completed');
    assert.deepEqual(f.workers(), []);
    assert.deepEqual(f.result(), KEPT);
    assert.deepEqual(f.records(), []);
  });
});

test('an offer whose question still waits in a record is not evaluated without the answer', () => {
  withRun({ record: line('2', 'needs_confirmation', { num: '-' }) }, (f) => {
    f.run();
    assert.deepEqual(f.workers(), []);
    f.run();
    assert.equal(f.status('2'), 'needs_confirmation');
    assert.deepEqual(f.workers(), []);
  });
});

test('--retry-failed leaves an offer with a waiting record alone too', () => {
  withRun({ state: [line('2', 'failed')], record: line('2', 'failed', { retries: 1 }) }, (f) => {
    f.run('--retry-failed');
    assert.deepEqual(f.workers(), []);
    assert.deepEqual(f.result(), KEPT);
  });
});

test('a failed offer runs again once its record is applied', () => {
  withRun({ record: line('2', 'failed', { retries: 1 }) }, (f) => {
    f.run();
    assert.deepEqual(f.workers(), []);
    f.run();
    assert.deepEqual(f.workers(), ['2']);
    assert.equal(f.status('2'), 'completed');
    assert.equal(f.retries('2'), '1', 'the try the record counted is kept');
  });
});

test('the other offers run, and the one left alone does not use up --limit', () => {
  withRun({ offers: ['2', '3'], record: line('2', 'completed') }, (f) => {
    f.run('--limit', '1');
    assert.deepEqual(f.workers(), ['3']);
    assert.equal(f.status('3'), 'completed');
    assert.deepEqual(f.result(), KEPT);
  });
});

test('a record holds only its own offer', () => {
  withRun({ offers: ['2', '12'], state: [line('12', 'processing', { num: '012' })], record: line('12', 'completed', { num: '012' }) }, (f) => {
    f.run();
    assert.deepEqual(f.workers(), ['2']);
  });
});

test('a record for another link does not hold a posting that was given the same id', () => {
  // The queue can reuse the id of a removed offer that never got a state row.
  withRun({ state: [], record: line('2', 'needs_confirmation', { num: '-' }).replace(link('2'), link('old')) }, (f) => {
    f.run();
    assert.deepEqual(f.workers(), ['2']);
    assert.equal(f.status('2'), 'completed');
  });
});

test('an offer with a state row stays held when its link in the queue was edited', () => {
  withRun({ record: line('2', 'completed').replace(link('2'), `${link('2')}?ref=old`) }, (f) => {
    f.run();
    assert.deepEqual(f.workers(), []);
    assert.deepEqual(f.result(), KEPT);
  });
});

test('a queue with Windows line ends still matches the record', () => {
  withRun({ record: line('2', 'completed'), queue: `id\turl\r\n2\t${link('2')}\r\n` }, (f) => {
    f.run();
    assert.deepEqual(f.workers(), []);
  });
});

for (const args of [['--resume-paused'], ['--parallel', '2']]) {
  test(`${args.join(' ')} leaves an offer with a waiting record alone`, () => {
    const status = args[0] === '--resume-paused' ? 'paused_rate_limit' : 'processing';
    withRun({ state: [line('2', status)], record: line('2', 'completed') }, (f) => {
      f.run(...args);
      assert.deepEqual(f.workers(), []);
      assert.deepEqual(f.result(), KEPT);
    });
  });
}

test('a dry run lists the offer, since a real run first tries to apply the record', () => {
  withRun({ record: line('2', 'completed') }, (f) => {
    const out = f.run('--dry-run');
    assert.match(out, /Would process 1 offers/);
    assert.doesNotMatch(out, /SKIP #2/);
    assert.deepEqual(f.records(), ['rec-test01']);
  });
});
