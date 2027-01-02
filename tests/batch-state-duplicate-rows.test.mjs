// A batch-state.tsv with two rows for one offer, a retry count that is not a
// number, or a line that is not an offer. get_status and get_retries printed one
// line per matching row, so the two-line answer equalled no status and a finished
// offer was evaluated again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n';
const row = (id, status, retries) => `${id}\thttp://localhost/jobs/${id}\t${status}\t2026-09-01T00:00:00Z\t2026-09-01T00:01:00Z\t-\t-\t-\t${retries}\n`;

function run(t, state, args, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'batch-state-rows-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const batch = join(root, 'batch');
  const bin = join(root, 'bin');
  mkdirSync(batch);
  mkdirSync(bin);
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  // The runner asks lib/ for the worker command once main has #9221.
  mkdirSync(join(root, 'lib'));
  for (const name of ['headless-launch.mjs', 'is-main-module.mjs']) {
    if (existsSync(join(ROOT, 'lib', name))) copyFileSync(join(ROOT, 'lib', name), join(root, 'lib', name));
  }
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  // localhost is refused by the JD prefetch guard before curl connects.
  writeFileSync(join(batch, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\tfirst\n');
  writeFileSync(join(batch, 'batch-state.tsv'), HEADER + state);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(batch, name, '..'), { recursive: true });
    writeFileSync(join(batch, name), text);
  }
  writeFileSync(join(root, 'reserve-report-num.mjs'), "console.log('001');\n");
  for (const name of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) {
    writeFileSync(join(root, name), '// stub: the merge steps are not under test\n');
  }
  // A worker that dies without a byte of output, so the offer ends as failed.
  writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
  const result = spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model', ...args], {
    encoding: 'utf8', timeout: 120000, env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, describeSpawn(result, '\n'));
  return {
    root,
    out: `${result.stdout}${result.stderr}`,
    rows: readFileSync(join(batch, 'batch-state.tsv'), 'utf8').split('\n').slice(1, -1),
  };
}

test('an offer recorded twice as completed is not evaluated again', (t) => {
  const { out } = run(t, row(1, 'completed', 0) + row(1, 'completed', 0), ['--dry-run']);
  assert.match(out, /No offers to process/);
});

test('an offer recorded twice as failed keeps its retry limit', (t) => {
  const { out } = run(t, row(1, 'failed', 2) + row(1, 'failed', 2), ['--dry-run', '--retry-failed']);
  assert.match(out, /SKIP #1: max retries reached \(2 used/);
});

test('a retry count that is not a number is reported and read as 0', (t) => {
  const { out, rows } = run(t, row(1, 'failed', 'worker died'), ['--retry-failed']);
  assert.match(out, /WARN: .*offer id=1 .*retry count/);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0].split('\t')[8], '1', JSON.stringify(rows));
});

test('a retry count with a leading zero is a decimal number', (t) => {
  const { out } = run(t, row(1, 'failed', '08'), ['--dry-run', '--retry-failed']);
  assert.match(out, /SKIP #1: max retries reached \(8 used/);
});

test('a state update leaves one row per offer and drops lines that are not offers', (t) => {
  const junk = '\n    at Object.run (worker.js:1)\n';
  const { out, rows } = run(t, `${row(1, 'failed', 0)}${row(1, 'failed', 0)}${junk}${row(7, 'completed', '')}`, ['--retry-failed']);
  assert.deepEqual(rows.map((r) => [r.split('\t')[0], r.split('\t')[2]]), [['1', 'failed'], ['7', 'completed']], JSON.stringify(rows));
  assert.match(out, /WARN: dropped a batch-state\.tsv line that is not an offer/);
});

test('a finished or held row wins over an earlier failed row for the same offer', (t) => {
  for (const status of ['completed', 'needs_confirmation']) {
    const { out } = run(t, row(1, 'failed', 0) + row(1, status, 0), ['--dry-run', '--retry-failed']);
    assert.match(out, /No offers to process/, status);
  }
});

test('a finished offer with a leftover processing row does not block merging waiting results', (t) => {
  const { out } = run(t, row(1, 'completed', 0) + row(1, 'processing', 0), [], { 'tracker-additions/1.tsv': 'x\n' });
  assert.match(out, /Merging results that an earlier run left/);
});

test('the summary counts an offer recorded twice once', (t) => {
  const { out } = run(t, row(1, 'completed', 0) + row(1, 'completed', 0), []);
  assert.match(out, /Total: 1 \| Completed: 1 /);
});

test('the status table lists an offer recorded twice once', (t) => {
  const { out } = run(t, row(1, 'completed', 0) + row(1, 'completed', 0), ['--status']);
  assert.equal(out.split('\n').filter((l) => /^1\s+\| completed/.test(l)).length, 1, out);
});

test('ids written 1 and 01 are looked up as two offers', (t) => {
  const { out } = run(t, row(1, 'completed', 0) + row('01', 'failed', 2), ['--dry-run']);
  assert.match(out, /No offers to process/);
});

test('a retry of an offer recorded twice moves the earlier attempt aside', (t) => {
  const failed = row(1, 'failed', 0).replace(/\t-\t-\t-\t0\n$/, '\t005\t-\t-\t0\n');
  const { root } = run(t, failed + failed, ['--retry-failed'], {
    '../reports/005-acme-2026-09-01.md': '# old attempt\n',
    'tracker-additions/005-acme.tsv': 'x\n',
  });
  assert.equal(existsSync(join(root, 'reports', '005-acme-2026-09-01.md')), false);
  assert.equal(existsSync(join(root, 'batch', 'tracker-additions', '005-acme.tsv')), false);
});

const numbered = (status, num) => row(1, status, 0).replace(/\t-\t-\t-\t0\n$/, `\t${num}\t-\t-\t0\n`);
const record = (status, num) => numbered(status, num).replace('\t-\t-\t0\n', '\t4.0\t-\t0\n');

test('a recovery record of a newer report number is merged over an older finished row', (t) => {
  for (const unfinished of ['processing', 'rate_limited']) {
    const { rows } = run(t, numbered('completed', '005') + numbered(unfinished, '006'), [],
      { 'batch-state-recovery.d/rec-test01': record('completed', '006') });
    assert.deepEqual(rows.map((r) => [r.split('\t')[2], r.split('\t')[5]]), [['completed', '006']], unfinished);
  }
});

for (const status of ['failed', 'rate_limited', 'processing']) {
  test(`a ${status} recovery record of a newer report number keeps the finished row`, (t) => {
    const { rows, out } = run(t, numbered('completed', '005'), ['--retry-failed'],
      { 'batch-state-recovery.d/rec-test01': record(status, '006') });
    assert.match(out, /Superseded: offer id=1/);
    assert.deepEqual(rows.map((r) => r.split('\t')).map((c) => [c[2], c[5]]), [['completed', '005']]);
  });
}

test('a recovery record of an older report number does not replace a finished row', (t) => {
  const { rows, out } = run(t, numbered('completed', '006'), [], { 'batch-state-recovery.d/rec-test01': record('failed', '005') });
  assert.match(out, /Superseded: offer id=1/);
  assert.equal(rows[0].split('\t')[5], '006', JSON.stringify(rows));
});

test('waiting results of an unfinished row with another report number are not merged', (t) => {
  for (const unfinished of ['processing', 'rate_limited']) {
    const { out } = run(t, numbered('completed', '005') + numbered(unfinished, '006'), ['--retry-failed'],
      { 'tracker-additions/1.tsv': 'x\n' });
    assert.doesNotMatch(out, /Merging results that an earlier run left/, unfinished);
    assert.match(out, /offer #1 has an unfinished row for report 006/, unfinished);
  }
});

test('what an unfinished row with another report number left is set aside at startup', (t) => {
  const { root } = run(t, numbered('completed', '005') + numbered('processing', '006'), ['--retry-failed'],
    { 'tracker-additions/006-x.tsv': 'x\n' });
  assert.equal(existsSync(join(root, 'batch', 'tracker-additions', '006-x.tsv')), false);
  assert.equal(existsSync(join(root, 'batch', 'logs', 'quarantine', '1-cut-off-006-006-x.tsv')), true);
});

test('an unfinished row does not set aside the report of a finished row with the same number', (t) => {
  for (const unfinished of ['processing', 'rate_limited']) {
    const { root } = run(t, numbered('completed', '005') + numbered(unfinished, '005'), ['--retry-failed'], {
      '../reports/005-acme-2026-09-01.md': '# finished report\n',
      'tracker-additions/005-acme.tsv': 'x\n',
    });
    assert.equal(existsSync(join(root, 'reports', '005-acme-2026-09-01.md')), true, unfinished);
    assert.equal(existsSync(join(root, 'batch', 'tracker-additions', '005-acme.tsv')), true, unfinished);
  }
});

test('a retry of an offer with two failed report numbers moves both attempts aside', (t) => {
  const failed = (num) => row(1, 'failed', 0).replace(/\t-\t-\t-\t0\n$/, `\t${num}\t-\t-\t0\n`);
  const { root } = run(t, failed('005') + failed('006'), ['--retry-failed'], {
    'tracker-additions/005-acme.tsv': 'x\n',
    'tracker-additions/006-acme.tsv': 'x\n',
  });
  assert.equal(existsSync(join(root, 'batch', 'tracker-additions', '005-acme.tsv')), false);
  assert.equal(existsSync(join(root, 'batch', 'tracker-additions', '006-acme.tsv')), false);
});
