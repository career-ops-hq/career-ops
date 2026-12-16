import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { writeFileAtomic } from '../tracker-utils.mjs';
import { rmSync } from './helpers.mjs';

test('atomic replacement carries mode only when ownership matches', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'atomic-write-ownership-'));
  try {
    const file = join(dir, 'report.md');
    writeFileSync(file, 'original');
    chmodSync(file, 0o640);
    const originalStat = statSync(file);

    assert.throws(() => writeFileAtomic(file, 'replacement', {
      originalStat: { ...originalStat, gid: originalStat.gid + 1 },
    }), /would change file ownership/);
    assert.equal(readFileSync(file, 'utf8'), 'original');
    assert.equal(statSync(file).mode & 0o777, 0o640);
    assert.deepEqual(readdirSync(dir), ['report.md']);

    writeFileAtomic(file, 'replacement', { originalStat });
    const replacement = statSync(file);
    assert.equal(readFileSync(file, 'utf8'), 'replacement');
    assert.equal(replacement.mode & 0o777, 0o640);
    assert.equal(replacement.uid, originalStat.uid);
    assert.equal(replacement.gid, originalStat.gid);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
