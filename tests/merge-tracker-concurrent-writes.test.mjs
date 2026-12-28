// Two merge-tracker processes on one tracker must not lose a row (#781). The
// first one is held just after it has read the file, still inside the lock, and
// the second starts there: the point where the old read, change and write raced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addition, only, trackerFixture } from './helpers/merge-fixture.mjs';

const SCRIPT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'merge-tracker.mjs');

test('two merges at the same time keep both rows', { timeout: 60_000 }, async (t) => {
  const f = trackerFixture(t);
  f.write('a/010.tsv', addition({ num: 10, company: 'Alpha', role: 'Platform Engineer', score: '4.1/5' }));
  f.write('b/011.tsv', addition({ num: 11, company: 'Beta', role: 'Data Engineer', score: '4.2/5' }));
  const merge = (dir, holdMs) => {
    const child = fork(SCRIPT, ['--allow-headerless'], {
      cwd: f.root,
      silent: true,
      env: {
        ...process.env,
        CAREER_OPS_ROOT: f.root,
        CAREER_OPS_TRACKER: f.tracker,
        CAREER_OPS_ADDITIONS: join(f.root, dir),
        CAREER_OPS_BATCH_STATE: join(f.root, 'batch-state.tsv'),
        CAREER_OPS_TRACKER_LOCK: join(f.root, 'tracker.lock'),
        CAREER_OPS_MERGE_HOLD_MS: String(holdMs),
        CAREER_OPS_MERGE_READY_IPC: '1',
      },
    });
    t.after(() => child.kill());
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
    return { child, done: once(child, 'close').then(([code]) => ({ code, output })) };
  };

  const first = merge('a', 350);
  const ready = await Promise.race([once(first.child, 'message').then(([message]) => message), first.done]);
  assert.deepEqual(ready, { type: 'merge-tracker-ready' });
  const second = merge('b', 0);
  for (const { code, output } of await Promise.all([first.done, second.done])) assert.equal(code, 0, output);
  assert.deepEqual(only(f.rows(), 'Company').flat().sort(), ['Alpha', 'Beta']);
});
