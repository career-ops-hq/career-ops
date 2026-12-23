// tests/agent-inbox-supersede-equals.test.mjs — `add` reads --supersede in both
// spellings.
//
// add() found the flag with indexOf('--supersede'), which never matches
// `--supersede=<prefix>`. That token was joined into the request text, so the
// queue gained "follow-up alert: 5 overdue --supersede=follow-up alert:" at
// exit 0 and the older alert stayed pending, the pile-up --supersede exists to
// prevent. An empty `--supersede=` was queued as text the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { ROOT, NODE } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

// A queue holding one pending alert.
function withAlert(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-inbox-supersede-'));
  const inbox = join(dir, 'agent-inbox.md');
  // Only the temp queue: an inherited CAREER_OPS_* setting could point the CLI
  // at the developer's own inbox.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const run = (...args) => spawnSync(NODE, [join(ROOT, 'agent-inbox.mjs'), ...args], {
    cwd: dir, encoding: 'utf-8', timeout: 30000,
    env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_INBOX: inbox },
  });
  try {
    const added = run('add', 'follow-up alert: 3 overdue');
    assert.equal(added.status, 0, describeSpawn(added));
    const items = () => readFileSync(inbox, 'utf-8').split('\n').filter((line) => line.startsWith('- ['));
    fn({ run, items });
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  }
}

for (const flag of [['--supersede=follow-up alert:'], ['--supersede', 'follow-up alert:']]) {
  test(`add ${flag.join(' ')} replaces the pending alert`, () => {
    withAlert(({ run, items }) => {
      const r = run('add', 'follow-up alert: 5 overdue', ...flag);
      assert.equal(r.status, 0, describeSpawn(r));
      const [old, current, ...rest] = items();
      assert.match(old, /^- \[x\] .*— follow-up alert: 3 overdue → result: superseded by a newer item$/);
      assert.match(current, /^- \[ \] .*— follow-up alert: 5 overdue$/);
      assert.deepEqual(rest, []);
    });
  });
}

test('an empty or blank --supersede= is refused and nothing is queued', () => {
  withAlert(({ run, items }) => {
    const before = items();
    for (const flags of [['--supersede='], ['--supersede=   '], ['--supersede=alert:', '--supersede']]) {
      const r = run('add', 'follow-up alert: 5 overdue', ...flags);
      assert.equal(r.status, 1, describeSpawn(r));
      assert.match(r.stderr, /--supersede needs a prefix/, describeSpawn(r));
      assert.deepEqual(items(), before);
    }
  });
});
