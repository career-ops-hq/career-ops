// tests/agent-inbox-add-readback.test.mjs — an add that did not land must not
// report success.
//
// On macos-latest, 29 of 30 concurrent `agent-inbox add` processes kept their
// item and every process exited 0 (#3035): a write that was acknowledged and
// then lost, which the caller cannot tell apart from a queued item. The append
// is now read back before the command reports success: the add counts the queue
// lines equal to its item under the same lock that writes it, writes it once
// more under a fresh lock when the count did not rise, and exits non-zero naming
// what it wrote and what it found when it is still short. A count rather than
// "the file ends with it", because under concurrent adds another process
// legitimately appends after this one: an ends-with check calls that landed
// write lost and duplicates the item (#10415 kept 31 items for 30 adds).
//
// Run:  node --test tests/agent-inbox-add-readback.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, rmSync } from './helpers.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'inbox-readback-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  return {
    root,
    add: (text) => new Promise((resolve) => {
      const p = spawn(process.execPath, [join(ROOT, 'agent-inbox.mjs'), 'add', text], {
        cwd: root,
        env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: root, CAREER_OPS_INBOX: '' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { out += d; });
      p.on('close', (code) => resolve({ code, out }));
    }),
    inbox: () => (existsSync(join(root, 'data/agent-inbox.md')) ? readFileSync(join(root, 'data/agent-inbox.md'), 'utf8') : ''),
  };
}

const itemsIn = (text) => [...text.matchAll(/^- \[ \] .*? — (.*)$/gm)].map((m) => m[1]);

test('a normal add queues the item and says so', async () => {
  const f = fixture();
  try {
    const r = await f.add('evaluate https://acme.test/jobs/1');
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(itemsIn(f.inbox()), ['evaluate https://acme.test/jobs/1']);
    assert.match(r.out, /Queued: evaluate https:\/\/acme\.test\/jobs\/1/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('30 concurrent adds keep every item, and no add reports success without its item', async () => {
  const f = fixture();
  try {
    const wanted = Array.from({ length: 30 }, (_, i) => `item-${i}`);
    const results = await Promise.all(wanted.map((text) => f.add(text)));
    const kept = itemsIn(f.inbox());

    // Every add has to exit 0: a queue that holds every item while some add
    // reported failure is the same defect seen from the other side.
    for (const [i, r] of results.entries()) {
      assert.equal(r.code, 0, `${wanted[i]}: ${r.out}`);
      assert.ok(kept.includes(wanted[i]), `${wanted[i]} was reported queued but is not in the queue:\n${r.out}`);
    }
    const missing = wanted.filter((w) => !kept.includes(w));
    assert.deepEqual(missing, [], `items lost by adds that reported success: ${missing.join(', ')}`);
    assert.equal(kept.length, new Set(kept).size, 'no item is duplicated');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('identical items added at once each land once', async () => {
  const f = fixture();
  try {
    const texts = ['same one', 'same two', 'same three'];
    const wanted = Array.from({ length: 12 }, (_, i) => texts[i % texts.length]);
    const results = await Promise.all(wanted.map((text) => f.add(text)));
    for (const r of results) assert.equal(r.code, 0, r.out);

    const kept = itemsIn(f.inbox());
    assert.equal(kept.length, wanted.length, `queue holds ${kept.length} items for ${wanted.length} adds`);
    for (const t of texts) assert.equal(kept.filter((k) => k === t).length, 4, `count for "${t}" in ${JSON.stringify(kept)}`);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
