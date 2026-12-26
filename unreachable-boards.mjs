// Which boards a reverse ATS sweep could not read, and why (#8848).
//
// One row per board that failed on its latest check: the source, the board,
// failureCause()'s label, the HTTP status when there was one, the redirect
// target or error message, and when it was checked. A board that answers again
// leaves the file. So the file always describes the boards unreachable right
// now, across every run of a rolling or resumed sweep, without a --verbose run.
//
// dead-boards.mjs decides which boards to stop requesting; this file only
// reports. Nothing reads it back to change what a sweep does.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { failureCause } from './providers/_http.mjs';
import { renameSyncWithRetry } from './lib/rename-retry.mjs';

export const UNREACHABLE_HEADER = 'ats\tboard\tcause\tstatus\tdetail\tlast_checked';
const DETAIL_MAX = 200;

function key(ats, board) { return `${ats}\t${board}`; }

// A field never carries a tab or a line break, or the row would split.
function clean(value) {
  return String(value ?? '').replace(/[\t\r\n]+/g, ' ').trim();
}

/**
 * Whether a failure is a board answering 404 on its own listing: one step on
 * its way to retirement in dead-boards.mjs, not an outage. Mirrors
 * recordBoardFailure(): a later-page 404 (`firstPage: false`) means the board
 * had already answered, so it is not a miss.
 *
 * @param {any} err
 * @returns {boolean}
 */
export function isRetiringFailure(err) {
  return err?.status === 404 && err?.firstPage !== false;
}

/**
 * @param {string} file
 * @returns {Map<string, { ats: string, board: string, cause: string, status: string, detail: string, lastChecked: string }>}
 */
export function loadUnreachableBoards(file) {
  const rows = new Map();
  if (!existsSync(file)) return rows;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/).slice(1)) {
    const [ats, board, cause, status = '', detail = '', lastChecked = ''] = line.split('\t');
    if (!ats || !board || !cause) continue;
    rows.set(key(ats, board), { ats, board, cause, status, detail, lastChecked });
  }
  return rows;
}

/**
 * Record a failed board and return the cause label it was filed under.
 *
 * @param {Map<string, object>} rows
 * @param {string} ats
 * @param {string} board
 * @param {any} err
 * @param {number} [now]
 * @returns {string}
 */
export function recordUnreachableBoard(rows, ats, board, err, now = Date.now()) {
  const cause = failureCause(err);
  const location = typeof err?.location === 'string' ? err.location : '';
  const detail = clean(location ? `-> ${location}` : err?.message).slice(0, DETAIL_MAX);
  rows.set(key(ats, board), {
    ats: clean(ats),
    board: clean(board),
    cause,
    status: typeof err?.status === 'number' ? String(err.status) : '',
    detail,
    lastChecked: new Date(now).toISOString(),
  });
  return cause;
}

/** A board that answered is no longer unreachable. */
export function clearUnreachableBoard(rows, ats, board) {
  rows.delete(key(ats, board));
}

export function saveUnreachableBoards(file, rows) {
  mkdirSync(dirname(file), { recursive: true });
  const body = [...rows.values()]
    .sort((a, b) => a.ats.localeCompare(b.ats) || a.cause.localeCompare(b.cause) || a.board.localeCompare(b.board))
    .map((r) => [r.ats, r.board, r.cause, r.status, r.detail, r.lastChecked].join('\t'));
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${UNREACHABLE_HEADER}\n${body.length ? `${body.join('\n')}\n` : ''}`, 'utf8');
  renameSyncWithRetry(tmp, file);
}

/**
 * "578 redirect, 41 http-404, 9 timeout": a cause tally, largest first.
 *
 * @param {Record<string, number>} counts
 * @returns {string}
 */
export function formatCauseCounts(counts) {
  return Object.entries(counts || {})
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([cause, n]) => `${n} ${cause}`)
    .join(', ');
}
