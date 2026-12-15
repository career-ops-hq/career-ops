import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEmptyBoards, recordEmptyBoard, saveEmptyBoards, shouldSkipEmptyBoard } from '../empty-boards.mjs';

const DAY = 86_400_000;
const now = Date.parse('2026-11-22T00:00:00Z');

test('an empty board is skipped inside its jittered window and rechecked after it', () => {
  const rows = new Map();
  recordEmptyBoard(rows, 'paylocity', 'b1', 0, now);
  assert.ok(shouldSkipEmptyBoard(rows, 'paylocity', 'b1', now + DAY));
  assert.ok(shouldSkipEmptyBoard(rows, 'paylocity', 'b1', now + 22 * DAY));
  assert.ok(!shouldSkipEmptyBoard(rows, 'paylocity', 'b1', now + 38 * DAY));
  assert.ok(!shouldSkipEmptyBoard(rows, 'paylocity', 'b1', now + 1 * DAY, 0), 'recheck age 0 disables the skip');
});

test('boards recorded in one run come due on different days', () => {
  const rows = new Map();
  for (let i = 0; i < 400; i++) recordEmptyBoard(rows, 'paylocity', `b${i}`, 0, now);
  const stillSkipped = (days) => [...rows.values()].filter((r) => shouldSkipEmptyBoard(rows, 'paylocity', r.board, now + days * DAY)).length;
  assert.ok(stillSkipped(24) > 300 && stillSkipped(24) < 400, `24d: ${stillSkipped(24)}`);
  assert.ok(stillSkipped(30) > 100 && stillSkipped(30) < 300, `30d: ${stillSkipped(30)}`);
  assert.equal(stillSkipped(38), 0);
});

test('a board with postings is not empty; the store round-trips', () => {
  const dir = mkdtempSync(join(tmpdir(), 'empty-boards-'));
  try {
    const file = join(dir, 'data', 'empty-boards.tsv');
    const rows = new Map();
    recordEmptyBoard(rows, 'paylocity', 'b1', 0, now);
    recordEmptyBoard(rows, 'paylocity', 'b2', 0, now);
    recordEmptyBoard(rows, 'paylocity', 'b2', 3, now);
    saveEmptyBoards(file, rows);
    assert.equal(readFileSync(file, 'utf8'), 'ats\tboard\tlast_empty\npaylocity\tb1\t2026-11-22T00:00:00.000Z\n');
    writeFileSync(file, `${readFileSync(file, 'utf8')}paylocity\tbad\tnot-a-date\n`);
    assert.equal(loadEmptyBoards(file).size, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
