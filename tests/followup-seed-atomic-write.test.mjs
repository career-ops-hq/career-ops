// tests/followup-seed-atomic-write.test.mjs — the follow-ups writer must use
// the canonical atomic write, not its own mirror copy.
//
// followup-seed.mjs carried a local writeFileAtomic that "mirrors" the one in
// tracker-utils.mjs but diverges: no { flush: true } (no fsync before the
// rename) and no mode handling. A mirror of a durability contract is a second
// implementation waiting to drift again. This test pins the structural half:
// the seed module must not define its own writer, and must import the
// canonical one. The behavioural half (fsync + rename) is already covered by
// tests/user-file-atomic-write.test.mjs against the canonical helper.
//
// Run: node --test tests/followup-seed-atomic-write.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const source = readFileSync(join(ROOT, 'followup-seed.mjs'), 'utf8');

test('followup-seed does not define a local writeFileAtomic mirror', () => {
  assert.doesNotMatch(
    source,
    /function writeFileAtomic\s*\(/,
    'the local mirror copy must be deleted; one durability contract, one implementation',
  );
});

test('followup-seed imports the canonical replaceUserFile from tracker-utils', () => {
  // follow-ups.md is a user file like cv.md: it may be a symlink, so the write
  // goes through replaceUserFile, which follows the link and carries the mode.
  assert.match(
    source,
    /import\s*\{[^}]*\breplaceUserFile\b[^}]*\}\s*from\s*'\.\/tracker-utils\.mjs'/,
    'followup-seed must import replaceUserFile from tracker-utils.mjs (the canonical user-file writer)',
  );
});

test('every follow-up write goes through the user-file writer', () => {
  // A replacement created with the umask default would relax a user's 0600
  // follow-ups.md to 0644 under umask 022, and a bare atomic write would
  // replace a symlink with a regular file. replaceUserFile does both, so every
  // call site must use it and none may keep a bare writeFileAtomic.
  const calls = source.split('\n').filter((l) => l.includes('replaceUserFile(followupsPath,'));
  assert.equal(calls.length, 7, JSON.stringify(calls, null, 2));
  const bare = source.split('\n').filter((l) => l.includes('writeFileAtomic(followupsPath,'));
  assert.deepEqual(bare, [], 'no follow-ups write may bypass replaceUserFile');
});

test('the canonical writer fsyncs before renaming', () => {
  // Behavioural anchor for the contract the mirror dropped: the import above
  // only means something while tracker-utils keeps flush-before-rename.
  const trackerUtils = readFileSync(join(ROOT, 'tracker-utils.mjs'), 'utf8');
  assert.match(trackerUtils, /writeFileSync\(tmpPath, content, \{ mode, flush: true \}\)/);
  assert.match(trackerUtils, /writeFileSync\(tmpPath, content, \{ flush: true \}\)/);
  // And it carries the target's mode, which is the property the call sites
  // used to hand in by hand.
  assert.match(trackerUtils, /const mode = exists \? statSync\(target\)\.mode & 0o7777 : undefined;/);
});
