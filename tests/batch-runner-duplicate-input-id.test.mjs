// tests/batch-runner-duplicate-input-id.test.mjs — one evaluation per offer.
//
// batch-input.tsv can name the same offer twice: sync-batch-input.mjs keeps the
// row it already wrote, a hand edit copies a line, and 01 and 1 are one offer
// number. Read as two offers, the second copy started a second paid evaluation
// of one posting and wrote over the first copy's state row, orphaning the report
// number it had reserved.
//
// The claim a run makes before it starts an offer is the one place that knows
// whether that offer already ran, so it refuses a second claim: a finished
// offer, or one already running in this run.
//
// Run:  node --test tests/batch-runner-duplicate-input-id.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, ownRootEnv, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const STATE_HEADER = 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n';
const url = (name) => `https://jobs.example.com/roles/${name}`;
// One input row: id, link, source, notes.
const row = (id, name) => `${id}\t${url(name)}\ttest\t-`;
const input = (...rows) => `id\turl\tsource\tnotes\n${rows.join('\n')}\n`;

function fixture(rows, { state = '', workerFails = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'batch-dup-id-'));
  const file = (name) => join(root, name);
  for (const dir of ['batch', 'bin', 'data', 'reports']) mkdirSync(file(dir));
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), file('batch/batch-runner.sh'));
  writeFileSync(file('batch/batch-prompt.md'), 'Test prompt');
  writeFileSync(file('batch/batch-input.tsv'), rows);
  if (state) writeFileSync(file('batch/batch-state.tsv'), STATE_HEADER + state);
  writeFileSync(file('reserve-report-num.mjs'), [
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "if (!process.argv.includes('--release')) {",
    "  const n = (existsSync('counter.txt') ? Number(readFileSync('counter.txt', 'utf8')) : 0) + 1;",
    "  writeFileSync('counter.txt', String(n));",
    "  console.log(String(n).padStart(3, '0'));",
    '}',
    '',
  ].join('\n'));
  for (const name of ['merge-tracker', 'reconcile-pipeline', 'verify-pipeline']) writeFileSync(file(`${name}.mjs`), '');
  writeFileSync(file('bin/curl'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
  // The stand-in worker logs the offer it was given, writes its report and
  // reports a completed offer, the way a real worker does.
  writeFileSync(file('bin/claude'), [
    '#!/usr/bin/env bash',
    'all="$*"',
    'id=$(grep -oE "Batch ID: [0-9]+" <<< "$all" | head -1 | grep -oE "[0-9]+")',
    'num=$(grep -oE "Report number: [0-9]+" <<< "$all" | head -1 | grep -oE "[0-9]+")',
    'name=$(grep -oE "jobs\\.example\\.com/roles/[a-z]+" <<< "$all" | head -1)',
    'echo "$id ${name##*/}" >> workers.log',
    workerFails ? 'echo "Login expired" >&2; exit 1' : 'echo "# Fictional report" > "reports/$num-acme-2026-01-31.md"',
    workerFails ? 'exit 1' : 'printf \'{"status":"completed","id":"%s","report_num":"%s","company":"Acme","role":"Engineer","score":4.2,"error":null}\\n\' "$id" "$num"',
    '',
  ].join('\n'), { mode: 0o755 });
  return {
    root,
    run(...args) {
      const r = spawnSync(getBash(), [file('batch/batch-runner.sh'), '--model', 'test-model', '--worker-timeout', '0', '--parallel', '1', ...args], {
        cwd: root, encoding: 'utf8', timeout: 90_000,
        env: ownRootEnv({ PATH: file('bin') + delimiter + process.env.PATH, CAREER_OPS_TRACKER: '', CAREER_OPS_PROFILE: '', CAREER_OPS_BATCH_STATE: '', CAREER_OPS_BLOCKLIST: '', CAREER_OPS_BLACKLIST: '' }),
      });
      assert.ifError(r.error);
      assert.equal(r.status, 0, describeSpawn(r));
      return r;
    },
    workers: () => (existsSync(file('workers.log')) ? readFileSync(file('workers.log'), 'utf8').trim().split('\n') : []),
    state: () => readFileSync(file('batch/batch-state.tsv'), 'utf8').trim().split('\n').slice(1)
      .map((line) => line.split('\t')).map(([id, link, status, , , report]) => ({ id, link, status, report })),
    reports: () => (existsSync(file('counter.txt')) ? Number(readFileSync(file('counter.txt'), 'utf8')) : 0),
    reportFiles: () => (existsSync(file('reports')) ? readdirSync(file('reports')).filter((n) => !n.endsWith('-RESERVED.md')) : []),
  };
}

function withFixture(rows, options, check) {
  const f = fixture(rows, options);
  try {
    check(f);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
}

for (const parallel of [1, 2]) {
  test(`an offer listed twice is evaluated once (--parallel ${parallel})`, () => {
    withFixture(input(row(1, 'a'), row(1, 'a')), {}, (f) => {
      f.run('--parallel', String(parallel));
      assert.deepEqual(f.workers(), ['1 a'], 'one worker, one evaluation');
      assert.deepEqual(f.state(), [{ id: '1', link: url('a'), status: 'completed', report: '001' }]);
      assert.equal(f.reports(), 1, 'one report number reserved');
    });
  });
}

test('a leading zero on a repeated offer number is the same offer', () => {
  withFixture(input(row(1, 'a'), row('01', 'a')), {}, (f) => {
    f.run();
    assert.deepEqual(f.workers(), ['1 a']);
    assert.deepEqual(f.state().map((s) => s.id), ['1']);
    assert.equal(f.reports(), 1);
  });
});

test('the second copy says why it did not run', () => {
  withFixture(input(row(1, 'a'), row(1, 'a')), {}, (f) => {
    const { stdout } = f.run();
    assert.match(stdout, /SKIP #1: repeated id in batch-input\.tsv \(first row for this id runs\)/);
  });
});

test('an attempt a stopped run left at processing still runs', () => {
  // A claim made by an earlier run is a crashed attempt: it must run again.
  withFixture(input(row(1, 'a')), { state: `1\t${url('a')}\tprocessing\t2026-01-01T00:00:00Z\t-\t-\t-\t-\t0\n` }, (f) => {
    f.run();
    assert.deepEqual(f.workers(), ['1 a']);
    assert.equal(f.state()[0].status, 'completed');
  });
});

test('two different offers are still two evaluations', () => {
  withFixture(input(row(1, 'a'), row(2, 'b')), {}, (f) => {
    f.run();
    assert.deepEqual(f.workers(), ['1 a', '2 b']);
    assert.deepEqual(f.state().map((s) => s.status), ['completed', 'completed']);
    assert.equal(f.reports(), 2);
  });
});

test('a refused duplicate leaves the first copy report where the merge reads it', () => {
  withFixture(input(row(1, 'a'), row(1, 'a')), {}, (f) => {
    f.run();
    assert.deepEqual(f.reportFiles(), ['001-acme-2026-01-31.md'], 'the report is still in reports/, not moved aside');
  });
});

test('a duplicate does not start a second worker after the first copy failed', () => {
  withFixture(input(row(1, 'a'), row(1, 'a')), { workerFails: true }, (f) => {
    f.run('--max-retries', '0');
    assert.deepEqual(f.workers(), ['1 a'], 'one worker, one paid evaluation');
    assert.equal(f.reports(), 1, 'one report number reserved');
  });
});

test('a duplicate does not take a --limit slot from a real offer', () => {
  withFixture(input(row(1, 'a'), row(1, 'a'), row(2, 'b')), {}, (f) => {
    const { stdout } = f.run('--limit', '2');
    assert.deepEqual(f.workers(), ['1 a', '2 b'], 'both real offers run inside the limit');
    assert.match(stdout, /Pending: 2 offers/);
  });
});

test('distinct ids keep their order and count', () => {
  withFixture(input(row(3, 'c'), row(1, 'a'), row(3, 'c')), {}, (f) => {
    const { stdout } = f.run('--dry-run');
    const order = [...stdout.matchAll(/#(\d+): https:/g)].map((m) => m[1]);
    assert.deepEqual(order, ['3', '1'], 'the first row for each id is kept in file order');
    assert.match(stdout, /Would process 2 offers/);
  });
});
test('a number repeated three times prints one notice, not two', () => {
  withFixture(input(row(1, 'a'), row(1, 'a'), row(1, 'a')), {}, (f) => {
    const { stdout } = f.run();
    assert.equal((stdout.match(/SKIP #1: repeated id/g) || []).length, 1);
    assert.deepEqual(f.workers(), ['1 a']);
  });
});

test('--start-from compares the number as decimal, not octal', () => {
  // 010 is offer ten. Bash arithmetic reads a leading zero as octal (8), which
  // would drop it under --start-from 9 and then skip its twin as a duplicate,
  // leaving nothing to run (CodeRabbit, #10391).
  withFixture(input(row('010', 'a'), row(10, 'a'), row(11, 'b')), {}, (f) => {
    f.run('--start-from', '9');
    assert.deepEqual(f.workers(), ['010 a', '11 b'], 'offer ten runs once, from the first row that names it');
  });
});
