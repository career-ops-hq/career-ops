#!/usr/bin/env node
/**
 * close-stale.mjs — close long-silent `Applied` tracker rows in bulk (#5794)
 *
 * A tracker used for a long search fills up with `Applied` rows nobody will ever
 * answer. Left as `Applied` they keep reading as "still in flight" to the funnel
 * (`stats.mjs`, `funnel-velocity.mjs`), the follow-up cadence and the dashboard.
 * The convention for closing one already exists — `modes/outcome.md` maps
 * `no_response` to `Discarded` — but only one row at a time. This script applies
 * it to every row that has gone quiet for longer than `--days`.
 *
 * Opt-in and zero-LLM: no network, no schema change.
 *
 * Dry run by default. Nothing is written unless `--confirm` is passed.
 *
 * A row is a candidate only when ALL hold:
 *   - its status resolves to `Applied` (aliases such as "Sent" count);
 *   - it is older than `--days` days (strictly: a row exactly N days old is
 *     kept). Age is measured from the LATEST of the Date column, an
 *     `Applied YYYY-MM-DD` date in Notes, and the day status-log.tsv recorded
 *     the move to Applied, so a late evaluation date never makes an application
 *     look older than it is.
 *
 * A candidate is SKIPPED (and reported with its reason) when it has any later
 * signal that somebody might still be answering:
 *   - `active-interview`   the company has an entry in data/active-interviews.md
 *                          (company match only, with or without the legal
 *                          form; a role mismatch must not close an
 *                          application the user is interviewing for);
 *   - `status-log`         data/status-log.tsv holds a transition after Applied;
 *   - `open-follow-up`     data/follow-ups.md has a follow-up logged for this row
 *                          within the last `--days` days, or an uncleared `next`
 *                          pin dated today or later;
 *   - `previously-auto-closed`  the row was closed by this script before and
 *                          reopened since (the note tag or a `close-stale`
 *                          ledger line is present): the user's reopen wins;
 *   - `duplicate-num`      two rows share the tracker # (#1704), so the ledger
 *                          cannot say which one a transition belongs to;
 *   - `extra-cell`         the row has a cell too many and the Status cell may be
 *                          another one: remove the extra "|".
 *
 * Rows in any other state (Evaluated, Responded, Assessment, Interview, Offer,
 * Hired, Rejected, Discarded, SKIP) are never touched.
 *
 * `--confirm` rewrites each candidate row inside ONE tracker transaction (the
 * same lock and atomic replace dedup-tracker.mjs uses): the Status cell becomes
 * the target state (a dated cell such as `Applied 2026-08-03` moves to Notes
 * whole, so the apply date survives), the fixed tag
 * `no response (auto-closed YYYY-MM-DD, Nd)` is appended to Notes, and one
 * `source=close-stale` line per row is appended to data/status-log.tsv. The
 * tag is how these rows are told apart from real rejections and found again
 * if a reply arrives later. Re-running changes nothing: closed rows are no
 * longer Applied. When the status-log lines cannot
 * be written, the command fails and tries to put the tracker back, so nothing
 * is closed when the log is unchanged and the restore works. If the restore
 * fails, the rows stay closed with no ledger line. If the failed write may have
 * left lines in the log (its size changed or could not be checked), the rows
 * stay closed to match them. In both cases the error names the log, and its
 * last lines need checking before the next run.
 *
 * Run: node close-stale.mjs                        (dry run, JSON to stdout)
 *      node close-stale.mjs --summary              (dry run, human-readable)
 *      node close-stale.mjs --days 45              (cutoff, default 60)
 *      node close-stale.mjs --status Rejected      (target state, default Discarded)
 *      node close-stale.mjs --confirm              (write)
 *      node close-stale.mjs --today 2026-10-17     (deterministic runs/tests)
 *
 * Paths follow CAREER_OPS_ROOT / CAREER_OPS_DATA_DIR / CAREER_OPS_TRACKER.
 */

import { readFileSync, existsSync, statSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

import {
  resolveColumns, parseTrackerRow, splitTrackerRow, trackerRowSeparator, normalizeTextKey,
} from './tracker-parse.mjs';
import {
  loadCanonicalStates, resolveCanonicalState, openTrackerTransaction, appendLedgerRows, cell,
  companiesMatchIgnoringCorporateForm, stripStatusDecoration, statusDateInCell, prependNote, hasNoteEntry,
} from './tracker-utils.mjs';
import { followupsPath as resolveFollowupsPath, getCareerOpsRoot, resolveTrackerPath, strayLedgers } from './path-resolver.mjs';
import { parseActiveInterviews, findColumn } from './process-quality.mjs';
import {
  parseFollowups, parseNextOverrides, resolveNextOverride, parseClearedDirectives, isRetired,
  parseRedirects, resolveRedirect, carryFollowupDirectives, parseAppliedDate, isRealCalendarDate,
} from './followup-cadence.mjs';
import { parseStatusLog, foldObservations } from './funnel-velocity.mjs';
import { statusLogPath } from './lib/status-hooks.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { localToday } from './lib/local-today.mjs';
import { parseDate } from './lib/parse-date.mjs';
import { isMainModule } from './lib/is-main-module.mjs';

const CODE_ROOT = dirname(fileURLToPath(import.meta.url));
const STATES_FILE = join(CODE_ROOT, 'templates/states.yml');

export const DEFAULT_DAYS = 60;
export const MAX_DAYS = 36500;
export const DEFAULT_TARGET_STATUS = 'Discarded';
/** The status-log `source` for these transitions; a member of VALID_SOURCES in funnel-velocity.mjs. */
export const LEDGER_SOURCE = 'close-stale';
/** Every tag this script writes starts with this, which is how a reopened row is recognised. */
export const NOTE_TAG_PREFIX = 'no response (auto-closed';
const SAMPLE_SIZE = 10;

const KNOWN_FLAGS = ['--days', '--status', '--today', '--confirm', '--json', '--summary', '--help', '-h'];
const VALUE_FLAGS = ['--days', '--status', '--today'];

const USAGE = `Usage:
  node close-stale.mjs                      # dry run, JSON report
  node close-stale.mjs --summary            # dry run, human-readable report
  node close-stale.mjs --days <N>           # age cutoff in days (default ${DEFAULT_DAYS})
  node close-stale.mjs --status <state>     # target state (default ${DEFAULT_TARGET_STATUS}; any canonical state except Applied)
  node close-stale.mjs --confirm            # write the changes (default is a dry run)
  node close-stale.mjs --today <YYYY-MM-DD> # evaluate as of a fixed date
  node close-stale.mjs --help               # show this message

Only Applied rows older than the cutoff with no later signal are closed. Each
gets the note tag "${NOTE_TAG_PREFIX} YYYY-MM-DD, Nd)" and one status-log line.`;

// ── date helpers (strings in, strings out: no local-timezone arithmetic) ──

/** Whole days from one YYYY-MM-DD to another, both read at UTC midnight. */
export function daysBetween(fromIso, toIso) {
  const a = parseDate(fromIso);
  const b = parseDate(toIso);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

/** The ISO day `days` before `iso`. */
export function isoMinusDays(iso, days) {
  const d = parseDate(iso);
  if (!d) throw new RangeError(`Invalid ISO date: "${iso}".`);
  if (!Number.isSafeInteger(days) || days < 0) {
    throw new RangeError(`Days offset must be a non-negative safe integer, received "${days}".`);
  }
  const shifted = new Date(d.getTime() - days * 86_400_000);
  if (!Number.isFinite(shifted.getTime()) || shifted.getUTCFullYear() < 0 || shifted.getUTCFullYear() > 9999) {
    throw new RangeError(`Resulting cutoff date is outside ISO YYYY-MM-DD bounds (${iso} - ${days} days).`);
  }
  return shifted.toISOString().slice(0, 10);
}

/** First valid YYYY-MM-DD in a cell, or null. */
function cellDate(value) {
  const m = /\d{4}-\d{2}-\d{2}/.exec(String(value ?? ''));
  return m && isRealCalendarDate(m[0]) ? m[0] : null;
}

/** The note tag for a closure made on `today` with a `days` cutoff. */
export function noteTag(today, days) {
  return `${NOTE_TAG_PREFIX} ${today}, ${days}d)`;
}

// ── signal loaders (pure over text, so tests can drive them directly) ──

/**
 * Company cells that have an entry in data/active-interviews.md.
 *
 * @param {string} content
 * @returns {string[]}
 */
export function interviewCompanies(content) {
  return parseActiveInterviews(content).map((row) => findColumn(row, 'company'));
}

function hasInterview(company, interviewNames) {
  const key = normalizeTextKey(company);
  return interviewNames.some((name) => normalizeTextKey(name) === key
    || companiesMatchIgnoringCorporateForm(name, company));
}

/**
 * Whether data/follow-ups.md holds an open follow-up for the tracker row.
 *
 * "Open" means somebody is still working the application: a follow-up logged
 * within the cutoff window, or a `next #N` pin dated today or later that no
 * later follow-up has superseded and no `cleared` directive has retired. The
 * pin `followup-seed.mjs` writes when a row turns Applied dates a week after the
 * application, so on a stale row it is long past and does not count.
 */
export function hasOpenFollowup(num, { entries, pins, cleared }, { today, cutoff }) {
  const mine = entries.filter((e) => e.appNum === num);
  const last = mine.map((e) => e.date).filter((d) => cellDate(d)).sort().pop() ?? null;
  if (last && last >= cutoff) return true;
  const pinDate = resolveNextOverride(pins.get(num), last);
  if (pinDate && pinDate >= today && !isRetired(cleared.get(num), last)) return true;
  return false;
}

/** Fold a status-log into per-row timelines; `null` when there is no log. */
function loadTimelines(logContent, states) {
  if (!logContent) return new Map();
  return foldObservations(parseStatusLog(logContent, states).observations);
}

// ── core ──

/**
 * Classify every tracker row. Pure: no I/O and no clock read (today is injected).
 *
 * @param {string} trackerMd
 * @param {object} ctx
 * @param {string} ctx.today - YYYY-MM-DD
 * @param {number} ctx.days
 * @param {object[]} ctx.states - loadCanonicalStates() output
 * @param {string[]} [ctx.interviewCompanies]
 * @param {{entries: object[], pins: Map, cleared: Map, redirects?: Map}} [ctx.followups]
 * @param {Map<number, object[]>} [ctx.timelines] - folded status-log
 * @returns {{appliedRows: number, candidates: object[], skipped: object[], recent: number, undated: number}}
 */
export function classifyRows(trackerMd, ctx) {
  const { today, days, states } = ctx;
  const interviewNames = ctx.interviewCompanies ?? [];
  const raw = ctx.followups ?? { entries: [], pins: new Map(), cleared: new Map() };
  const timelines = ctx.timelines ?? new Map();
  const cutoff = isoMinusDays(today, days);

  const lines = String(trackerMd ?? '').split('\n');
  const options = { allowTabs: true, allowIndentation: true };
  const colmap = resolveColumns(lines, options);

  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    const row = parseTrackerRow(lines[i], colmap, options);
    if (row) rows.push({ ...row, lineIdx: i });
  }
  const numCounts = new Map();
  for (const r of rows) numCounts.set(r.num, (numCounts.get(r.num) ?? 0) + 1);

  // A reused number still owns its history, even when its row is no longer Applied.
  const homeOf = (n) => resolveRedirect(n, raw.redirects, numCounts);
  const followups = raw.redirects?.size ? {
    entries: raw.entries.map(e => ({ ...e, appNum: homeOf(e.appNum) })),
    pins: carryFollowupDirectives(raw.pins, homeOf),
    cleared: carryFollowupDirectives(raw.cleared, homeOf),
  } : raw;

  const out = { appliedRows: 0, candidates: [], skipped: [], recent: 0, undated: 0, colmap, lines };
  for (const row of rows) {
    // A legacy cell carries bold or a date (`Applied 2026-08-03`,
    // `**Applied**`): strip it the way the other tracker readers do, or the
    // row never reads as Applied and is never closed.
    if (resolveCanonicalState(stripStatusDecoration(row.status), states) !== 'Applied') continue;
    out.appliedRows++;

    const timeline = timelines.get(row.num) ?? [];
    const lastAppliedIdx = timeline.map((o) => o.to).lastIndexOf('Applied');
    // A dedup promotion anchors later transitions but cannot date the application.
    const loggedApplied = timeline.findLast(o => o.to === 'Applied' && o.dayMath && isRealCalendarDate(o.date))?.date;
    const notesApplied = parseAppliedDate(row.notes, { requireValidCalendarDate: true });
    // The date in a dated Status cell is when the row became Applied, so it
    // counts toward the latest date like the Notes one does.
    const statusApplied = cellDate(statusDateInCell(row.status));
    const referenceDate = [cellDate(row.date), notesApplied, loggedApplied, statusApplied].filter(Boolean).sort().pop() ?? null;
    if (!referenceDate) { out.undated++; continue; }

    const ageDays = daysBetween(referenceDate, today);
    // Strictly older than the cutoff: a row exactly `days` old is kept.
    if (ageDays <= days) { out.recent++; continue; }

    const info = { num: row.num, company: row.company, role: row.role, date: row.date, referenceDate, ageDays, lineIdx: row.lineIdx };
    const skip = (reason) => out.skipped.push({ ...info, reason });

    if (numCounts.get(row.num) > 1) { skip('duplicate-num'); continue; }
    if (String(row.notes ?? '').includes(NOTE_TAG_PREFIX) || timeline.some((o) => o.source === LEDGER_SOURCE)) {
      skip('previously-auto-closed'); continue;
    }
    if (hasInterview(row.company, interviewNames)) { skip('active-interview'); continue; }
    const later = lastAppliedIdx === -1
      ? timeline.filter((o) => o.to !== 'Applied' && o.date >= referenceDate)
      : timeline.slice(lastAppliedIdx + 1).filter((o) => o.to !== 'Applied');
    if (later.length > 0) { skip('status-log'); continue; }
    if (hasOpenFollowup(row.num, followups, { today, cutoff })) { skip('open-follow-up'); continue; }
    if (!splitTrackerRow(row.raw, colmap, ['status'], options)) { skip('extra-cell'); continue; }

    out.candidates.push(info);
  }
  return out;
}

/**
 * Replace one cell's value, keeping the padding around it (same rule as
 * set-status.mjs's replaceCellValue).
 */
function replaceCellValue(parts, index, value) {
  const original = parts[index] ?? '';
  const trimmed = original.trim();
  if (trimmed) {
    const start = original.indexOf(trimmed);
    parts[index] = original.slice(0, start) + value + original.slice(start + trimmed.length);
  } else if (original.length >= 2) {
    const half = Math.floor(original.length / 2);
    parts[index] = original.slice(0, half) + value + original.slice(half);
  } else {
    parts[index] = ` ${value} `;
  }
}

/**
 * Rewrite the candidate lines: Status cell -> target, tag appended to Notes.
 * Mutates and returns `lines`; touches no other line and no other cell.
 */
export function applyClosures(lines, colmap, candidates, { targetStatus, tag }) {
  for (const c of candidates) {
    const rawLine = lines[c.lineIdx];
    const separator = trackerRowSeparator(rawLine);
    const parts = splitTrackerRow(rawLine, colmap, ['status'], { allowTabs: true });
    while (parts.length <= Math.max(colmap.status, colmap.notes)) parts.push('');
    // A dated Status cell (`Applied 2026-08-03`, `Applied 2026-08-03 via
    // referral`) is often the only record of when the row was applied to, so
    // the whole cell moves to Notes before it is replaced, as
    // normalize-statuses.mjs does. It goes first, unless Notes already hold an
    // apply date: parseAppliedDate() takes the first one, and the date the
    // user wrote in Notes outranks one copied from the Status cell.
    const rawStatus = (parts[colmap.status] ?? '').trim();
    const moved = statusDateInCell(rawStatus) ? rawStatus : '';
    replaceCellValue(parts, colmap.status, targetStatus);
    const notes = (parts[colmap.notes] ?? '').trim();
    if (moved && !hasNoteEntry(notes, moved)) {
      replaceCellValue(parts, colmap.notes, parseAppliedDate(notes) ? `${notes}; ${moved}` : prependNote(notes, moved));
    }
    const existing = (parts[colmap.notes] ?? '').trim();
    if (!existing.includes(tag)) {
      replaceCellValue(parts, colmap.notes, existing && existing !== '—' && existing !== '-' ? `${existing}; ${tag}` : tag);
    }
    if (separator === '\t') {
      const closing = rawLine.trimEnd().endsWith('|');
      lines[c.lineIdx] = parts[0] + '|' + parts.slice(1, closing ? -1 : undefined).join('\t')
        + (closing ? '|' + parts.at(-1) : '');
    } else {
      lines[c.lineIdx] = parts.join('|');
    }
  }
  return lines;
}

// ── CLI ──

function fail(message, code = 2) {
  console.error(`❌ ${message}`);
  process.exit(code);
}

/**
 * The status log's size in bytes: 0 while it does not exist, null when it
 * cannot be measured.
 */
function ledgerSize(path) {
  try {
    return statSync(path).size;
  } catch (err) {
    return err?.code === 'ENOENT' ? 0 : null;
  }
}

/**
 * Contents of a file that may legitimately not exist yet.
 *
 * ENOENT is the only failure that means '' here. A user who has never logged a
 * follow-up has no data/follow-ups.md, and that absence is real information:
 * the open-follow-up gate genuinely has nothing to say about any row.
 *
 * Every OTHER failure means the file is THERE and could not be read, and ''
 * would be a lie with teeth. All three of this script's skip signals are read
 * through here — the open-follow-up gate, the active-interview gate and the
 * status-log gate — and each one skips a row by finding evidence IN the file.
 * No evidence found is indistinguishable from no file, so an unreadable
 * follow-ups file does not stop the run: it silently switches off the
 * protection and keeps closing rows. With --confirm that writes `Discarded`
 * over applications the user is still following up on, or still interviewing
 * for, which is the one outcome this script's own header promises cannot
 * happen.
 *
 * So anything that is not ENOENT ends the run. A gate that cannot be evaluated
 * is not a gate that passed.
 */
function readIfExists(path) {
  try {
    return readFileSync(path, 'utf-8');
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    // Thrown, not fail(): the caller holds the tracker lock and must release it.
    throw new Error(`cannot read ${path}: ${err.message}. This file decides which rows are skipped, `
      + 'so closing rows without it would disable that check rather than apply it.');
  }
}

function loadContext({ dataRoot, trackerPath, followupsPath, today, days, states }) {
  const interviewsPath = existsSync(join(dataRoot, 'data/active-interviews.md'))
    ? join(dataRoot, 'data/active-interviews.md')
    : join(dataRoot, 'active-interviews.md');
  const followupsMd = readIfExists(followupsPath);
  return {
    today,
    days,
    states,
    interviewCompanies: interviewCompanies(readIfExists(interviewsPath)),
    followups: {
      entries: parseFollowups(followupsMd),
      pins: parseNextOverrides(followupsMd),
      cleared: parseClearedDirectives(followupsMd),
      redirects: parseRedirects(followupsMd),
    },
    timelines: loadTimelines(readIfExists(statusLogPath(trackerPath)), states),
  };
}

function skippedByReason(skipped) {
  const counts = {};
  for (const s of skipped) counts[s.reason] = (counts[s.reason] ?? 0) + 1;
  return counts;
}

function publicRow(r) {
  const { lineIdx, ...rest } = r;
  return rest;
}

function printSummary(report) {
  const m = report.metadata;
  console.log(`\nclose-stale — ${m.confirm ? 'CONFIRMED RUN' : 'dry run'} as of ${m.today}\n`);
  console.log(`  Applied rows:            ${m.appliedRows}`);
  console.log(`  Older than ${m.days} days:      ${m.candidates + m.skipped}  (cutoff: before ${m.cutoff})`);
  console.log(`  ${m.confirm ? 'Closed' : 'Would close'} -> ${m.targetStatus}:   ${m.confirm ? m.closed : m.candidates}`);
  console.log(`  Skipped (later signal):  ${m.skipped}`);
  for (const [reason, n] of Object.entries(m.skippedByReason)) console.log(`    - ${reason}: ${n}`);
  if (m.undated) console.log(`  Applied rows with no readable date (left alone): ${m.undated}`);
  if (report.candidates.length) {
    console.log(`\n  Sample (${Math.min(SAMPLE_SIZE, report.candidates.length)} of ${report.candidates.length}, oldest first):`);
    for (const c of report.candidates.slice(0, SAMPLE_SIZE)) {
      console.log(`    #${c.num}  ${c.referenceDate}  ${c.ageDays}d  ${c.company} — ${c.role}`);
    }
  }
  if (!m.confirm && m.candidates > 0) console.log(`\n  Re-run with --confirm to close ${m.candidates} row(s).`);
  console.log('');
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });
  if (hasFlag(args, '--json') && hasFlag(args, '--summary')) fail('Choose one of --json or --summary.');
  const valueOf = (flag) => (hasFlag(args, flag) ? flagValue(args, flag) : null);

  const todayArg = valueOf('--today');
  if (todayArg !== null && !parseDate(todayArg)) fail(`--today expects YYYY-MM-DD, received "${todayArg}".`);
  const today = todayArg?.trim() ?? localToday();

  let days = DEFAULT_DAYS;
  const daysArg = valueOf('--days');
  if (daysArg !== null) {
    if (!/^\d+$/.test(daysArg) || !Number.isSafeInteger(Number(daysArg)) || Number(daysArg) < 1 || Number(daysArg) > MAX_DAYS) {
      fail(`--days expects a whole number of days between 1 and ${MAX_DAYS}, received "${daysArg}".`);
    }
    days = Number(daysArg);
  }
  try {
    isoMinusDays(today, days);
  } catch (err) {
    fail(err.message);
  }

  let states;
  try {
    states = loadCanonicalStates(STATES_FILE);
  } catch (err) {
    fail(`Cannot load canonical states from ${STATES_FILE}: ${err.message}`);
  }
  const statusArg = valueOf('--status') ?? DEFAULT_TARGET_STATUS;
  const targetStatus = resolveCanonicalState(statusArg, states);
  if (!targetStatus) {
    fail(`"${statusArg}" is not a canonical state. Valid states: ${states.map((s) => s.label).join(' · ')}`);
  }
  if (targetStatus === 'Applied') fail('--status Applied would close nothing: pick the state to move stale rows into.');

  const confirm = hasFlag(args, '--confirm');
  const dataRoot = getCareerOpsRoot();
  const trackerPath = resolveTrackerPath(dataRoot);
  // Resolved with the tracker: its symlink may move during the wait for the
  // lock, and another tracker's pins say nothing about these rows.
  const followupsPath = resolveFollowupsPath(dataRoot);
  const tag = noteTag(today, days);

  const warnings = [];
  // A follow-up log an older layout left unread may hold the pins that protect
  // a row (#9088), so a write waits until the user merges or relocates it.
  let strayLog;
  try {
    [strayLog] = strayLedgers(dataRoot, { followups: followupsPath, only: 'follow-ups.md' });
  } catch (err) {
    const why = `Cannot tell whether an unread follow-up log still protects a row: ${err.message}. Make that path readable, then run this again.`;
    if (confirm) fail(`--confirm refused: ${why}`, 2);
    warnings.push(why);
  }
  if (strayLog) {
    const why = `${strayLog.stray} is no longer read, so its follow-up pins do not protect any row; this tracker's log is ${strayLog.resolved}. `
      + 'Merge its rows there and delete it if they belong to this tracker, or set CAREER_OPS_FOLLOWUPS if it is another tracker\'s log.';
    if (confirm) fail(`--confirm refused: ${why}`, 2);
    warnings.push(why);
  }
  let report;
  if (!existsSync(trackerPath)) {
    warnings.push(`No tracker found at ${trackerPath}; nothing to close.`);
    report = buildReport({ classified: { appliedRows: 0, candidates: [], skipped: [], recent: 0, undated: 0 }, today, days, targetStatus, confirm, closed: 0, warnings, trackerPath });
  } else {
    let tx = null;
    let content;
    if (confirm) {
      try {
        tx = await openTrackerTransaction(trackerPath);
      } catch (err) {
        fail(`Cannot acquire the tracker lock: ${err.message}`, err?.code === 'LOCK_TIMEOUT' ? 4 : 2);
      }
    }
    try {
      // Read inside the try so a read failure still releases the lock.
      content = confirm ? tx.read() : readFileSync(trackerPath, 'utf-8');
      // Signals are read INSIDE the lock window on --confirm, so a status-log
      // line a concurrent set-status appends cannot be missed.
      const ctx = loadContext({ dataRoot, trackerPath, followupsPath, today, days, states });
      const classified = classifyRows(content, ctx);
      let closed = 0;
      if (classified.candidates.length && classified.colmap?.notes == null) {
        throw new Error('Tracker has no Notes column — cannot append the auto-closed tag.');
      }
      if (confirm && classified.candidates.length) {
        const newLines = applyClosures([...classified.lines], classified.colmap, classified.candidates, { targetStatus, tag });
        tx.replace(newLines.join('\n'));
        closed = classified.candidates.length;
        // The ledger line is what makes a closure an auto-close: calibrate.mjs
        // counts the row as no_response from it, and a set-status undo reads it.
        // A closure the ledger did not record is a plain Discarded row, so a
        // failed append puts the tracker back and the command fails, as
        // set-status.mjs does since #7143.
        //
        // appendLedgerRows() puts the ledger back to its old size when the
        // append fails, and throws a "could not be put back" error when that
        // truncate fails too. That error does not say whether any line landed:
        // a read-only ledger fails both calls with nothing written. The size
        // does. Every ledger writer appends inside the tracker lock, which this
        // run holds, so nothing else changes it between the two reads.
        const logPath = statusLogPath(trackerPath);
        const sizeBefore = ledgerSize(logPath);
        try {
          const text = classified.candidates
            .map((c) => `${c.num}\t${today}\tApplied\t${targetStatus}\t${LEDGER_SOURCE}\t${cell(`${days}d`)}\n`)
            .join('');
          appendLedgerRows(logPath, text);
        } catch (err) {
          // Lines did land. Putting the tracker back would leave close-stale
          // lines naming Applied rows, and the next run would skip those rows
          // for good as previously auto-closed. The rows stay closed to match.
          const sizeAfter = ledgerSize(logPath);
          if (sizeAfter === null || sizeAfter !== sizeBefore) {
            throw new Error(`Could not write the status log (${err.message}). ${closed} row(s) stay closed, because ${logPath} may now hold part or all of their ${LEDGER_SOURCE} lines. Check its last lines before running close-stale again.`);
          }
          let restored = false;
          try {
            tx.replace(content);
            restored = true;
          } catch { /* reported below */ }
          throw new Error(restored
            ? `Could not write the status log (${err.message}). The log is unchanged, so no row was closed.`
            : `Could not write the status log (${err.message}), and could not put the tracker back: ${closed} row(s) now read ${targetStatus} with no line in ${logPath}.`);
        }
      }
      report = buildReport({ classified, today, days, targetStatus, confirm, closed, warnings, trackerPath });
    } catch (err) {
      // fail() exits the process, which would skip the finally below and leave
      // the tracker lock behind until it goes stale.
      tx?.close();
      fail(err.message);
    } finally {
      tx?.close();
    }
  }

  if (hasFlag(args, '--summary')) {
    printSummary(report);
    for (const w of warnings) console.log(`⚠ ${w}`);
  } else {
    console.log(JSON.stringify(report, null, 2));
  }
}

function buildReport({ classified, today, days, targetStatus, confirm, closed, warnings, trackerPath }) {
  const candidates = [...classified.candidates].sort((a, b) => b.ageDays - a.ageDays || a.num - b.num);
  return {
    metadata: {
      today,
      days,
      cutoff: isoMinusDays(today, days),
      targetStatus,
      confirm,
      trackerPath,
      appliedRows: classified.appliedRows,
      candidates: candidates.length,
      skipped: classified.skipped.length,
      skippedByReason: skippedByReason(classified.skipped),
      recent: classified.recent,
      undated: classified.undated,
      closed,
      noteTag: noteTag(today, days),
    },
    candidates: candidates.map(publicRow),
    skipped: classified.skipped.map(publicRow),
    warnings,
  };
}
