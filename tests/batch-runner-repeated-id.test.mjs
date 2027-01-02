// The offer state is stored per id, so two input rows with one id launched two
// workers for it and the second one replaced the first one's result.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync, installHeadlessLaunch } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

function dryRun(rows, args = []) {
  const root = mkdtempSync(join(tmpdir(), 'batch-repeated-id-'));
  try {
    const batch = join(root, 'batch');
    const bin = join(root, 'bin');
    mkdirSync(batch);
    mkdirSync(bin);
    copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
    installHeadlessLaunch(root);
    writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
    writeFileSync(join(batch, 'batch-input.tsv'), ['id\turl\tsource\tnotes', ...rows].join('\n') + '\n');
    writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\nexit 99\n', { mode: 0o755 });
    const result = spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--dry-run', '--model', 'test-model', ...args], {
      encoding: 'utf8', timeout: 10000,
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, describeSpawn(result));
    return result.stdout;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('a row listed twice is queued once and does not use up the limit', () => {
  const rows = ['1\thttps://example.com/1\ttest\t', '1\thttps://example.com/1\ttest\t', '11\thttps://example.com/11\ttest\t'];
  for (const args of [[], ['--limit', '2']]) {
    const stdout = dryRun(rows, args);
    assert.match(stdout, /Would process 2 offers/);
    assert.equal(stdout.match(/^  #1: /gm)?.length, 1);
    assert.match(stdout, /^  #11: /m);
  }
});

test('another posting under a used id is named instead of evaluated over the first one', () => {
  const stdout = dryRun(['1\thttps://example.com/1\ttest\t', '1\thttps://example.com/2\ttest\t']);
  assert.match(stdout, /Would process 1 offers/);
  assert.match(stdout, /^  #1: https:\/\/example\.com\/1 /m);
  assert.match(stdout, /^SKIP #1: .*https:\/\/example\.com\/2/m);
});