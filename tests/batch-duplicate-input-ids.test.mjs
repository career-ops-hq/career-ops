// A repeated id in batch-input.tsv is one offer written twice (#10324). The
// queue used to schedule it twice: both workers saw the row as `pending`, both
// reserved a report number, and the completion that landed second overwrote the
// first. The runner now keeps the first row for an id and skips the rest, before
// --limit is counted, so a duplicate cannot take a slot from a real offer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const SYSTEM_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter);

function fixture(rows) {
  const root = mkdtempSync(join(tmpdir(), 'batch-dup-ids-'));
  const batch = join(root, 'batch');
  mkdirSync(batch);
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  writeFileSync(join(batch, 'batch-input.tsv'), `id\turl\tsource\tnotes\n${rows.join('')}`);
  const run = (args) => spawnSync(getBash(), [join(batch, 'batch-runner.sh'), ...args], {
    encoding: 'utf8', timeout: 10000,
    env: { ...process.env, PATH: SYSTEM_PATH },
  });
  return { root, run };
}

function cliOnSystemPath(name) {
  return spawnSync(getBash(), ['-c', `command -v ${name}`], { env: { ...process.env, PATH: SYSTEM_PATH } }).status === 0;
}

const skip = cliOnSystemPath('claude') && 'claude is installed in a system directory';

test('a repeated id is scheduled once, not twice', { skip }, () => {
  const f = fixture([
    '1\thttps://example.com/1\ttest\tfirst\n',
    '1\thttps://example.com/1\ttest\tfirst again\n',
    '2\thttps://example.com/2\ttest\tsecond\n',
  ]);
  try {
    const result = f.run(['--dry-run', '--model', 'test-model']);
    assert.ifError(result.error);
    assert.equal(result.status, 0, describeSpawn(result));
    assert.equal((result.stdout.match(/#1: https:\/\/example\.com\/1/g) || []).length, 1, 'the repeated id is listed once');
    assert.equal((result.stdout.match(/#2: https:\/\/example\.com\/2/g) || []).length, 1, 'the other offer is still listed');
    assert.match(result.stdout, /SKIP #1: repeated id in batch-input\.tsv/);
    assert.match(result.stdout, /Would process 2 offers/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a duplicate does not take a --limit slot from a real offer', { skip }, () => {
  const f = fixture([
    '1\thttps://example.com/1\ttest\tfirst\n',
    '1\thttps://example.com/1\ttest\tfirst again\n',
    '2\thttps://example.com/2\ttest\tsecond\n',
  ]);
  try {
    const result = f.run(['--dry-run', '--model', 'test-model', '--limit', '2']);
    assert.ifError(result.error);
    assert.equal(result.status, 0, describeSpawn(result));
    assert.match(result.stdout, /#1: https:\/\/example\.com\/1/);
    assert.match(result.stdout, /#2: https:\/\/example\.com\/2/);
    assert.match(result.stdout, /Would process 2 offers/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('distinct ids keep their order and count', { skip }, () => {
  const f = fixture([
    '3\thttps://example.com/3\ttest\tthird\n',
    '1\thttps://example.com/1\ttest\tfirst\n',
    '3\thttps://example.com/3\ttest\tthird again\n',
  ]);
  try {
    const result = f.run(['--dry-run', '--model', 'test-model']);
    assert.ifError(result.error);
    assert.equal(result.status, 0, describeSpawn(result));
    const order = [...result.stdout.matchAll(/#(\d+): https:/g)].map((m) => m[1]);
    assert.deepEqual(order, ['3', '1'], 'the first row for each id is kept in file order');
    assert.match(result.stdout, /Would process 2 offers/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
