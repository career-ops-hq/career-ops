import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

// A worker CLI that fails without writing a byte leaves the state row's `error`
// cell empty (see batch-runner-state-empty-cell.test.mjs). The status table
// read rows with `IFS=$'\t' read`: tab is IFS whitespace, so the two tabs
// around that empty cell collapsed into one and every later column shifted
// left, printing the retry count as the offer's error.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'batch-status-empty-'));
  const batch = join(root, 'batch');
  mkdirSync(batch);
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  writeFileSync(join(batch, 'batch-state.tsv'), [
    'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries',
    '1\thttp://localhost/jobs/1\tfailed\t2027-01-01T00:00:00Z\t2027-01-01T00:00:01Z\t001\t-\t\t1',
    '',
  ].join('\n'));
  return {
    root, batch,
    run: (args) => spawnSync(getBash(), [join(batch, 'batch-runner.sh'), ...args], {
      encoding: 'utf8', timeout: 60000,
    }),
  };
}

test('--status does not shift later columns over an empty error cell', () => {
  const f = fixture();
  try {
    const result = f.run(['--status']);
    assert.ifError(result.error);
    assert.equal(result.status, 0, describeSpawn(result));
    const row = result.stdout.split('\n').find((line) => line.startsWith('1 '));
    assert.ok(row, `no row for offer 1 in:\n${result.stdout}`);
    const cells = row.split('|').map((cell) => cell.trim());
    assert.equal(cells[1], 'failed', row);
    assert.equal(cells[2], '001', row);
    assert.equal(cells[3], '-', row);
    assert.equal(cells[4], 'http://localhost/jobs/1', `retry count printed as the error: ${row}`);
    assert.doesNotMatch(result.stdout, /Error: 1/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
