// tests/batch-runner-rerun-sets-aside.test.mjs — a rerun moves what the offer's
// last attempt left out of the way before it starts.
//
// merge-tracker.mjs refuses the row of a report number batch-state.tsv marks
// failed. A rerun puts a new number in that state row, so the refused attempt's
// row, still waiting in tracker-additions/, was merged at the end of the rerun.
//
// Run:  node --test tests/batch-runner-rerun-sets-aside.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, ownRootEnv, rmSync, installHeadlessLaunch } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const DEFAULT_TRACKER = 'data/applications.md';
const HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries';
// localhost is refused by the JD prefetch guard, so nothing touches the network.
const row = (id, status) => `${id}\thttp://localhost/${id}\t${status}\t-\t-\t00${id}\t4.2\t-\t0`;

const noModes = (process.platform === 'win32' || process.getuid?.() === 0) && 'file modes do not apply';
const ENTRY = '| 1 | 2026-01-31 | Acme | Engineer | 4.2/5 | Evaluated | ❌ | [001](../reports/001-acme-2026-01-31.md) | |\n';

// The fixture has no allocator, so the rerun stops at the report number: what is
// checked is that the old attempt is out of the way before a new one starts.
function rerun(status, { leftovers, report, linked = '', entry = ENTRY, unreadable = false, aside = [], others = [] }, verify) {
  const root = mkdtempSync(join(tmpdir(), 'batch-rerun-aside-'));
  try {
    const batch = join(root, 'batch');
    const bin = join(root, 'bin');
    const additions = join(batch, 'tracker-additions');
    for (const dir of [additions, bin, join(root, 'reports')]) mkdirSync(dir, { recursive: true });
    copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
    installHeadlessLaunch(root);
    writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
    writeFileSync(join(batch, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttp://localhost/1\ttest\t-\n');
    writeFileSync(join(batch, 'batch-state.tsv'), [HEADER, row('1', status), ...others, ''].join('\n'));
    for (const id of leftovers) writeFileSync(join(additions, `${id}.tsv`), 'row\n');
    if (report) writeFileSync(join(root, 'reports', '001-acme-2026-01-31.md'), '# Fictional report\n');
    if (linked) {
      copyFileSync(join(ROOT, 'path-resolver.mjs'), join(root, 'path-resolver.mjs'));
      mkdirSync(join(root, linked, '..'), { recursive: true });
      writeFileSync(join(root, linked), entry);
    }
    if (unreadable) {
      if (unreadable === 'data') mkdirSync(join(root, 'data'), { recursive: true });
      chmodSync(join(root, unreadable), 0o000);
    }
    for (const name of aside) {
      mkdirSync(join(batch, 'logs', 'quarantine'), { recursive: true });
      writeFileSync(join(batch, 'logs', 'quarantine', name), 'an earlier attempt\n');
    }
    for (const name of ['merge-tracker', 'reconcile-pipeline', 'verify-pipeline']) writeFileSync(join(root, `${name}.mjs`), '');
    writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\necho unexpected-worker >&2\nexit 99\n', { mode: 0o755 });
    // The reservation fails on purpose, so do not sit through the 2 s pauses
    // between its attempts. Any other sleep still waits.
    writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\n[[ "$1" == 2 ]] && exit 0\ncommand -p sleep "$@"\n', { mode: 0o755 });
    const r = spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model'], {
      encoding: 'utf8', timeout: 60_000, env: ownRootEnv({
        PATH: bin + delimiter + process.env.PATH,
        CAREER_OPS_TRACKER: '',
        ...(linked && linked !== DEFAULT_TRACKER ? { CAREER_OPS_TRACKER: ` ${linked} ` } : {}),
      }),
    });
    assert.ifError(r.error);
    assert.match(r.stdout + r.stderr, /Report-number reservation failed/, describeSpawn(r));
    const list = (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).sort() : []);
    verify({ additions: list('batch/tracker-additions'), reports: list('reports'), quarantine: list('batch/logs/quarantine') }, (name) => readFileSync(join(batch, 'logs', 'quarantine', name), 'utf8'));
  } finally {
    if (unreadable) chmodSync(join(root, unreadable), 0o700);
    rmSync(root, { recursive: true, force: true });
  }
}

for (const status of ['failed', 'processing']) {
  test(`rerunning a ${status} offer moves the old attempt's row and report aside first`, () => {
    // A processing attempt was cut off with its runner, so it is set aside when
    // the run starts, before the rerun reaches it.
    const reason = status === 'processing' ? 'cut-off' : 'rerun';
    rerun(status, { leftovers: ['1'], report: true }, (now) => {
      assert.deepEqual(now, { additions: [], reports: [], quarantine: [`1-${reason}-001-001-acme-2026-01-31.md`, `1-${reason}-001-1.tsv`] });
    });
  });

  test(`a ${status} offer whose row was already merged keeps its report`, () => {
    rerun(status, { leftovers: [], report: true, linked: DEFAULT_TRACKER }, (now) => {
      assert.deepEqual(now, { additions: [], reports: ['001-acme-2026-01-31.md'], quarantine: [] });
    });
  });
}

test('a relative CAREER_OPS_TRACKER is read from the checkout, not the working directory', () => {
  rerun('failed', { leftovers: [], report: true, linked: 'private/applications.md' }, (now) => {
    assert.deepEqual(now, { additions: [], reports: ['001-acme-2026-01-31.md'], quarantine: [] });
  });
});

test('a row still waiting beside a report in the tracker is set aside without it', () => {
  rerun('failed', { leftovers: ['1', '001-acme'], report: true, linked: DEFAULT_TRACKER }, (now) => {
    assert.deepEqual(now, { additions: [], reports: ['001-acme-2026-01-31.md'], quarantine: ['1-rerun-001-001-acme.tsv', '1-rerun-001-1.tsv'] });
  });
});

test('a report stays when the tracker cannot be read', { skip: noModes }, () => {
  // The file itself, and the folder it is in, set by the user or by default.
  for (const [linked, unreadable] of [[DEFAULT_TRACKER, DEFAULT_TRACKER], ['private/applications.md', 'private'], [DEFAULT_TRACKER, 'data']]) {
    rerun('failed', { leftovers: ['1'], report: true, linked, unreadable }, (now) => {
      assert.deepEqual(now, { additions: [], reports: ['001-acme-2026-01-31.md'], quarantine: ['1-rerun-001-1.tsv'] });
    });
  }
});

test('an unreadable default tracker is ignored when another one is set', { skip: noModes }, () => {
  rerun('failed', { leftovers: [], report: true, linked: 'private/applications.md', entry: '', unreadable: 'data' }, (now) => {
    assert.deepEqual(now, { additions: [], reports: [], quarantine: ['1-rerun-001-001-acme-2026-01-31.md'] });
  });
});

test('a file already in quarantine is not replaced', () => {
  rerun('failed', { leftovers: ['1'], report: false, aside: ['1-rerun-001-1.tsv'] }, (now, read) => {
    assert.deepEqual(now.quarantine, ['1-rerun-001-1.tsv', '1-rerun-001-2-1.tsv']);
    assert.equal(read('1-rerun-001-1.tsv'), 'an earlier attempt\n');
    assert.equal(read('1-rerun-001-2-1.tsv'), 'row\n');
  });
});

test('a report number another offer also holds keeps its report', () => {
  // batch-state.tsv from a runner that reused the number of a failed offer.
  const others = [row('2', 'completed').replace('\t002\t', '\t001\t')];
  rerun('failed', { leftovers: ['1'], report: true, others }, (now) => {
    assert.deepEqual(now, { additions: [], reports: ['001-acme-2026-01-31.md'], quarantine: ['1-rerun-001-1.tsv'] });
  });
});

test("a report number held only by another offer's later state row keeps its report", () => {
  const others = [row('2', 'skipped'), row('2', 'skipped').replace('\t002\t', '\t001\t')];
  rerun('failed', { leftovers: ['1'], report: true, others }, (now) => {
    assert.deepEqual(now, { additions: [], reports: ['001-acme-2026-01-31.md'], quarantine: ['1-rerun-001-1.tsv'] });
  });
});

test("an offer's own duplicate rows do not count as sharing its report number", () => {
  rerun('failed', { leftovers: ['1'], report: true, others: [row('1', 'failed')] }, (now) => {
    assert.deepEqual(now, { additions: [], reports: [], quarantine: ['1-rerun-001-001-acme-2026-01-31.md', '1-rerun-001-1.tsv'] });
  });
});
