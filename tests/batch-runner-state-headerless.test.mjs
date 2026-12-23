import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

// A state file that lost its header row made update_state_unlocked copy the
// first data row as the header and then write that row again on every update,
// so one offer's row piled up and the web read no skip from the file.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'batch-state-empty-'));
  const batch = join(root, 'batch');
  const bin = join(root, 'bin');
  mkdirSync(batch);
  mkdirSync(bin);
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  // localhost is refused by the JD prefetch guard before curl connects.
  writeFileSync(join(batch, 'batch-input.tsv'),
    'id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\tfirst\n2\thttp://localhost/jobs/2\ttest\tsecond\n');
  writeFileSync(join(root, 'reserve-report-num.mjs'), [
    "import fs from 'node:fs';",
    "const f = new URL('./.counter', import.meta.url);",
    "let n = 0; try { n = Number(fs.readFileSync(f, 'utf8')); } catch {}",
    'n += 1; fs.writeFileSync(f, String(n));',
    "console.log(String(n).padStart(3, '0'));",
    '',
  ].join('\n'));
  for (const name of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) {
    writeFileSync(join(root, name), '// stub: the merge steps are not under test\n');
  }
  // A worker that dies without a byte of output.
  writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
  return {
    root, batch,
    run: (args) => spawnSync(getBash(), [join(batch, 'batch-runner.sh'), ...args], {
      encoding: 'utf8', timeout: 120000,
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
    }),
  };
}

test('a batch state file with no header row gets its header back before any update', () => {
  const f = fixture();
  try {
    writeFileSync(join(f.batch, 'batch-state.tsv'),
      '9\thttp://localhost/jobs/9\tskipped\t2026-12-02T12:00:00Z\t2026-12-02T12:01:00Z\t005\t-\tdealbreaker: "travel > 25%"\t0\n');
    const result = f.run(['--model', 'test-model']);
    assert.ifError(result.error);
    // The stub worker exits 1 on purpose, so this run is a hard failure and
    // the runner reports that in its status. What this test is about is the
    // header repair below.
    assert.equal(result.status, 1, describeSpawn(result, `\n`));
    const lines = readFileSync(join(f.batch, 'batch-state.tsv'), 'utf8').split('\n').filter(Boolean);
    const context = ` | batch-state.tsv=${JSON.stringify(lines)}`;
    assert.equal(lines[0].split('\t')[0], 'id', `header row missing${context}`);
    assert.equal(lines.filter((l) => l.startsWith('9\t')).length, 1, `row 9 repeated${context}`);
    assert.match(lines.find((l) => l.startsWith('9\t')), /skipped\t.*dealbreaker: "travel > 25%"\t0$/, context);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a dry run leaves a headerless batch state file untouched', () => {
  const f = fixture();
  try {
    const row = '9\thttp://localhost/jobs/9\tskipped\t2026-12-02T12:00:00Z\t2026-12-02T12:01:00Z\t005\t-\tdealbreaker: "travel > 25%"\t0\n';
    writeFileSync(join(f.batch, 'batch-state.tsv'), row);
    const result = f.run(['--dry-run', '--model', 'test-model']);
    assert.ifError(result.error);
    assert.equal(result.status, 0, describeSpawn(result, `\n`));
    assert.equal(readFileSync(join(f.batch, 'batch-state.tsv'), 'utf8'), row, describeSpawn(result, `\n`));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a failed header repair stops the run instead of continuing with a headerless file', { skip: process.platform === 'win32' }, () => {
  const f = fixture();
  try {
    const row = '9\thttp://localhost/jobs/9\tskipped\t2026-12-02T12:00:00Z\t2026-12-02T12:01:00Z\t005\t-\tdealbreaker: "travel > 25%"\t0\n';
    writeFileSync(join(f.batch, 'batch-state.tsv'), row);
    // The repair copies the state file behind a new header; make that write fail, as a full disk would.
    writeFileSync(join(f.root, 'bin', 'cat'), '#!/usr/bin/env bash\ncase "$*" in *batch-state.tsv) exit 1 ;; esac\nexec /bin/cat "$@"\n', { mode: 0o755 });
    const result = f.run(['--model', 'test-model']);
    assert.ifError(result.error);
    assert.ok(Number.isInteger(result.status) && result.status !== 0, describeSpawn(result, `\n`));
    assert.equal(readFileSync(join(f.batch, 'batch-state.tsv'), 'utf8'), row);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a failed header write stops the run even when copying the rows succeeds', { skip: process.platform === 'win32' }, () => {
  const f = fixture();
  try {
    const row = '9\thttp://localhost/jobs/9\tskipped\t2026-12-02T12:00:00Z\t2026-12-02T12:01:00Z\t005\t-\tdealbreaker: "travel > 25%"\t0\n';
    writeFileSync(join(f.batch, 'batch-state.tsv'), row);
    const result = spawnSync(getBash(), [join(f.batch, 'batch-runner.sh'), '--model', 'test-model'], {
      encoding: 'utf8', timeout: 120000,
      env: {
        ...process.env, PATH: join(f.root, 'bin') + delimiter + process.env.PATH,
        // Fail only the header line, as a full disk would, and let the copy of the rows work.
        'BASH_FUNC_printf%%': '() { if [[ "$1" == id* ]]; then return 1; fi; builtin printf "$@"; }',
      },
    });
    assert.ifError(result.error);
    assert.ok(Number.isInteger(result.status) && result.status !== 0, describeSpawn(result, `\n`));
    assert.equal(readFileSync(join(f.batch, 'batch-state.tsv'), 'utf8'), row);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
