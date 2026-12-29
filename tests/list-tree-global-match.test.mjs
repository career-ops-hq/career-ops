import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { listTree } from '../lib/walk-tree.mjs';

test('listTree applies a global match regex to every path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-list-tree-match-'));
  try {
    for (const name of ['a.md', 'b.md', 'c.md', 'd.txt']) writeFileSync(join(dir, name), 'x');
    const found = listTree(dir, { match: /\.md$/g })
      .map((abs) => relative(dir, abs).split(sep).join('/'))
      .sort();
    assert.deepEqual(found, ['a.md', 'b.md', 'c.md']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('listTree applies a sticky match regex to every path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-list-tree-sticky-'));
  try {
    writeFileSync(join(dir, 'a.md'), 'x');
    writeFileSync(join(dir, 'b.md'), 'x');
    const found = listTree(dir, { match: /.*\.md$/y })
      .map((abs) => relative(dir, abs).split(sep).join('/'))
      .sort();
    assert.deepEqual(found, ['a.md', 'b.md']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
