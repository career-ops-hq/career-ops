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

test('followup-seed imports the canonical writeFileAtomic from tracker-utils', () => {
  assert.match(
    source,
    /import\s*\{[^}]*\bwriteFileAtomic\b[^}]*\}\s*from\s*'\.\/tracker-utils\.mjs'/,
    'followup-seed must import writeFileAtomic from tracker-utils.mjs (the canonical implementation)',
  );
});

test('the canonical writer fsyncs before renaming', () => {
  // Behavioural anchor for the contract the mirror dropped: the import above
  // only means something while tracker-utils keeps flush-before-rename.
  const trackerUtils = readFileSync(join(ROOT, 'tracker-utils.mjs'), 'utf8');
  assert.match(trackerUtils, /writeFileSync\(tmpPath, content, \{ mode, flush: true \}\)/);
  assert.match(trackerUtils, /writeFileSync\(tmpPath, content, \{ flush: true \}\)/);
});
