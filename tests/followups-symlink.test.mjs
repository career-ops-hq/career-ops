/**
 * followups-symlink.test.mjs — followup-seed writes through a symlinked file.
 *
 * follow-ups.md is a user file: people keep it in a private folder and symlink
 * it into data/, the same way contacts.tsv is kept (#9765). followup-seed wrote
 * it with writeFileAtomic, whose rename replaces the path itself, so the link
 * became a regular file and the private copy stopped receiving pins.
 *
 * The fix is the one cv.md and portals.yml already use: replaceUserFile follows
 * the link, keeps the target's mode and still writes atomically.
 */

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { ROOT } from './helpers.mjs';
import { followupsLockKey } from '../followup-seed.mjs';

// A file symlink needs SeCreateSymbolicLinkPrivilege on Windows, which a
// non-elevated account without Developer Mode lacks. Where symlinkSync throws
// EPERM every case below needs one, so each skips instead of failing
// (tests/pipeline-lock-symlink.test.mjs).
const canSymlinkFiles = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'followups-symlink-probe-'));
  try {
    writeFileSync(join(dir, 'target.md'), '');
    symlinkSync(join(dir, 'target.md'), join(dir, 'link.md'));
    return true;
  } catch (err) {
    if (err.code === 'EPERM') return false;
    throw err;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();
const skip = !canSymlinkFiles && 'needs a file symlink, which this account cannot create (EPERM)';
const PROFILE = join(ROOT, 'tests', 'fixtures', 'profile-default-cadence.yml');

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEPARATOR = '|---|---|---|---|---|---|---|---|---|';

let root;
let tracker;
let linked;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'followups-symlink-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'private'), { recursive: true, mode: 0o700 });
  tracker = join(root, 'data', 'applications.md');
  linked = join(root, 'private', 'follow-ups.md');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('a symlinked follow-ups.md', () => {
  test('followup-seed writes the pin through the link', { skip }, () => {
    writeFileSync(tracker, [
      HEADER, SEPARATOR,
      '| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ❌ | — | note |',
      '',
    ].join('\n'));
    writeFileSync(linked, '');
    chmodSync(linked, 0o600);
    const link = join(root, 'data', 'follow-ups.md');
    symlinkSync('../private/follow-ups.md', link);

    const { status, stderr } = spawnSync(process.execPath, [join(ROOT, 'followup-seed.mjs'), '1', '--date', '2026-12-01'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        CAREER_OPS_ROOT: root,
        CAREER_OPS_TRACKER: tracker,
        CAREER_OPS_FOLLOWUPS: link,
        CAREER_OPS_PROFILE: PROFILE,
      },
    });
    assert.equal(status, 0, stderr);

    assert.ok(lstatSync(link).isSymbolicLink(), 'the link is still a link');
    if (process.platform !== 'win32') {
      assert.equal(statSync(linked).mode & 0o777, 0o600, 'the linked file keeps its private mode');
    }
    assert.match(readFileSync(linked, 'utf8'), /2026-12-08/, 'the pin landed in the linked file');
  });

  test('the link and its target share one lock identity', { skip }, () => {
    // The write lands on the target, so the lock has to be keyed there too:
    // otherwise a process holding the link and one holding the real path run
    // their read-check-append at the same time and the last write drops the
    // other's pin (#9790 review).
    writeFileSync(linked, '');
    const link = join(root, 'data', 'follow-ups.md');
    symlinkSync('../private/follow-ups.md', link);

    assert.equal(followupsLockKey(link), followupsLockKey(linked));
  });
});
