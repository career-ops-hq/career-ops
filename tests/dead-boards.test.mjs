import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pass, fail } from './helpers.mjs';
import { boardKey, recheckJitter, loadDeadBoards, recordBoardResult, saveDeadBoards, shouldSkipDeadBoard } from '../dead-boards.mjs';

console.log('\nPersistent dead-board memory (#2840)');
const root = mkdtempSync(join(tmpdir(), 'career-ops-dead-boards-'));
const file = join(root, 'data', 'dead-boards.tsv');
const now = Date.parse('2026-08-14T00:00:00Z');
try {
  const rows = loadDeadBoards(file, now);
  const board = boardKey({ careers_url: 'https://jobs.example.test/acme' });
  recordBoardResult(rows, 'lever', board, 500, now);
  recordBoardResult(rows, 'lever', board, 404, now);
  recordBoardResult(rows, 'lever', board, 404, now);
  if (!shouldSkipDeadBoard(rows, 'lever', board, now)) pass('fewer than three 404s never retires a board');
  else fail('a board was retired before three consecutive 404s');
  recordBoardResult(rows, 'lever', board, 404, now);
  if (shouldSkipDeadBoard(rows, 'lever', board, now)) pass('three 404s retire a board for the re-probe window');
  else fail('three 404s did not retire a board');
  recordBoardResult(rows, 'lever', board, 429, now);
  if (shouldSkipDeadBoard(rows, 'lever', board, now)) pass('429 does not create or clear a dead-board record');
  else fail('429 incorrectly changed dead-board state');
  const cleanBoard = 'https://jobs.example.test/clean';
  recordBoardResult(rows, 'lever', cleanBoard, 429, now);
  if (!rows.has(`lever\t${cleanBoard}`)) pass('429 does not create a dead-board record');
  else fail('429 incorrectly created a dead-board record');
  recordBoardResult(rows, 'lever', board, 200, now);
  if (!shouldSkipDeadBoard(rows, 'lever', board, now)) pass('a successful response clears a retired board');
  else fail('a successful response left a board retired');
  recordBoardResult(rows, 'lever', board, 404, now);
  recordBoardResult(rows, 'lever', board, 404, now);
  recordBoardResult(rows, 'lever', board, 404, now);
  saveDeadBoards(file, rows);
  const serialized = readFileSync(file, 'utf8');
  if (/^ats\tboard\tmisses\tlast_checked\nlever\thttps:\/\/jobs\.example\.test\/acme\t3\t2026-08-14T00:00:00\.000Z\n$/.test(serialized)) pass('dead-board store persists the safe TSV contract');
  else fail('dead-board store wrote an invalid TSV contract');
  const reloaded = loadDeadBoards(file, now);
  if (shouldSkipDeadBoard(reloaded, 'lever', board, now)) pass('saved dead-board state reloads into the same skip decision');
  else fail('saved dead-board state did not reload correctly');
  const malformedFile = join(root, 'data', 'malformed.tsv');
  writeFileSync(malformedFile, `${serialized}lever\tbad\tNaN\tnot-a-date\n`, 'utf8');
  if (loadDeadBoards(malformedFile, now).size === 1) pass('malformed dead-board rows are ignored on reload');
  else fail('malformed dead-board rows were not ignored on reload');
  const day = 86_400_000;
  if (shouldSkipDeadBoard(reloaded, 'lever', board, now + 22 * day) && !shouldSkipDeadBoard(reloaded, 'lever', board, now + 38 * day)) pass('retired boards re-probe inside the jittered 30-day window (22.5 to 37.5 days)');
  else fail('retired board re-probe window falls outside 22.5 to 37.5 days');
  const dueDays = new Set();
  for (let i = 0; i < 500; i++) {
    const f = recheckJitter('lever', `https://jobs.example.test/b${i}`);
    if (f < 0.75 || f > 1.25) fail(`jitter ${f} out of range`);
    dueDays.add(Math.round(30 * f));
  }
  if (dueDays.size >= 12 && recheckJitter('lever', board) === recheckJitter('lever', board)) pass(`500 boards spread over ${dueDays.size} distinct re-probe days; the offset is stable per board`);
  else fail(`re-probe days not spread: ${dueDays.size}`);
  const failedProbeAt = now + 40 * day;
  recordBoardResult(reloaded, 'lever', board, 429, failedProbeAt);
  if (reloaded.get(`lever\t${board}`)?.lastChecked === failedProbeAt && shouldSkipDeadBoard(reloaded, 'lever', board, failedProbeAt + 1)) pass('a failed retired-board probe refreshes its re-probe timestamp');
  else fail('a failed retired-board probe did not refresh its re-probe timestamp');
  const partial = new Map();
  recordBoardResult(partial, 'lever', board, 404, now);
  recordBoardResult(partial, 'lever', board, 500, now);
  if (!partial.has(`lever\t${board}`)) pass('transient errors clear partial 404 progress');
  else fail('transient errors kept partial 404 progress');
} finally {
  rmSync(root, { recursive: true, force: true });
}
