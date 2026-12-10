import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

test('headerless batch state is repaired instead of duplicating its first row', { skip: !getBash() }, () => {
  const root = mkdtempSync(join(tmpdir(), 'batch-state-headerless-'));
  const batch = join(root, 'batch');
  const bin = join(root, 'bin');
  mkdirSync(batch);
  mkdirSync(bin);
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  writeFileSync(join(batch, 'batch-input.tsv'),
    'id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\tfirst\n2\thttp://localhost/jobs/2\ttest\tsecond\n');
  writeFileSync(join(batch, 'batch-state.tsv'),
    '1\thttp://localhost/jobs/1\tfailed\t2026-01-01T00:00:00Z\t-\t-\t-\tprior failure\t0\n');
  writeFileSync(join(root, 'reserve-report-num.mjs'), "console.log('001');\n");
  for (const name of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) {
    writeFileSync(join(root, name), '// test stub\n');
  }
  writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });

  try {
    const result = spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model'], {
      encoding: 'utf8', timeout: 120000,
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, describeSpawn(result, 'batch-runner.sh'));

    const lines = readFileSync(join(batch, 'batch-state.tsv'), 'utf8').trimEnd().split('\n');
    assert.deepEqual({ header: lines[0], ids: lines.slice(1).map((line) => line.split('\t')[0]) }, {
      header: 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries',
      ids: ['1', '2'],
    }, `batch-state.tsv=${JSON.stringify(lines)} | runner=${JSON.stringify(result.stdout)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
