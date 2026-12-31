// tests/agent-inbox-json-receipt.test.mjs — `add --json` and `get <n> [--json]`
// for agent-inbox.mjs (#10506): a machine-readable receipt for a queued request
// and a lookup by item number that never changes the inbox.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'agent-inbox.mjs');

function sandbox(t, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'co-inbox-json-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const inbox = join(dir, 'agent-inbox.md');
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, CAREER_OPS_INBOX: inbox, ...env },
  });
  return { inbox, run };
}

test('add --json prints a receipt and keeps the request text clean', (t) => {
  const { inbox, run } = sandbox(t);
  const res = run('add', 'evaluate', 'https://acme.example/jobs/42', '--json');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), { item: 1, state: 'pending' });
  assert.match(readFileSync(inbox, 'utf8'), /evaluate https:\/\/acme\.example\/jobs\/42$/m);
  assert.doesNotMatch(readFileSync(inbox, 'utf8'), /--json/);
});

test('get looks up pending and resolved items without changing the inbox', (t) => {
  const { inbox, run } = sandbox(t);
  assert.equal(run('add', 'first request', '--json').status, 0);
  const before = readFileSync(inbox, 'utf8');
  const pending = run('get', '1', '--json');
  assert.equal(pending.status, 0, pending.stderr);
  assert.deepEqual(JSON.parse(pending.stdout), { item: 1, state: 'pending' });
  assert.equal(readFileSync(inbox, 'utf8'), before, 'get must not change the inbox');

  const human = run('get', '1');
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /^#1 \[ \] .*first request/m);

  assert.equal(run('resolve', '1', '--result', 'done').status, 0);
  const resolved = run('get', '1', '--json');
  assert.equal(resolved.status, 0, resolved.stderr);
  assert.deepEqual(JSON.parse(resolved.stdout), { item: 1, state: 'resolved' });

  const second = run('add', 'second request', '--json');
  assert.deepEqual(JSON.parse(second.stdout), { item: 2, state: 'pending' });
});

test('get errors are structured JSON with exit 1 and leak no inbox entries', (t) => {
  const { run } = sandbox(t);
  assert.equal(run('add', 'secret employer request', '--json').status, 0);
  const plain = run('get');
  assert.equal(plain.status, 1);
  assert.doesNotMatch(plain.stderr, /secret employer request/);
  for (const args of [['get', '--json'], ['get', '0', '--json'], ['get', 'abc', '--json'], ['get', '9', '--json'], ['get', '1', '2', '--json']]) {
    const res = run(...args);
    assert.equal(res.status, 1, `${JSON.stringify(args)} must exit 1`);
    assert.equal(res.stdout, '', 'errors print nothing to stdout');
    const parsed = JSON.parse(res.stderr);
    assert.deepEqual(Object.keys(parsed), ['error']);
    assert.doesNotMatch(res.stderr, /secret employer request/);
  }
});

test('add --json validation failures return a structured error', (t) => {
  const { run } = sandbox(t);
  for (const args of [['add', '--json'], ['add', '', '--json'], ['add', 'follow-up alert: 5 overdue', '--supersede', '--json']]) {
    const res = run(...args);
    assert.equal(res.status, 1, `${JSON.stringify(args)} must exit 1`);
    assert.equal(res.stdout, '', 'errors print nothing to stdout');
    const parsed = JSON.parse(res.stderr);
    assert.deepEqual(Object.keys(parsed), ['error']);
  }
  const plain = run('add', '--supersede', 'prefix');
  assert.equal(plain.status, 1);
  assert.match(plain.stderr, /^agent-inbox\.mjs: add needs a request/);
});

test('get --json returns a structured error when the inbox cannot be read', (t) => {
  const { inbox, run } = sandbox(t);
  mkdirSync(inbox); // a directory: parseItems() throws EISDIR
  const res = run('get', '1', '--json');
  assert.equal(res.status, 1);
  assert.equal(res.stdout, '', 'errors print nothing to stdout');
  const parsed = JSON.parse(res.stderr);
  assert.deepEqual(Object.keys(parsed), ['error']);
  assert.match(parsed.error, /EISDIR/);
  const plain = run('get', '1');
  assert.equal(plain.status, 1);
  assert.equal(plain.stdout, '');
  assert.match(plain.stderr, /EISDIR/);
});

test('add --json returns a structured error when the lock stays busy', (t) => {
  const { inbox, run } = sandbox(t, { CAREER_OPS_PIPELINE_LOCK_MAX_WAIT_MS: '1' });
  mkdirSync(`${inbox}.lock`);
  const res = run('add', 'queued while locked', '--json');
  assert.equal(res.status, 1);
  assert.equal(res.stdout, '', 'errors print nothing to stdout');
  const parsed = JSON.parse(res.stderr);
  assert.deepEqual(Object.keys(parsed), ['error']);
  assert.match(parsed.error, /pipeline lock timeout/);
  const plain = run('add', 'queued while locked');
  assert.equal(plain.status, 1);
  assert.equal(plain.stdout, '');
  assert.match(plain.stderr, /pipeline lock timeout/);
});

test('add counts the item before writing: a read failure after the write cannot fail a queued item', (t) => {
  for (const extra of [['--json'], []]) {
    const { inbox, run } = sandbox(t);
    assert.equal(run('add', 'first request').status, 0);
    // Fail any read of the inbox after the new checklist line has been written.
    // Computing the receipt after the write made `add` exit 1 here even though
    // the item was recorded, so a retry queued it twice.
    const hook = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const target = ${JSON.stringify(inbox)};
let wrote = false;
const originalWriteSync = fs.writeSync;
fs.writeSync = (fd, data, ...rest) => {
  const n = originalWriteSync.call(fs, fd, data, ...rest);
  if (data && Buffer.from(data).toString('utf8').includes('- [ ] ')) wrote = true;
  return n;
};
const originalReadFileSync = fs.readFileSync;
fs.readFileSync = (path, ...rest) => {
  if (wrote && String(path) === target) {
    const err = new Error('EIO: simulated read failure after the write');
    err.code = 'EIO';
    throw err;
  }
  return originalReadFileSync.call(fs, path, ...rest);
};
syncBuiltinESMExports();
`;
    const hookUrl = `data:text/javascript;base64,${Buffer.from(hook).toString('base64')}`;
    const res = spawnSync(process.execPath, ['--import', hookUrl, CLI, 'add', 'second request', ...extra], {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, CAREER_OPS_INBOX: inbox },
    });
    assert.equal(res.status, 0, res.stderr);
    if (extra.length) assert.deepEqual(JSON.parse(res.stdout), { item: 2, state: 'pending' });
    else assert.match(res.stdout, /^Queued: second request$/m);
    assert.match(readFileSync(inbox, 'utf8'), /second request/);
  }
});
