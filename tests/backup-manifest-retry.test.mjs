// A sync client (macOS iCloud) can briefly refuse the open of the manifest with
// EDEADLK, errno 11, which Node prints as "Unknown system error -11". The
// manifest write retries that, stays bounded, and names the errno on failure.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  MANIFEST_NAME, MANIFEST_RETRY_DELAYS_MS, describeFsError, isTransientWriteError, writeManifestWithRetry,
} from '../backup.mjs';

const eDeadlk = () => Object.assign(
  new Error('Unknown system error -11: Unknown system error -11, open'),
  { errno: -11, code: 'Unknown system error -11', syscall: 'open' },
);

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'co-manifest-retry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, MANIFEST_NAME);
  writeFileSync(target, 'old');
  return { dir, target };
}

test('a transient errno -11 is retried and the marker is replaced', (t) => {
  const { dir, target } = fixture(t);
  let calls = 0;
  const sleeps = [];
  writeManifestWithRetry(target, 'new', {
    write: (p, c) => { if (++calls < 3) throw eDeadlk(); writeFileSync(p, c); },
    sleep: (ms) => sleeps.push(ms),
  });
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [100, 200]);
  assert.equal(readFileSync(target, 'utf8'), 'new');
  assert.deepEqual(readdirSync(dir), [MANIFEST_NAME], 'no temp file left behind');
});

test('a persistent failure is bounded, rethrown, and leaves the old marker', (t) => {
  const { dir, target } = fixture(t);
  let calls = 0;
  assert.throws(
    () => writeManifestWithRetry(target, 'x', { write: () => { calls++; throw eDeadlk(); }, sleep: () => {} }),
    /-11/,
  );
  assert.equal(calls, MANIFEST_RETRY_DELAYS_MS.length + 1);
  assert.equal(readFileSync(target, 'utf8'), 'old');
  assert.deepEqual(readdirSync(dir), [MANIFEST_NAME]);
});

test('a failed temp-file cleanup neither stops the retries nor hides the manifest error', (t) => {
  const { target } = fixture(t);
  const failingRemove = () => { throw Object.assign(new Error('cannot remove'), { code: 'EPERM' }); };
  let calls = 0;
  writeManifestWithRetry(target, 'new', {
    write: (p, c) => { if (++calls < 3) throw eDeadlk(); writeFileSync(p, c); },
    remove: failingRemove,
    sleep: () => {},
  });
  assert.equal(calls, 3, 'retried through the cleanup failures');
  assert.equal(readFileSync(target, 'utf8'), 'new');
  calls = 0;
  assert.throws(
    () => writeManifestWithRetry(target, 'x', { write: () => { calls++; throw eDeadlk(); }, remove: failingRemove, sleep: () => {} }),
    /-11/,
    'the manifest error, not the cleanup error, is rethrown',
  );
  assert.equal(calls, MANIFEST_RETRY_DELAYS_MS.length + 1);
});

test('a non-transient error is not retried', (t) => {
  const { target } = fixture(t);
  let calls = 0;
  assert.throws(
    () => writeManifestWithRetry(target, 'x', {
      write: () => { calls++; throw Object.assign(new Error('nope'), { code: 'ENOSPC' }); },
      sleep: () => {},
    }),
    /nope/,
  );
  assert.equal(calls, 1);
});

test('transient classification and error text', () => {
  assert.equal(isTransientWriteError(eDeadlk()), true);
  assert.equal(isTransientWriteError({ code: 'EDEADLK' }), true);
  assert.equal(isTransientWriteError({ code: 'EAGAIN' }), true);
  assert.equal(isTransientWriteError({ code: 'ENOENT' }), false);
  const text = describeFsError(eDeadlk());
  assert.match(text, /errno -11/);
  assert.match(text, /syscall open/);
});
