import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join, win32 } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, installHeadlessLaunch, rmSync } from './helpers.mjs';

// reserve-report-num.mjs and merge-tracker.mjs read the file
// CAREER_OPS_BATCH_STATE names. The runner wrote its state beside the script but
// named <project>/batch/batch-state.tsv, so a copy of the runner outside
// <project>/batch/ left both scripts reading a file that does not exist.
test('CAREER_OPS_BATCH_STATE names the state file the runner writes', () => {
  const root = mkdtempSync(join(tmpdir(), 'batch-state-copy-'));
  try {
    const runner = join(root, 'runner');
    mkdirSync(runner);
    copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(runner, 'batch-runner.sh'));
    copyFileSync(join(ROOT, 'path-resolver.mjs'), join(root, 'path-resolver.mjs'));
    installHeadlessLaunch(root);
    writeFileSync(join(runner, 'batch-prompt.md'), 'Test prompt');
    writeFileSync(join(runner, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\tfirst\n');
    const envDump = join(root, 'reserve-env');
    writeFileSync(join(root, 'reserve-report-num.mjs'),
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(envDump)}, process.env.CAREER_OPS_BATCH_STATE ?? '');\n`
      + 'process.exitCode = 1;\n');
    for (const name of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) {
      writeFileSync(join(root, name), '// stub: the merge steps are not under test\n');
    }
    // The runner exits before the allocator when no claude CLI is on PATH, as on CI hosts.
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
    const env = { ...process.env, PATH: bin + delimiter + process.env.PATH, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: root };
    spawnSync(getBash(), [join(runner, 'batch-runner.sh'), '--model', 'test-model'], { encoding: 'utf8', timeout: 60000, env });
    assert.ok(existsSync(envDump), 'the allocator was never reached');
    // Git Bash on Windows exports C:/... with forward slashes; join() gives
    // backslashes. win32.normalize folds both spellings on every platform.
    const named = win32.normalize(readFileSync(envDump, 'utf8'));
    assert.equal(named, win32.normalize(join(runner, 'batch-state.tsv')));
    // Inverse case: the checkout's batch path, which the runner never writes, is rejected.
    assert.notEqual(named, win32.normalize(join(root, 'batch', 'batch-state.tsv')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
