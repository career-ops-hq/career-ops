// Memory of boards that answered a sweep with zero postings, so a weekly sweep
// of a rate-limited single-host directory (Paylocity: 10,252 boards) does not
// re-fetch boards that were empty last time. A board is skipped until its
// recheck age passes; the age carries a stable per-board jitter so boards first
// recorded in one run do not all come due in the same run.
// Only a successful response with zero postings records a board. A throttle,
// timeout or parse failure means "unknown" and never records one.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { recheckJitter } from './dead-boards.mjs';
import { renameSyncWithRetry } from './lib/rename-retry.mjs';

export const EMPTY_BOARD_HEADER = 'ats\tboard\tlast_empty';
export const EMPTY_BOARD_RECHECK_DAYS = 30;

const key = (ats, board) => `${ats}\t${board}`;

export function loadEmptyBoards(file) {
  const rows = new Map();
  if (!existsSync(file)) return rows;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/).slice(1)) {
    const [ats, board, stamp] = line.split('\t');
    const lastEmpty = Date.parse(stamp || '');
    if (!ats || !board || !Number.isFinite(lastEmpty)) continue;
    rows.set(key(ats, board), { ats, board, lastEmpty });
  }
  return rows;
}

export function shouldSkipEmptyBoard(rows, ats, board, now = Date.now(), recheckDays = EMPTY_BOARD_RECHECK_DAYS) {
  const row = rows.get(key(ats, board));
  return Boolean(row && recheckDays > 0
    && now - row.lastEmpty < recheckDays * 86_400_000 * recheckJitter(ats, board));
}

/** Record a successful fetch: `jobCount` zero marks the board empty, anything else clears it. */
export function recordEmptyBoard(rows, ats, board, jobCount, now = Date.now()) {
  if (jobCount === 0) rows.set(key(ats, board), { ats, board, lastEmpty: now });
  else rows.delete(key(ats, board));
}

/**
 * Remember a board's row so a fetch recorded after this call can be taken back:
 * a sweep that is going to fetch the board again must not skip it as empty.
 *
 * @returns {(target?: Map<string, any>) => void} Puts the row back as it is now,
 *   in `rows` or in a copy of it.
 */
export function emptyBoardRestorer(rows, ats, board) {
  const rowKey = key(ats, board);
  const previous = rows.get(rowKey);
  return (target = rows) => {
    if (previous) target.set(rowKey, previous);
    else target.delete(rowKey);
  };
}

export function saveEmptyBoards(file, rows) {
  mkdirSync(dirname(file), { recursive: true });
  const body = [...rows.values()]
    .sort((a, b) => a.ats.localeCompare(b.ats) || a.board.localeCompare(b.board))
    .map((row) => `${row.ats}\t${row.board}\t${new Date(row.lastEmpty).toISOString()}`);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${EMPTY_BOARD_HEADER}\n${body.length ? `${body.join('\n')}\n` : ''}`, 'utf8');
  renameSyncWithRetry(tmp, file);
}
