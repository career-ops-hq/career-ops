#!/usr/bin/env node

/**
 * reserve-report-num.mjs - shared atomic report-number allocator.
 *
 * The CLI and every evaluator use the exported API below. Reservations account
 * for report files, reservation sentinels, tracker row IDs, report numbers
 * tracker rows name, numbers batch-state.tsv says an offer still holds, and tracker
 * numbers the ledgers still name after their row was deleted or merged away
 * (status-log.tsv, follow-ups.md, salary-observations.tsv, contacts.tsv). The tracker scan and sentinel
 * creation run under the same lock as tracker writers, while O_CREAT|O_EXCL
 * keeps claims atomic across processes.
 *
 * Usage:
 *   node reserve-report-num.mjs
 *   node reserve-report-num.mjs --count 8
 *   node reserve-report-num.mjs --release 035
 *   node reserve-report-num.mjs --release 042-049
 *   node reserve-report-num.mjs --gc
 *
 * Unrecognized arguments are rejected (exit 1, nothing reserved).
 */

import {
  closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, mkdirSync,
  openSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync, writeFileSync,
} from 'fs';
import { randomUUID } from 'crypto';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { getCareerOpsRoot, resolveBatchStatePaths } from './path-resolver.mjs';
import {
  detectColumns, extractTrackerReportNumbers, markedNotesReportLinks, parseMarkdownLinks, parseTrackerRow, resolveColumns,
  splitTrackerCells,
} from './tracker-parse.mjs';
import {
  acquireTrackerLock, canonicalizeTrackerPath, resolveTrackerPath, trackerLockDirFor,
} from './tracker-utils.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { isBareDateName } from './lib/output-names.mjs';

const ROOT = getCareerOpsRoot();
const MAX_SENTINEL_AGE_MS = 4 * 60 * 60 * 1000;
const MAX_RETRIES = 50;
const MAX_COUNT = 50;
const RESERVATION_TOKEN = Symbol('career-ops-report-reservation-token');
const USAGE_LINES = [
  'Usage: node reserve-report-num.mjs [--count <1-N>] [--release <NNN>[-<MMM>]] [--gc]',
  '',
  '  (no flags)                Reserve 1 report number (default)',
  `  --count <1-${MAX_COUNT}>            Reserve N report numbers, printed as a range`,
  '  --release <NNN>[-<MMM>]  Release a previously reserved number or range',
  '  --gc                      Garbage-collect stale reservation sentinels',
  '',
];

/** Format a report ID with a minimum width of three digits. */
export function formatReportNumber(num) {
  if (!Number.isSafeInteger(num) || num < 1) {
    throw new TypeError(`Report number must be a positive integer, got ${num}`);
  }
  return String(num).padStart(3, '0');
}

function reportsDirFor(options = {}) {
  return resolve(options.reportsDir
    || process.env.CAREER_OPS_REPORTS_DIR
    || join(options.rootDir || ROOT, 'reports'));
}

function trackerPathFor(options = {}) {
  return options.trackerPath
    ? canonicalizeTrackerPath(options.trackerPath)
    : resolveTrackerPath(options.rootDir || ROOT);
}

// Read where batch-runner.sh writes it, in the checkout, and the data root's
// copy too, as merge-tracker.mjs reads them. With the data root elsewhere, a
// reservation made by hand read a file that never exists and handed out
// numbers the runner recorded as failed.
function batchStateFilesFor(options = {}) {
  const explicit = options.batchStateFile || process.env.CAREER_OPS_BATCH_STATE;
  return explicit ? [resolve(explicit)] : resolveBatchStatePaths(options.rootDir || ROOT);
}

// Mirrors merge-tracker.mjs's loadFailedReportNumbers: a report number the
// batch runner itself recorded as "failed" must not be handed out again, or
// the two scripts disagree by construction — this script re-issues the
// number, then merge-tracker.mjs refuses to merge a tracker line for it.
// An unfinished offer holds its number too. The runner starts it again by moving
// every report and tracker row under that number aside, and once the sentinel is
// collected as stale only this row says whose number it is.
const HOLDING_BATCH_STATUSES = new Set(['failed', 'processing', 'rate_limited', 'paused_rate_limit']);

// A dealbreaker skip has a SKIP tracker row and no report, so until the merge
// takes that row nothing else says its number is in use once the sentinel is
// collected. merge-tracker.mjs moves the row away under the tracker lock that a
// reservation holds too. A row that cannot be looked up counts as waiting: a
// number held too long is only a gap.
function trackerRowWaits(additionsDir, offerId) {
  try {
    return statSync(join(additionsDir, `${offerId}.tsv`), { throwIfNoEntry: false }) !== undefined;
  } catch {
    return true;
  }
}

function occupiedFromBatchState(batchStateFiles, additionsDir) {
  const held = new Set();
  for (const batchStateFile of batchStateFiles) {
    if (!existsSync(batchStateFile)) continue;
    for (const line of readFileSync(batchStateFile, 'utf-8').split(/\r?\n/)) {
      if (!line.trim() || line.startsWith('id\t')) continue;
      const cols = line.split('\t');
      if (cols.length < 6) continue;
      const status = cols[2];
      const reportNum = cols[5];
      const holds = HOLDING_BATCH_STATUSES.has(status)
        || (status === 'skipped' && trackerRowWaits(additionsDir, cols[0]));
      if (holds && reportNum && reportNum !== '-') {
        // Digits only, positive, safe: parseInt would accept "12abc" and
        // 9007199254740992, and an unsafe number in the occupied set makes
        // reserveReportNumbers throw "No safe report-number range remains".
        const n = /^\d+$/.test(reportNum) ? Number(reportNum) : NaN;
        if (Number.isSafeInteger(n) && n > 0) held.add(n);
      }
    }
  }
  return held;
}

function occupiedFromReports(reportsDir) {
  const occupied = new Set();
  if (!existsSync(reportsDir)) return occupied;
  for (const name of readdirSync(reportsDir)) {
    // Read as report 2026, a scan digest would push every later reservation to
    // 2027+, silently and permanently.
    if (isBareDateName(name)) continue;
    const match = name.match(/^(\d+)-/);
    if (!match) continue;
    const num = parseInt(match[1], 10);
    if (Number.isInteger(num) && num > 0) occupied.add(num);
  }
  return occupied;
}

// Every report number a row names, whether or not its report file still exists.
// merge-tracker.mjs (extractReportNum) also reads a bare `[002]` in the Report
// cell and a numbered report link in Notes, and an addition with the same number
// at the same company updates that row even when the titles differ. A number
// missed here goes to the next job there, and that job replaces this one.
function reportNumbersInRow({ report, notes }) {
  // A scan digest (`reports/2026-11-02.md`) is no report, as in occupiedFromReports.
  const reportNotes = notes.replace(/(?<=[\\/(<])\d{4}-\d{2}-\d{2}\.md/gi, '');
  // Nor is a web page: `[2026](https://…)` names no report.
  const inReport = [...report.matchAll(/\[(\d+)\](?!\(\s*<?(?:https?:)?\/\/)/gi)].map(match => match[1]);
  const inNotes = parseMarkdownLinks(reportNotes)
    .filter(({ target }) => /reports[\\/][^?#]/i.test(target) && !/^(?:https?:)?\/\//i.test(target))
    .map(({ label }) => label.trim())
    .filter(label => /^\d+$/.test(label));
  return [
    ...extractTrackerReportNumbers(report, reportNotes),
    ...markedNotesReportLinks(reportNotes).map(link => link.reportNumber),
    ...[...inReport, ...inNotes].map(Number),
  ].filter(num => Number.isSafeInteger(num) && num > 0);
}

// The numbers of a row with a cell missing, such as one typed without its Notes.
// parseTrackerRow refuses it, because nothing says which cell is missing. But
// merge-tracker.mjs can match a row that is one cell short, so a number missed
// here goes to a new job that then replaces this one. Another table can start with
// a year or an ID, and the next report would be numbered after it. So outside the
// tracker's own table a row counts only when its Report starts with a number, or
// when it has a date in Date and goes on past Status.
function numbersInShortRow(line, colmap, inTracker) {
  const cells = splitTrackerCells(line).map(cell => cell.trim());
  if (cells[0] !== '' || !/^\d+\.?(?:\s|$)/.test(cells[colmap.num] ?? '')) return [];
  const dated = /^\d{4}-\d{2}-\d{2}/.test(cells[colmap.date] ?? '') && cells.length > colmap.status + 1;
  if (!inTracker && !dated && !/^\[\d+\]/.test(cells[colmap.report] ?? '')) return [];
  // A cell missing further left moves Report to the left, and Notes into its place,
  // so a link to a scan digest can stand there.
  const reportIn = (cell, at) => {
    if (at === colmap.report) return cell.replace(/\[[^\]]*\]\(<?(?:[^)]*[\\/])?\d{4}-\d{2}-\d{2}\.md[^)]*\)/gi, '');
    return at < colmap.report && /^\[\d+\](?:\(|$)/.test(cell) ? cell : '';
  };
  return [parseInt(cells[colmap.num], 10), ...cells.flatMap((cell, at) =>
    reportNumbersInRow({ report: reportIn(cell, at), notes: cell }))].filter(Number.isSafeInteger);
}

function occupiedFromTracker(trackerPath) {
  const occupied = new Set();
  if (!existsSync(trackerPath)) return occupied;

  const lines = readFileSync(trackerPath, 'utf-8').split(/\r?\n/);
  // Read every row shape set-status.mjs reads and updates: an indented row or
  // one with tab-separated cells is still a live application, and its number
  // must not be handed out again.
  const parseOptions = { allowTabs: true, allowIndentation: true };
  const colmap = resolveColumns(lines, parseOptions);
  let inTracker = false;
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap, parseOptions);
    inTracker = line.trimStart().startsWith('|')
      && (inTracker || row !== null || detectColumns([line], parseOptions) !== null);
    const nums = row ? [row.num, ...reportNumbersInRow(row)] : numbersInShortRow(line, colmap, inTracker);
    for (const num of nums) if (num > 0) occupied.add(num);
  }
  return occupied;
}

// Tracker numbers the ledgers still key on. `tracker.mjs delete` and
// dedup-tracker.mjs remove a row but leave its status-log lines, follow-ups,
// salary observations and contacts under its old number. Handing that number
// to a new row would give the new application the old one's history, so a
// number any of them still names stays taken even once its row is gone.
const LEDGER_NUM_RE = /^\d+$/;
// The three non-table line shapes followup-cadence.mjs reads an application
// number from: a legacy bullet (`- 2026-10-09 · #12 Acme — note`, BULLET_RE),
// a pin (`- next #12 2026-10-20`, OVERRIDE_RE) and a clear
// (`- cleared #12 2026-10-21`, CLEARED_RE). Any other `#N` in the file is
// prose, not a reference.
const FOLLOWUP_LINE_NUM_RES = [
  /^-\s+\d{4}-\d{2}-\d{2}\s+·\s+#(\d+)\s/,
  /^-\s+(?:next|cleared)\s+#(\d+)\s+\d{4}-\d{2}-\d{2}/i,
];

function ledgerPathsFor(trackerPath, options = {}) {
  const dataDir = join(options.rootDir || ROOT, 'data');
  return {
    // Beside the tracker, as lib/status-hooks.mjs statusLogPath() writes it.
    statusLog: join(dirname(trackerPath), 'status-log.tsv'),
    // Every place a follow-up can land. A status change seeds it beside the
    // tracker (lib/status-hooks.mjs seedFollowupOnApplied); followup-seed and
    // the readers default to the data root's data/follow-ups.md or honor
    // CAREER_OPS_FOLLOWUPS. These are one file in the default layout and
    // split when the tracker lives elsewhere, so count each distinct one.
    followups: [...new Set([
      process.env.CAREER_OPS_FOLLOWUPS,
      join(dataDir, 'follow-ups.md'),
      join(dirname(trackerPath), 'follow-ups.md'),
    ].filter(Boolean).map(p => resolve(p)))],
    salary: join(dataDir, 'salary-observations.tsv'),
    contacts: join(dataDir, 'contacts.tsv'),
  };
}

// A missing ledger is normal (most installs never write one). Any other read
// failure propagates: treating an unreadable ledger as empty is exactly how a
// number it names would be handed out again.
function readLines(path) {
  try {
    return readFileSync(path, 'utf-8').split(/\r?\n/);
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
}

function addLedgerNum(occupied, cell) {
  const raw = String(cell ?? '').trim();
  if (!LEDGER_NUM_RE.test(raw)) return;
  const n = Number(raw);
  if (Number.isSafeInteger(n) && n > 0) occupied.add(n);
}

export function occupiedTrackerNumbersFromLedgers(trackerPath, options = {}) {
  const occupied = new Set();
  const paths = ledgerPathsFor(trackerPath, options);
  // status-log.tsv and salary-observations.tsv: tracker# in column 1.
  for (const path of [paths.statusLog, paths.salary]) {
    for (const line of readLines(path)) addLedgerNum(occupied, line.split('\t')[0]);
  }
  // contacts.tsv: tracker# in column 8, `-` for no application.
  for (const line of readLines(paths.contacts)) addLedgerNum(occupied, line.split('\t')[7]);
  // follow-ups.md: table rows are `| num | appNum | ...`.
  for (const line of paths.followups.flatMap(readLines)) {
    if (line.startsWith('|')) {
      const parts = line.split('|');
      if (LEDGER_NUM_RE.test(String(parts[1] ?? '').trim())) addLedgerNum(occupied, parts[2]);
      continue;
    }
    for (const re of FOLLOWUP_LINE_NUM_RES) {
      const m = line.match(re);
      if (m) { addLedgerNum(occupied, m[1]); break; }
    }
  }
  return occupied;
}

function collectOccupied(reportsDir, trackerPath, batchStateFiles, options) {
  const occupied = occupiedFromReports(reportsDir);
  for (const num of occupiedFromTracker(trackerPath)) occupied.add(num);
  // Where batch-runner.sh has its workers write their tracker rows.
  const additionsDir = join(options.rootDir || ROOT, 'batch', 'tracker-additions');
  for (const num of occupiedFromBatchState(batchStateFiles, additionsDir)) occupied.add(num);
  for (const num of occupiedTrackerNumbersFromLedgers(trackerPath, options)) occupied.add(num);
  return occupied;
}

function highestNumber(numbers) {
  let max = 0;
  for (const num of numbers) max = Math.max(max, num);
  return max;
}

function sentinelPath(reportsDir, num) {
  return join(reportsDir, `${formatReportNumber(num)}-RESERVED.md`);
}

function claimSlot(reportsDir, num, occupied, token) {
  if (occupied.has(num)) return false;
  try {
    writeFileSync(sentinelPath(reportsDir, num), JSON.stringify({
      pid: process.pid,
      token,
      created_at: new Date().toISOString(),
    }), { flag: 'wx' });
    return true;
  } catch (err) {
    if (err?.code === 'EEXIST') return false;
    throw err;
  }
}

const UNSAFE_SENTINEL = Symbol('unsafe-sentinel');

function readSentinelOwner(sentinel) {
  let fd;
  try {
    const st = lstatSync(sentinel, { throwIfNoEntry: false });
    if (!st) return null;
    if (st.isSymbolicLink() || !st.isFile()) return UNSAFE_SENTINEL;
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
    fd = openSync(sentinel, flags);
    const fdStat = fstatSync(fd);
    if (!fdStat.isFile() || fdStat.size > 65536) return UNSAFE_SENTINEL;
    return JSON.parse(readFileSync(fd, 'utf-8'));
  } catch (err) {
    if (err?.code === 'ELOOP') return UNSAFE_SENTINEL;
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function releaseSlot(reportsDir, num, { token, force = false } = {}) {
  const sentinel = sentinelPath(reportsDir, num);
  try {
    const owner = readSentinelOwner(sentinel);
    if (owner === UNSAFE_SENTINEL) return false;
    if (!force && owner?.token !== token) return false;
    const unlinkStat = lstatSync(sentinel, { throwIfNoEntry: false });
    if (!unlinkStat || unlinkStat.isSymbolicLink() || !unlinkStat.isFile()) return false;
    unlinkSync(sentinel);
    return true;
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
    throw err;
  }
}

function processIsAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Reserve one or more contiguous report IDs.
 *
 * @param {number} [count=1] Number of IDs to reserve (1-50).
 * @param {object} [options] Path and lock overrides.
 * @returns {Promise<number[]>} Reserved numeric IDs.
 */
export async function reserveReportNumbers(count = 1, options = {}) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
    throw new RangeError(`Reservation count must be an integer from 1 to ${MAX_COUNT}`);
  }

  const reportsDir = reportsDirFor(options);
  const trackerPath = trackerPathFor(options);
  const batchStateFiles = batchStateFilesFor(options);
  mkdirSync(reportsDir, { recursive: true });

  const lock = await acquireTrackerLock(trackerLockDirFor(trackerPath), {
    timeoutMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_TIMEOUT_MS) || 60_000,
    retryMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_RETRY_MS) || 75,
    staleMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_STALE_MS) || 10 * 60_000,
    tracker: trackerPath,
    ...options.lockOptions,
  });

  try {
    let occupied = collectOccupied(reportsDir, trackerPath, batchStateFiles, options);
    let base = highestNumber(occupied) + 1;
    const token = randomUUID();

    for (let tries = 0; tries < MAX_RETRIES; tries++) {
      const end = base + (count - 1);
      if (!Number.isSafeInteger(base) || !Number.isSafeInteger(end)) {
        throw new RangeError('No safe report-number range remains');
      }
      const claimed = [];
      let failedAt = null;
      for (let num = base; num <= end; num++) {
        if (claimSlot(reportsDir, num, occupied, token)) {
          claimed.push(num);
        } else {
          failedAt = num;
          break;
        }
      }
      if (failedAt == null) {
        Object.defineProperty(claimed, RESERVATION_TOKEN, { value: token });
        return claimed;
      }

      for (const num of claimed) releaseSlot(reportsDir, num, { token });
      occupied = collectOccupied(reportsDir, trackerPath, batchStateFiles, options);
      base = Math.max(failedAt + 1, highestNumber(occupied) + 1);
    }
  } finally {
    lock.release();
  }

  throw new Error(`Could not claim ${count} report slot(s) after ${MAX_RETRIES} retries`);
}

/**
 * Release reservation sentinels after report creation or on failure.
 * Only the array returned by reserveReportNumbers owns its sentinels. The CLI
 * uses force mode as an explicit administrative cleanup path.
 */
export async function releaseReportNumbers(numbers, options = {}) {
  const reportsDir = reportsDirFor(options);
  const values = Array.isArray(numbers) ? numbers : [numbers];
  for (const num of values) {
    if (!Number.isSafeInteger(num) || num < 1) {
      throw new TypeError(`Report number must be a positive integer, got ${num}`);
    }
  }
  const force = options.force === true;
  const token = options.reservationToken || numbers?.[RESERVATION_TOKEN];
  if (!force && !token) throw new Error('Reservation ownership token is required for release');
  if (!existsSync(reportsDir)) return 0;

  const trackerPath = trackerPathFor(options);
  const lock = await acquireTrackerLock(trackerLockDirFor(trackerPath), {
    timeoutMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_TIMEOUT_MS) || 60_000,
    retryMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_RETRY_MS) || 75,
    staleMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_STALE_MS) || 10 * 60_000,
    tracker: trackerPath,
    ...options.lockOptions,
  });
  try {
    return values.reduce(
      (removed, num) => removed + Number(releaseSlot(reportsDir, num, { token, force })),
      0,
    );
  } finally {
    lock.release();
  }
}

/** Remove reservation sentinels older than the configured TTL. */
export async function gcStaleReportReservations(options = {}) {
  const reportsDir = reportsDirFor(options);
  if (!existsSync(reportsDir)) return 0;

  const trackerPath = trackerPathFor(options);
  const lock = await acquireTrackerLock(trackerLockDirFor(trackerPath), {
    timeoutMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_TIMEOUT_MS) || 60_000,
    retryMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_RETRY_MS) || 75,
    staleMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_STALE_MS) || 10 * 60_000,
    tracker: trackerPath,
    ...options.lockOptions,
  });
  const maxAgeMs = options.maxAgeMs ?? MAX_SENTINEL_AGE_MS;
  const now = Date.now();
  let removed = 0;
  try {
    for (const name of readdirSync(reportsDir)) {
      if (!/^\d+-RESERVED\.md$/.test(name)) continue;
      const fullPath = join(reportsDir, name);
      try {
        const st = lstatSync(fullPath, { throwIfNoEntry: false });
        if (!st || st.isSymbolicLink() || !st.isFile()) continue;
        if (now - st.mtimeMs > maxAgeMs) {
          const owner = readSentinelOwner(fullPath);
          if (owner === UNSAFE_SENTINEL || (owner?.pid && processIsAlive(owner.pid))) continue;
          const unlinkStat = lstatSync(fullPath, { throwIfNoEntry: false });
          if (!unlinkStat || unlinkStat.isSymbolicLink() || !unlinkStat.isFile()) continue;
          unlinkSync(fullPath);
          removed++;
          process.stderr.write(`reserve-report-num: GC stale sentinel ${name}\n`);
        }
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
    }
  } finally {
    lock.release();
  }
  if (removed > 0) {
    process.stderr.write(`reserve-report-num: removed ${removed} stale sentinel(s)\n`);
  }
  return removed;
}

async function runCli() {
  const args = process.argv.slice(2);
  const [cmd, arg] = args;
  const options = {};

  // Each command takes a fixed number of arguments, including --help / -h so
  // `--help --bogus` fails fast rather than printing usage with exit 0.
  const argCounts = new Map([['--count', 2], ['--release', 2], ['--gc', 1], ['--help', 1], ['-h', 1]]);
  const allowed = cmd === undefined ? 0 : argCounts.get(cmd);
  const offending = allowed === undefined ? cmd : args[allowed];
  if (offending !== undefined) {
    process.stderr.write(`reserve-report-num: unrecognized argument: ${offending}\n${USAGE_LINES.join('\n')}`);
    return 1;
  }

  if (cmd === '--help' || cmd === '-h') {
    process.stdout.write(USAGE_LINES.join('\n'));
    return 0;
  }

  if (cmd === '--release') {
    const match = (arg || '').match(/^(\d+)(?:-(\d+))?$/);
    if (!match) {
      process.stderr.write('Usage: node reserve-report-num.mjs --release <NNN>[-<MMM>]\n');
      return 1;
    }
    const start = parseInt(match[1], 10);
    const end = match[2] ? parseInt(match[2], 10) : start;
    const rangeCount = end - start + 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
        || start < 1 || end < start || rangeCount > MAX_COUNT) {
      process.stderr.write(`reserve-report-num: --release requires a safe ascending range of at most ${MAX_COUNT} slots\n`);
      return 1;
    }
    await releaseReportNumbers(
      Array.from({ length: rangeCount }, (_, index) => start + index),
      { ...options, force: true },
    );
    return 0;
  }

  if (cmd === '--gc') {
    await gcStaleReportReservations(options);
    return 0;
  }

  let count = 1;
  if (cmd === '--count') {
    if (!/^\d+$/.test(arg || '')) {
      process.stderr.write(`Usage: node reserve-report-num.mjs --count <1-${MAX_COUNT}>\n`);
      return 1;
    }
    count = parseInt(arg, 10);
    if (count < 1 || count > MAX_COUNT) {
      process.stderr.write(`Usage: node reserve-report-num.mjs --count <1-${MAX_COUNT}>\n`);
      return 1;
    }
  }

  try {
    const numbers = await reserveReportNumbers(count, options);
    process.stdout.write(count === 1
      ? `${formatReportNumber(numbers[0])}\n`
      : `${formatReportNumber(numbers[0])}-${formatReportNumber(numbers[numbers.length - 1])}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`reserve-report-num: ${err.message}\n`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) {
  process.exitCode = await runCli();
}
