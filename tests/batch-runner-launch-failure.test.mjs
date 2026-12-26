// tests/batch-runner-launch-failure.test.mjs — when lib/headless-launch.mjs
// cannot build a worker's command mid-run (an update or rollback replaced it,
// or node died while printing), batch-runner.sh runs no worker and does not
// spend the offer's retry budget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';

/** Run one offer with a launch module whose `argv` command is `argvBody`. */
function runWith(argvBody) {
  const root = mkdtempSync(join(tmpdir(), 'batch-launch-failure-'));
  try {
    for (const dir of ['batch', 'bin', 'lib', 'reports', 'data']) mkdirSync(join(root, dir));
    const batch = join(root, 'batch');
    copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
    writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
    writeFileSync(join(batch, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\tfirst\n');
    writeFileSync(join(root, 'lib', 'headless-launch.mjs'),
      `if (process.argv[2] === 'info') process.stdout.write('claude\\tsystem-prompt-file\\n');\nelse { ${argvBody} }\n`);
    writeFileSync(join(root, 'reserve-report-num.mjs'), "if (!process.argv.includes('--release')) console.log('001');\n");
    for (const name of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) writeFileSync(join(root, name), '');
    const launched = join(root, 'launched');
    writeFileSync(join(root, 'bin', 'claude'), '#!/usr/bin/env bash\n: > "$LAUNCHED"\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(root, 'bin', 'curl'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
    const r = spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model'], {
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...process.env,
        PATH: join(root, 'bin') + delimiter + process.env.PATH,
        LAUNCHED: launched.replace(/\\/g, '/'),
        CAREER_OPS_ROOT: root,
        CAREER_OPS_DATA_DIR: root,
      },
    });
    const row = readFileSync(join(batch, 'batch-state.tsv'), 'utf8').split('\n').find((line) => line.startsWith('1\t'))?.split('\t');
    return { launched: existsSync(launched), status: row?.[2], retries: row?.[8], out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const skip = !getBash() && 'bash is required';

test('no command: no worker runs and the retry budget is kept', { skip }, () => {
  const { launched, status, retries, out } = runWith('process.exitCode = 1;');
  assert.equal(launched, false, out);
  assert.equal(status, 'failed', out);
  assert.equal(retries, '0', out);
});

test('a command cut short by a failed launcher never runs', { skip }, () => {
  const { launched, status, retries, out } = runWith("process.stdout.write('claude\\0-p\\0'); process.exitCode = 1;");
  assert.equal(launched, false, out);
  assert.equal(status, 'failed', out);
  assert.equal(retries, '0', out);
});

test('a complete command runs, and its failure spends a retry', { skip }, () => {
  const { launched, status, retries, out } = runWith("process.stdout.write('claude\\0-p\\0');");
  assert.equal(launched, true, out);
  assert.equal(status, 'failed', out);
  assert.equal(retries, '1', out);
});
