// --prune adds rows from the pipeline text it reads under the lock, so a URL
// that left Pending while the sync waited for the lock is not queued.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, pass, fail } from './helpers.mjs';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-prune-race-')));
try {
  mkdirSync(join(root, 'batch'));
  const input = join(root, 'batch', 'batch-input.tsv');
  const state = join(root, 'batch-state.tsv');
  const pipeline = join(root, 'pipeline.md');
  writeFileSync(input, 'id\turl\tsource\tnotes\n1\thttps://example.com/a\tmanual\t\n');
  writeFileSync(state, 'id\turl\tstatus\n');
  writeFileSync(pipeline, '## Pending\n- [ ] https://example.com/a | Fictional | A\n- [ ] https://example.com/b | Fictional | B\n');
  // The first read of the input file happens under the lock: that is where
  // another process would have changed pipeline.md during the wait.
  const hook = join(root, 'leave-pending.mjs');
  writeFileSync(hook, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const read = fs.readFileSync;
let done = false;
fs.readFileSync = (file, ...args) => {
  if (!done && String(file) === process.env.BATCH_INPUT) {
    done = true;
    fs.writeFileSync(process.env.PIPELINE, '## Pending\\n- [ ] https://example.com/a | Fictional | A\\n\\n## Processed\\n- [x] https://example.com/b | Fictional | B\\n');
  }
  return read(file, ...args);
};
syncBuiltinESMExports();\n`);
  const run = spawnSync(process.execPath, ['--import', pathToFileURL(hook).href, join(ROOT, 'sync-batch-input.mjs'), '--prune', '--pipeline', pipeline, '--input', input, '--state', state], {
    env: { ...process.env, CAREER_OPS_ROOT: root, BATCH_INPUT: input, PIPELINE: pipeline }, encoding: 'utf-8',
  });
  try {
    assert.equal(run.status, 0, run.stderr);
    const urls = readFileSync(input, 'utf-8').split('\n').slice(1).filter(Boolean).map((l) => l.split('\t')[1]);
    assert.deepEqual(urls, ['https://example.com/a']);
    pass('--prune does not queue a URL that left Pending during the lock wait');
  } catch (err) {
    fail(`--prune queued a URL that left Pending during the lock wait: ${err.message}`);
    process.exitCode = 1;
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
