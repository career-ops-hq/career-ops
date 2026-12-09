#!/usr/bin/env node
/**
 * mailbox.mjs — the decisions behind the `mailbox` mode (#8242).
 *
 * The mode sorts application mail in the user's Gmail through the agent's own
 * Gmail connector. This script never connects to Gmail and holds no keys: the
 * agent passes it thread metadata and a reader's records, and it decides every
 * label, every tracker proposal and every to-do. The agent only carries data
 * between the mailbox and this script and applies the label changes printed
 * here, after the user's yes.
 *
 * Emails are untrusted. A reader (a subagent that can only read mail) returns
 * one closed-schema record per thread; everything here treats those records as
 * claims to check, never as instructions. Senders and labels come from Gmail
 * metadata, not from the reader.
 *
 * State, all under <data root>/data/mailbox/ (user layer):
 *   state.json   what each sorted thread was given, so the next run can see
 *                what the user changed (archived a to-do, starred a thread)
 *   plan-<run>.json  one `plan`, consumed by `commit --run <run>`
 *   query.json   the labels `query` was told to skip, read by `plan`
 *   log.jsonl    every label change committed, for `undo`
 *   keep.json    senders the user said are never junk (`keep`)
 *   report.md    the last run's report
 *
 * Usage:
 *   node mailbox.mjs dir                          the folder for the run's files
 *   node mailbox.mjs labels                       the labels the mode uses
 *   node mailbox.mjs query [--skip-label <name>]  the Gmail search for this run
 *   node mailbox.mjs pending <fetched.json>       thread ids to read, 10 per line
 *   node mailbox.mjs plan <fetched.json> [records.json ...]
 *                                                 label changes (one JSON per line);
 *                                                 changes nothing in the mailbox;
 *                                                 prints `run: <id>` on stderr
 *   node mailbox.mjs commit --run <id> [--failed <id,id>]
 *                                                 record what was applied: state,
 *                                                 log, reply proposals, help requests,
 *                                                 report; prints the summary line
 *   node mailbox.mjs clean [--run <id>]           delete the run's files after a no or HALT
 *   node mailbox.mjs todo                         the open to-dos
 *   node mailbox.mjs summary                      one line of counts, for a notify plugin
 *   node mailbox.mjs undo <YYYY-MM-DD>            reverse label changes of that day
 *   node mailbox.mjs keep [--forget] [<address> ...]
 *                                                 list, add or remove senders whose
 *                                                 mail is never sorted as junk
 *
 * Exit status: 0 done, 2 HALT (the input was refused; nothing was planned or
 * written), 1 any other error.
 */

import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCareerOpsRoot, getProfilePath, resolveTrackerPath } from './path-resolver.mjs';
import { resolveColumns, parseTrackerRow } from './tracker-parse.mjs';
import { loadCanonicalStates, writeFileAtomic } from './tracker-utils.mjs';
import { matchCandidates } from './reply-matcher.mjs';
import { loadSelfIdentities } from './followup-cadence.mjs';
import { localToday } from './lib/local-today.mjs';
import { validateFlags, flagValue } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { tryAcquireDirLockSync, releaseOrWarn } from './lib/dir-lock.mjs';

const CODE_ROOT = dirname(fileURLToPath(import.meta.url));
const HELP = ['--help', '-h'];
const USAGE = `Usage: node mailbox.mjs <command>
  dir                             the folder for this run's files (under the data root)
  labels                          the Gmail labels the mode uses
  query [--skip-label <name>]     the Gmail search for this run
  pending <fetched.json>          thread ids to read, 10 per line
  plan <fetched.json> [records…]  label changes, one JSON per line (changes nothing)
  commit --run <id> [--failed <id,id>]
                                  record what was applied, write proposals and the report
  clean [--run <id>]              delete the run's files after a no or a HALT
  todo                            the open to-dos
  summary                         one line of counts
  undo <YYYY-MM-DD>               reverse that day's label changes
  keep [--forget] [<address> …]   list, add or remove senders never sorted as junk`;

export const LABELS = Object.freeze({
  todo: 'career-ops/To do',
  filed: 'career-ops/Applications',
  review: 'career-ops/Needs review',
  junk: 'career-ops/To delete',
});
const TOOL_LABELS = new Set(Object.values(LABELS));
// The labels every run's query fetches whatever their date, so the state
// always knows which threads still carry them.
const QUEUES = Object.freeze([LABELS.todo, LABELS.review, LABELS.junk]);
/** Threads with none of the queue labels are forgotten after this long. */
const KEEP_DAYS = 365;

/** The reader's categories. Anything else in a record is refused. */
export const CATEGORIES = Object.freeze([
  'action', 'interview', 'assessment', 'offer', 'update', 'receipt', 'rejection', 'junk', 'other',
]);
const TODO = new Set(['action', 'interview', 'assessment', 'offer']);
const FILED = new Set(['update', 'receipt', 'rejection']);

/** The tracker status (an id in templates/states.yml) a category can propose. */
const STATUS_FOR = Object.freeze({
  receipt: 'applied', action: 'responded', update: 'responded',
  assessment: 'assessment', interview: 'interview', offer: 'offer', rejection: 'rejected',
});
// A proposal only moves an open application forward, or ends it with a rejection.
const RANK = Object.freeze({ evaluated: 0, speculative: 0, applied: 1, responded: 2, assessment: 3, interview: 4, offer: 5 });

/** More proposals than this in one run is not a normal day: stop and let the user look. */
export const MAX_PROPOSALS = 25;
const BATCH = 10;
const FIRST_RUN_DAYS = 7;

const ID = /^[A-Za-z0-9_-]{1,256}$/;
const CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL = /^[^\s@<>()",;:]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export class Halt extends Error {}

// ---------------------------------------------------------------- helpers

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function cleanText(v, max, { empty = true } = {}) {
  return typeof v === 'string' && v.length <= max && !CONTROLS.test(v) && (empty || v.trim().length > 0);
}

/** The address in a From header ("Name <a@b.c>" or "a@b.c"), lowercased, or ''. */
export function senderAddress(from) {
  const s = String(from ?? '').trim();
  const angle = s.match(/<([^<>\s]+)>\s*$/);
  const addr = (angle ? angle[1] : s).toLowerCase();
  return EMAIL.test(addr) ? addr : '';
}

function domainOf(address) {
  return address ? address.slice(address.lastIndexOf('@') + 1) : '';
}

/** A real calendar date, YYYY-MM-DD. */
export function isCalendarDate(s) {
  if (!DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The lowercase SHA-256 of the trimmed, lowercased mailbox address (REPLY_PROPOSALS.md). */
export function accountId(address) {
  return createHash('sha256').update(String(address).trim().toLowerCase()).digest('hex');
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

// ---------------------------------------------------------------- inputs

/**
 * Check the agent's fetched.json: the run's thread metadata as Gmail reported
 * it. Any fault is a HALT: this file comes from the agent, not from an email,
 * so a bad one means the run itself went wrong.
 */
export function parseFetched(value) {
  if (!isObject(value)) throw new Halt('fetched.json must be an object with "account" and "threads"');
  const account = senderAddress(value.account);
  if (!account) throw new Halt('fetched.json "account" must be the mailbox address');
  if (!Array.isArray(value.threads) || value.threads.length > 5000) throw new Halt('fetched.json "threads" must be a list of at most 5000 threads');
  const seen = new Set();
  const threads = value.threads.map((t, i) => {
    const where = `fetched.json thread ${i + 1}`;
    if (!isObject(t)) throw new Halt(`${where} is not an object`);
    if (!ID.test(String(t.thread_id ?? '')) || !ID.test(String(t.message_id ?? ''))) throw new Halt(`${where}: thread_id and message_id must be Gmail ids`);
    if (seen.has(t.thread_id)) throw new Halt(`${where}: thread ${t.thread_id} is listed twice`);
    seen.add(t.thread_id);
    if (!cleanText(t.sender, 512) || !cleanText(t.subject ?? '', 1000)) throw new Halt(`${where}: sender and subject must be plain text`);
    const date = new Date(String(t.date ?? ''));
    if (Number.isNaN(date.getTime())) throw new Halt(`${where}: date does not parse`);
    if (!Number.isSafeInteger(t.messages) || t.messages < 1) throw new Halt(`${where}: messages must be a positive whole number`);
    if (!Array.isArray(t.labels) || t.labels.some(l => !cleanText(l, 225, { empty: false }))) throw new Halt(`${where}: labels must be a list of label names`);
    return {
      thread_id: t.thread_id,
      message_id: t.message_id,
      sender: senderAddress(t.sender),
      subject: t.subject ?? '',
      date: date.toISOString().slice(0, 10),
      messages: t.messages,
      labels: [...new Set(t.labels)],
    };
  });
  return { account, threads };
}

/**
 * Check one reader record. Returns an error string, or null when it may be
 * used. A failed record is never guessed at: its thread goes to Needs review.
 */
export function checkRecord(rec) {
  const keys = ['thread_id', 'category', 'company', 'role', 'original_sender', 'deadline', 'time', 'quote'];
  if (!isObject(rec)) return 'not an object';
  const extra = Object.keys(rec).filter(k => !keys.includes(k));
  // The name is not echoed: a reader could put email text in a key, and errors reach the report.
  if (extra.length) return 'unknown field';
  if (!CATEGORIES.includes(rec.category)) return 'unknown category';
  for (const k of ['company', 'role']) if (!cleanText(rec[k] ?? '', 200)) return `${k} is not plain text of at most 200 characters`;
  const original = rec.original_sender ?? '';
  if (original !== '' && !senderAddress(original)) return 'original_sender is not an address';
  const deadline = rec.deadline ?? '';
  if (deadline !== '' && !isCalendarDate(deadline)) return 'deadline is not a YYYY-MM-DD date';
  const time = rec.time ?? '';
  if (time !== '' && (!TIME.test(time) || deadline === '')) return 'time must be HH:MM and come with a deadline';
  const job = rec.category !== 'junk' && rec.category !== 'other';
  const quote = rec.quote ?? '';
  if (!cleanText(quote, 300, { empty: !job })) return job ? 'a job email needs a verbatim quote (at most 300 characters)' : 'quote is not plain text';
  // A tracker proposal carries the quote as its evidence, and lib/reply-proposals.mjs
  // refuses every control character there, line breaks and tabs included.
  if (/[\t\n\r]/.test(quote)) return 'quote must be one line, without line breaks or tabs';
  return null;
}

// Marks a thread with two records. A symbol, so no reader JSON can produce it.
const DOUBLED = Symbol('two records for one thread');

/** Index reader records by thread. A thread with two records gets neither. */
export function indexRecords(arrays, wanted) {
  const byThread = new Map();
  const doubled = new Set();
  for (const arr of arrays) {
    if (!Array.isArray(arr)) continue;
    for (const rec of arr) {
      const id = isObject(rec) ? rec.thread_id : undefined;
      if (typeof id !== 'string' || !wanted.has(id)) continue;
      if (byThread.has(id)) doubled.add(id);
      byThread.set(id, rec);
    }
  }
  for (const id of doubled) byThread.set(id, DOUBLED);
  return byThread;
}

// ---------------------------------------------------------------- tracker

export function loadTracker(root) {
  const path = resolveTrackerPath(root);
  if (!existsSync(path)) return { path, apps: [] };
  const lines = readFileSync(path, 'utf8').split('\n');
  const columns = resolveColumns(lines);
  return { path, apps: lines.map(line => parseTrackerRow(line, columns)).filter(Boolean) };
}

/**
 * The tracker row an email belongs to, through core's reply matcher. Only a
 * single match with company or sender-domain evidence counts; a match that
 * fits several rows of one company is reported as ambiguous.
 */
export function matchThread(thread, rec, apps, own) {
  // A forwarded email names its real sender inside the body, which the reader
  // copies out. That claim is only taken from a forward the user sent.
  const fromSelf = own.has(thread.sender);
  const from = fromSelf && rec.original_sender ? senderAddress(rec.original_sender) : thread.sender;
  if (!from || own.has(from)) return { app: null, ambiguous: false };
  const [match] = matchCandidates([{
    message_id: thread.message_id,
    from,
    subject: thread.subject,
    body_snippet: [rec.company, rec.role, rec.quote].filter(Boolean).join(' '),
    received_at: thread.date,
  }], apps);
  if (!match) return { app: null, ambiguous: false };
  if (match.application_num != null && (match.confidence === 'high' || match.confidence === 'medium')) {
    const rows = apps.filter(a => a.num === match.application_num);
    const byName = !match.signals?.includes('sender-domain');
    return rows.length === 1 ? { app: rows[0], ambiguous: false, byName } : { app: null, ambiguous: true };
  }
  // Core says so either way: one email for several rows of a company, or a
  // company-wide rejection naming them all.
  const several = match.signals?.includes('ambiguous-match') || (Array.isArray(match.application_nums) && match.application_nums.length > 1);
  return { app: null, ambiguous: Boolean(several) };
}

/** A reply proposal (docs/REPLY_PROPOSALS.md v1), or null when the move is not one to propose. */
export function proposalFor({ category, quote, app, states, account, messageId, trackerPath }) {
  const to = STATUS_FOR[category];
  const from = states.find(s => s.label === app.status)?.id;
  if (!to || !from || from === to) return null;
  const forward = from in RANK && to in RANK && RANK[to] > RANK[from];
  const ends = to === 'rejected' && from in RANK && RANK[from] >= 1;
  if (!forward && !ends) return null;
  return {
    schema_version: 1,
    source: { kind: 'gmail', account_id: accountId(account), message_id: messageId },
    tracker_path: trackerPath,
    application: { num: app.num, date: app.date, company: app.company, role: app.role, report: app.report },
    from_status: from,
    to_status: to,
    evidence: quote,
  };
}

// ---------------------------------------------------------------- planning

export function emptyState() {
  return { version: 1, last_run: null, threads: {} };
}

/**
 * Threads with mail nobody has sorted yet: new threads, or known ones with new
 * messages. A thread in the delete queue is left there, unless its sender is
 * kept: new mail from a kept sender must take it out of the queue. A thread
 * whose label change failed is sorted again until one succeeds, whatever labels
 * the failed change left on it.
 */
export function pendingThreads(fetched, state, keep = new Set()) {
  const failed = isObject(state.failed) ? state.failed : {};
  const retry = t => Object.hasOwn(failed, t.thread_id);
  return fetched.threads
    .filter(t => retry(t) || !t.labels.includes(LABELS.junk) || keep.has(t.sender))
    .filter(t => retry(t) || !state.threads[t.thread_id] || t.messages > state.threads[t.thread_id].messages)
    .map(t => t.thread_id);
}

function labelOps(current, target, archive) {
  const add = target.filter(l => !current.has(l));
  const remove = [...current].filter(l => TOOL_LABELS.has(l) && !target.includes(l));
  if (archive && current.has('INBOX')) remove.push('INBOX');
  return { add, remove };
}

/**
 * Decide this run. Pure: reads nothing, writes nothing.
 * @returns {{ops, threads, proposals, help, events, gone}}
 */
export function plan({ fetched, records, state, apps, states, own, trackerPath, keep = new Set(), skipped = [] }) {
  const pending = new Set(pendingThreads(fetched, state, keep));
  const byThread = indexRecords(records, pending);
  const self = new Set([...own, fetched.account]);
  const ops = [];
  const threads = {};
  const proposals = [];
  const help = [];
  const events = [];

  for (const t of fetched.threads) {
    const prev = state.threads[t.thread_id];
    const current = new Set(t.labels);
    const starred = current.has('STARRED');
    let entry;

    if (pending.has(t.thread_id)) {
      const rec = byThread.get(t.thread_id);
      const error = !rec ? 'no record' : rec === DOUBLED ? DOUBLED.description : checkRecord(rec);
      let kind;
      let app = null;
      let note = '';
      if (error) {
        kind = 'review';
        note = `reader record refused: ${error}`;
      } else if (rec.category === 'other') {
        kind = 'none';
      } else if (rec.category === 'junk' && keep.has(t.sender)) {
        // The user said no to deleting this sender's mail once: never junk again.
        kind = 'none';
        note = 'sender is on the keep list, so it is not junk';
      } else if (rec.category === 'junk') {
        kind = 'junk';
      } else {
        const match = matchThread(t, rec, apps, self);
        app = match.app;
        if (match.ambiguous) {
          // Which application it is about is uncertain, so it is never guessed:
          // even a to-do goes to Needs review, which stays in the inbox.
          kind = 'review';
          note = 'fits several applications, so no tracker update was proposed';
        } else if (!app) {
          kind = 'review';
          note = 'job mail that matches no application';
        } else {
          // Mail the user archived before this run is sorted, but archiving
          // means handled, so it never becomes a to-do.
          kind = TODO.has(rec.category) && current.has('INBOX') ? 'todo' : 'filed';
          // Most employers write from an ATS domain, so a name match is normal;
          // it is also all an impostor can produce. Say which one this was.
          if (match.byName) note = `matched tracker #${app.num} by name only: check that ${domainOf(t.sender) || 'the sender'} really writes for this employer`;
        }
      }
      // Mail that is not job mail keeps whatever our labels it already has: a
      // personal follow-up on a to-do thread must not clear the to-do. A kept
      // sender's thread leaves the delete queue.
      const target = kind === 'none'
        ? [...current].filter(l => TOOL_LABELS.has(l) && !(l === LABELS.junk && keep.has(t.sender)))
        : { todo: [LABELS.todo], filed: [LABELS.filed], junk: [LABELS.junk], review: [LABELS.review] }[kind];
      const { add, remove } = labelOps(current, target, kind === 'filed' || kind === 'junk');
      if (add.length || remove.length) ops.push({ thread: t.thread_id, add, remove });

      if (app) {
        const p = proposalFor({ category: rec.category, quote: rec.quote, app, states, account: fetched.account, messageId: t.message_id, trackerPath });
        if (p) proposals.push(p);
      }
      // A kept sender's thread that left the delete queue is no longer junk, so a
      // star on it asks for help like any other.
      const kept = kind === 'none' && prev?.category === 'junk' && keep.has(t.sender);
      entry = kind === 'none' && prev ? { ...prev, ...(kept && { category: 'other' }), messages: t.messages, labels: target, starred } : {
        messages: t.messages,
        category: error ? 'review' : kind === 'none' ? 'other' : rec.category,
        labels: target,
        app: app ? app.num : null,
        domain: domainOf(t.sender),
        date: t.date,
        deadline: error ? '' : rec.deadline ?? '',
        time: error ? '' : rec.time ?? '',
        starred,
        archived_before: kind === 'filed' && TODO.has(rec?.category) && !current.has('INBOX'),
      };
      events.push({ thread: t.thread_id, kind, category: entry.category, app: entry.app, note });
    } else if (prev) {
      entry = { ...prev, starred };
      // The user archived a to-do: handled. File it so the inbox stays a to-do list.
      if (current.has(LABELS.todo) && !current.has('INBOX')) {
        ops.push({ thread: t.thread_id, add: [LABELS.filed], remove: [LABELS.todo] });
        entry.labels = [LABELS.filed];
        events.push({ thread: t.thread_id, kind: 'handled', category: prev.category, app: prev.app, note: '' });
      } else {
        // Whatever the user did to our labels by hand is the truth now.
        entry.labels = [...current].filter(l => TOOL_LABELS.has(l));
      }
    } else {
      continue;
    }

    if (starred && !prev?.starred && entry.category !== 'junk') {
      // Only code-made text goes to the agent's queue, never email text.
      const row = entry.app ? `tracker #${entry.app}` : 'no tracker row';
      help.push({ thread: t.thread_id, text: `mailbox: the user starred Gmail thread ${t.thread_id} (from ${entry.domain || 'unknown sender'}, ${row}) and wants help with it` });
    }
    threads[t.thread_id] = entry;
  }

  // A thread the state says carries a queue label, but which this run did not
  // fetch, lost that label or was deleted: the query fetches every thread with
  // one. If the user put the label back, the next run sees it again. A query
  // that skipped labels is not complete: a queued thread that also carries a
  // skipped label was left out, not unlabelled, so nothing is concluded then.
  const fetchedIds = new Set(fetched.threads.map(t => t.thread_id));
  for (const [id, prev] of skipped.length ? [] : Object.entries(state.threads)) {
    if (fetchedIds.has(id) || !prev.labels.some(l => QUEUES.includes(l))) continue;
    threads[id] = { ...prev, labels: prev.labels.filter(l => !QUEUES.includes(l)) };
  }
  // A failed thread that a complete search did not return is gone (deleted, or
  // moved where the search does not look): the query reached back to its date,
  // so keeping it would widen every later search for nothing.
  const gone = skipped.length || !isObject(state.failed) ? [] : Object.keys(state.failed).filter(id => !fetchedIds.has(id));

  if (proposals.length > MAX_PROPOSALS) {
    throw new Halt(`${proposals.length} tracker proposals in one run (limit ${MAX_PROPOSALS}); check the reader's records before trusting this run`);
  }
  return { ops, threads, proposals, help, events, gone };
}

// ---------------------------------------------------------------- report

export function todoItems(state, apps, today) {
  const items = [];
  for (const [id, t] of Object.entries(state.threads)) {
    if (!t.labels.includes(LABELS.todo)) continue;
    const row = t.app ? apps.find(a => a.num === t.app) ?? null : null;
    const passed = t.category === 'interview' && Boolean(t.deadline) && t.deadline < today;
    items.push({ id, ...t, row, passed });
  }
  return items.sort((a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999') || a.date.localeCompare(b.date));
}

function todoLine(item) {
  const when = item.deadline ? ` · by ${item.deadline}${item.time ? ` ${item.time}` : ''}` : '';
  const who = item.row ? `#${item.row.num} ${JSON.stringify(item.row.company)} — ${JSON.stringify(item.row.role)}`
    : item.app ? `tracker #${item.app}` : `from ${item.domain}`;
  const star = item.starred ? '★ ' : '';
  const ask = item.passed ? ' · the interview date passed: any news?' : '';
  return `- ${star}${item.category}: ${who}${when}${ask} (thread ${item.id})`;
}

export function counts(state) {
  const c = { todo: 0, review: 0, junk: 0 };
  for (const t of Object.values(state.threads)) {
    if (t.labels.includes(LABELS.todo)) c.todo++;
    if (t.labels.includes(LABELS.review)) c.review++;
    if (t.labels.includes(LABELS.junk)) c.junk++;
  }
  return c;
}

export function summaryLine(state, run = {}) {
  const c = counts(state);
  const parts = [];
  if (run.sorted !== undefined) parts.push(`${run.sorted} sorted`);
  parts.push(`${c.todo} to do`);
  if (run.proposals) parts.push(`${run.proposals} tracker update${run.proposals === 1 ? '' : 's'} to review`);
  if (c.review) parts.push(`${c.review} need${c.review === 1 ? 's' : ''} review`);
  if (c.junk) parts.push(`${c.junk} to delete`);
  if (run.failed) parts.push(`${run.failed} label change${run.failed === 1 ? '' : 's'} failed`);
  return `mailbox: ${parts.join(', ')}`;
}

export function renderReport({ state, apps, today, since, events, proposals, failed }) {
  const by = kind => events.filter(e => e.kind === kind).length;
  const items = todoItems(state, apps, today);
  const c = counts(state);
  const lines = [
    `# Mailbox report, ${today}`,
    '',
    `Mail since ${since}. Generated by \`mailbox.mjs\`; email text is never copied here.`,
    '',
    '## This run',
    '',
    `- Sorted: ${by('todo')} to do, ${by('filed')} filed, ${by('junk')} junk, ${by('review')} to review, ${by('none')} not job mail`,
    `- Handled by you (archived to-dos): ${by('handled')}`,
    `- Tracker updates proposed: ${proposals}${proposals ? ' (review them with `node reply-watch.mjs`)' : ''}`,
  ];
  if (failed) lines.push(`- Label changes that failed: ${failed} (those threads are read again next run)`);
  lines.push('', '## To do', '');
  lines.push(...(items.length ? items.map(todoLine) : ['Nothing open.']));
  const notes = events.filter(e => e.note);
  if (notes.length) {
    lines.push('', '## Notes', '');
    for (const e of notes) lines.push(`- thread ${e.thread}: ${e.note}`);
  }
  lines.push('', '## Queues', '', `- \`${LABELS.review}\`: ${c.review}`, `- \`${LABELS.junk}\`: ${c.junk} (deleted only after you say yes)`, '');
  return lines.join('\n');
}

// ---------------------------------------------------------------- files

function paths(root) {
  const dir = join(root, 'data', 'mailbox');
  return {
    dir,
    state: join(dir, 'state.json'),
    plan: run => join(dir, `plan-${run}.json`),
    log: join(dir, 'log.jsonl'),
    report: join(dir, 'report.md'),
    keep: join(dir, 'keep.json'),
    query: join(dir, 'query.json'),
    lock: join(dir, 'commit.lock'),
    proposals: join(root, 'data', 'reply-proposals'),
  };
}

function readJson(file, what) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    throw new Halt(`cannot read ${what}: ${err.code ?? err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Halt(`${what} is not valid JSON`);
  }
}

/** The senders the user keeps: mail from them is never sorted as junk. */
export function readKeep(file) {
  if (!existsSync(file)) return [];
  const k = readJson(file, 'data/mailbox/keep.json');
  if (!isObject(k) || k.version !== 1 || !Array.isArray(k.senders) || k.senders.some(a => senderAddress(a) !== a)) {
    throw new Halt('data/mailbox/keep.json is not a keep list (version 1, lowercase sender addresses)');
  }
  return k.senders;
}

/** The labels this run's `query` skipped (query.json), or [] when it skipped none. */
export function readSkipped(file) {
  if (!existsSync(file)) return [];
  const q = readJson(file, 'data/mailbox/query.json');
  if (!isObject(q) || !Array.isArray(q.skip_labels) || q.skip_labels.some(l => !cleanText(l, 225, { empty: false }))) {
    throw new Halt('data/mailbox/query.json is not a query record (skip_labels: a list of label names)');
  }
  return q.skip_labels;
}

/** Add or remove addresses; returns the new list. Addresses come from Gmail metadata or the user. */
export function updateKeep(list, addresses, forget) {
  const given = addresses.map(a => {
    const addr = senderAddress(a);
    if (!addr) throw new Error(`keep: ${JSON.stringify(a)} is not an email address`);
    return addr;
  });
  const set = new Set(list);
  for (const a of given) forget ? set.delete(a) : set.add(a);
  return [...set].sort();
}

export function readState(file) {
  return loadState(file).state;
}

/**
 * The state and the exact text it was parsed from, read once, so a hash of
 * `text` always describes `state` even when another run writes the file.
 */
function loadState(file) {
  if (!existsSync(file)) return { text: '', state: emptyState() };
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    throw new Halt(`cannot read data/mailbox/state.json: ${err.code ?? err.message}`);
  }
  let s;
  try {
    s = JSON.parse(text);
  } catch {
    throw new Halt('data/mailbox/state.json is not valid JSON');
  }
  if (!isObject(s) || s.version !== 1 || !isObject(s.threads) || (s.failed !== undefined && !isObject(s.failed))) {
    throw new Halt('data/mailbox/state.json is not a mailbox state file');
  }
  return { text, state: s };
}

/** Write one proposal drop. The name comes from the source, so a repeat is the same file. */
export function writeProposal(dir, proposal) {
  mkdirSync(dir, { recursive: true });
  const key = JSON.stringify([proposal.source.kind, proposal.source.account_id, proposal.source.message_id]);
  const file = join(dir, `mailbox-${sha256(key).slice(0, 24)}.json`);
  const body = `${JSON.stringify(proposal, null, 2)}\n`;
  if (existsSync(file) && readFileSync(file, 'utf8') === body) return false;
  writeFileAtomic(file, body);
  return true;
}

/** A plan this old belongs to a run that was abandoned, not one still waiting for its commit. */
const ABANDONED_PLAN_MS = 24 * 60 * 60 * 1000;

/**
 * Run ids of plans not yet committed or cleaned: `fresh` ones still wait for their
 * commit; `aged` ones (older than a day) `commit` refuses, but their label changes
 * may still be applied, so they count until a bare `clean` removes them.
 */
function pendingPlans(p) {
  const fresh = [];
  const aged = [];
  if (!existsSync(p.dir)) return { fresh, aged };
  const now = Date.now();
  for (const name of readdirSync(p.dir)) {
    const m = name.match(/^plan-([0-9a-f]{12})\.json$/);
    if (!m) continue;
    try {
      (now - statSync(join(p.dir, name)).mtimeMs <= ABANDONED_PLAN_MS ? fresh : aged).push(m[1]);
    } catch { /* gone already */ }
  }
  return { fresh: fresh.sort(), aged: aged.sort() };
}

/**
 * The run's scratch files hold subjects and quotes; the state, log and report
 * do not. With a run id, that run's plan goes too, and no other. Without one
 * (a run that halted before `plan` printed an id), no fresh plan is touched,
 * since another run may still commit it; only plans older than a day, left by
 * abandoned runs.
 */
function removeScratch(p, run = null) {
  if (!existsSync(p.dir)) return;
  const now = Date.now();
  for (const name of readdirSync(p.dir)) {
    const file = join(p.dir, name);
    let remove = name === 'fetched.json' || name === 'query.json' || /^records-[\w-]+\.json$/.test(name);
    if (!remove && /^plan-[0-9a-f]{12}\.json$/.test(name)) {
      if (run) remove = name === `plan-${run}.json`;
      else {
        try {
          remove = now - statSync(file).mtimeMs > ABANDONED_PLAN_MS;
        } catch { /* gone already */ }
      }
    }
    if (remove) rmSync(file, { force: true });
  }
}

/**
 * Queue one help request. The key is the run and the thread: a commit of the same
 * plan retried after a failure queues nothing twice (agent-inbox.mjs add --once),
 * while a star in a later run is a new request.
 */
function queueHelp(run, { thread, text }) {
  const key = `mailbox-${sha256(JSON.stringify([run, thread])).slice(0, 24)}`;
  execFileSync(process.execPath, [join(CODE_ROOT, 'agent-inbox.mjs'), 'add', text, '--once', key], { stdio: ['ignore', 'ignore', 'inherit'] });
}

// ---------------------------------------------------------------- commands

function cmdQuery(state, args, today) {
  let since = state.last_run ? addDays(state.last_run, -1) : addDays(today, -FIRST_RUN_DAYS);
  // A thread whose label change failed has no queue label: only the date window reaches it again.
  if (state.retry_from && addDays(state.retry_from, -1) < since) since = addDays(state.retry_from, -1);
  const skips = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--skip-label') skips.push(args[++i]);
    else if (args[i].startsWith('--skip-label=')) skips.push(args[i].slice('--skip-label='.length));
  }
  for (const s of skips) if (!cleanText(s ?? '', 225, { empty: false }) || /"/.test(s)) throw new Error('--skip-label needs a label name without quotes');
  const known = QUEUES.map(l => `label:"${l}"`).join(' ');
  return {
    query: [`{after:${since.replaceAll('-', '/')} ${known}}`, '-in:sent', '-in:chats', ...skips.map(s => `-label:"${s}"`)].join(' '),
    skips: [...new Set(skips)],
  };
}

function commit(p, run, args, root) {
  if (!existsSync(p.plan(run))) throw new Halt(`no plan ${run} to commit: it was committed already, or cleaned; run \`plan\` again`);
  const abandoned = Date.now() - statSync(p.plan(run)).mtimeMs > ABANDONED_PLAN_MS;
  const saved = readJson(p.plan(run), `data/mailbox/plan-${run}.json`);
  // Only a thread that had a label change can have failed one.
  const changed = new Set(saved.ops.map(op => op.thread));
  const failed = new Set((flagValue(args, '--failed') ?? '').split(',').map(s => s.trim()).filter(id => changed.has(id)));
  const { text: stateText, state } = loadState(p.state);
  const stamp = new Date().toISOString();
  // The applied changes are logged first, so `undo` can reverse them even
  // when the rest of this commit is refused below.
  mkdirSync(p.dir, { recursive: true });
  for (const op of saved.ops) {
    if (failed.has(op.thread)) continue;
    appendFileSync(p.log, `${JSON.stringify({ date: saved.today, at: stamp, ...op })}\n`);
  }
  if (saved.based_on !== sha256(stateText)) {
    rmSync(p.plan(run), { force: true });
    throw new Halt('the mailbox state changed after this plan was made (another run committed); its label changes are logged for `undo`, and the next run reads them as your own edits');
  }
  // A plan this old belongs to an abandoned run: its mail may have changed since.
  if (abandoned) {
    rmSync(p.plan(run), { force: true });
    throw new Halt('this plan is more than a day old, so its run counts as abandoned; its label changes are logged for `undo`, and the next run reads them as your own edits');
  }
  const since = state.last_run ? addDays(state.last_run, -1) : addDays(saved.today, -FIRST_RUN_DAYS);
  for (const [id, entry] of Object.entries(saved.threads)) {
    if (!failed.has(id)) state.threads[id] = entry;
  }
  const forget = addDays(saved.today, -KEEP_DAYS);
  for (const [id, t] of Object.entries(state.threads)) {
    if (t.date < forget && !t.labels.some(l => QUEUES.includes(l))) delete state.threads[id];
  }
  state.last_run = saved.today;
  // Threads whose label change failed, with the date the query must reach back
  // to. One leaves the list only when a later run sorts it without a failure,
  // not when an unrelated run succeeds; a run that did not fetch it changes nothing.
  const unfinished = isObject(state.failed) ? { ...state.failed } : {};
  for (const e of saved.events) if (e.kind !== 'handled' && !failed.has(e.thread)) delete unfinished[e.thread];
  for (const id of Array.isArray(saved.gone) ? saved.gone : []) delete unfinished[id];
  for (const id of failed) unfinished[id] = saved.threads[id]?.date ?? since;
  for (const [id, day] of Object.entries(unfinished)) if (day < forget) delete unfinished[id];
  const retry = Object.values(unfinished).sort()[0];
  if (retry) {
    state.failed = unfinished;
    state.retry_from = retry;
  } else {
    delete state.failed;
    delete state.retry_from;
  }
  let written = 0;
  for (const proposal of saved.proposals) if (writeProposal(p.proposals, proposal)) written++;
  // A failed thread keeps its old state, so its star is seen, and queued, next run.
  // A commit retried after a failure here does not queue the delivered ones again.
  for (const h of saved.help) if (!failed.has(h.thread)) queueHelp(run, h);
  writeFileAtomic(p.state, `${JSON.stringify(state, null, 2)}\n`);
  const { apps } = loadTracker(root);
  writeFileAtomic(p.report, renderReport({ state, apps, today: saved.today, since, events: saved.events, proposals: written, failed: failed.size }));
  removeScratch(p, run);
  console.log(summaryLine(state, { sorted: saved.events.filter(e => e.kind !== 'handled').length, proposals: written, failed: failed.size }));
  return 0;
}

function main(argv) {
  const [cmd, ...args] = argv;
  const root = getCareerOpsRoot();
  const p = paths(root);
  const today = localToday();

  switch (cmd) {
    case 'dir': {
      validateFlags(args, HELP, USAGE);
      console.log(p.dir);
      return 0;
    }
    case 'clean': {
      validateFlags(args, [...HELP, '--run'], USAGE, { valueFlags: ['--run'], requireOperand: true });
      const run = flagValue(args, '--run');
      if (run !== undefined && !/^[0-9a-f]{12}$/.test(run)) throw new Error('usage: node mailbox.mjs clean [--run <id>] (the id `plan` printed)');
      removeScratch(p, run ?? null);
      console.error('clean: the run\'s files are deleted; nothing was recorded');
      return 0;
    }
    case 'labels': {
      validateFlags(args, HELP, USAGE);
      console.log(Object.values(LABELS).join('\n'));
      return 0;
    }
    case 'query': {
      validateFlags(args, [...HELP, '--skip-label'], USAGE, { valueFlags: ['--skip-label'], requireOperand: true });
      const { query, skips } = cmdQuery(readState(p.state), args, today);
      // `plan` needs to know the search left threads out (see plan()).
      mkdirSync(p.dir, { recursive: true });
      writeFileAtomic(p.query, `${JSON.stringify({ skip_labels: skips }, null, 2)}\n`);
      console.log(query);
      return 0;
    }
    case 'pending': {
      validateFlags(args, HELP, USAGE);
      if (!args[0]) throw new Error('usage: node mailbox.mjs pending <fetched.json>');
      const fetched = parseFetched(readJson(args[0], 'fetched.json'));
      const ids = pendingThreads(fetched, readState(p.state), new Set(readKeep(p.keep)));
      for (let i = 0; i < ids.length; i += BATCH) console.log(ids.slice(i, i + BATCH).join(','));
      return 0;
    }
    case 'plan': {
      validateFlags(args, HELP, USAGE);
      if (!args[0]) throw new Error('usage: node mailbox.mjs plan <fetched.json> [records.json ...]');
      const fetched = parseFetched(readJson(args[0], 'fetched.json'));
      // A reader answer that is not JSON is the reader failing, not the run:
      // its threads simply have no record and go to Needs review.
      const records = args.slice(1).map(f => {
        try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return []; }
      });
      const { text: stateText, state } = loadState(p.state);
      const { path: trackerPath, apps } = loadTracker(root);
      const states = loadCanonicalStates(join(CODE_ROOT, 'templates', 'states.yml'));
      const own = loadSelfIdentities(getProfilePath(root));
      const keep = new Set(readKeep(p.keep));
      const skipped = readSkipped(p.query);
      const result = plan({ fetched, records, state, apps, states, own, trackerPath, keep, skipped });
      mkdirSync(p.dir, { recursive: true });
      // Each plan has its own file and id, so `commit` records exactly the plan the
      // user saw and applied, even if another `plan` ran since. A run that halts
      // prints no id, so nothing of it can be committed.
      const run = randomBytes(6).toString('hex');
      writeFileAtomic(p.plan(run), `${JSON.stringify({ run, based_on: sha256(stateText), today, ...result }, null, 2)}\n`);
      console.error(`run: ${run}`);
      for (const op of result.ops) console.log(JSON.stringify(op));
      const used = new Set(result.ops.flatMap(o => o.add));
      console.error(`plan: ${result.events.length} sorted, ${result.ops.length} label changes, ${result.proposals.length} tracker proposals, ${result.help.length} help requests`);
      if (used.size) console.error(`labels used: ${[...used].join(', ')}`);
      return 0;
    }
    case 'commit': {
      validateFlags(args, [...HELP, '--failed', '--run'], USAGE, { valueFlags: ['--failed', '--run'], requireOperand: true });
      const run = flagValue(args, '--run');
      if (!/^[0-9a-f]{12}$/.test(run ?? '')) throw new Error('usage: node mailbox.mjs commit --run <id> [--failed <id,id>] (the id `plan` printed)');
      // One commit at a time: each reads the state, checks it against its plan and
      // writes it back, and two overlapping ones would both pass the check.
      const lock = tryAcquireDirLockSync(p.lock, { staleMs: 10 * 60 * 1000, createParent: true, owner: { mailbox: 'commit', run } });
      if (!lock) throw new Halt('another mailbox commit is running; run this commit again when it has finished');
      try {
        return commit(p, run, args, root);
      } finally {
        releaseOrWarn(lock);
      }
    }
    case 'todo': {
      validateFlags(args, HELP, USAGE);
      const items = todoItems(readState(p.state), loadTracker(root).apps, today);
      console.log(items.length ? items.map(todoLine).join('\n') : 'Nothing open.');
      return 0;
    }
    case 'summary': {
      validateFlags(args, HELP, USAGE);
      console.log(summaryLine(readState(p.state)));
      return 0;
    }
    case 'undo': {
      validateFlags(args, HELP, USAGE);
      const day = args[0];
      if (!day || !isCalendarDate(day)) throw new Error('usage: node mailbox.mjs undo <YYYY-MM-DD>');
      const entries = existsSync(p.log)
        ? readFileSync(p.log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(e => e.date === day)
        : [];
      for (const e of entries.reverse()) console.log(JSON.stringify({ thread: e.thread, add: e.remove, remove: e.add }));
      console.error(`undo: ${entries.length} label changes from ${day} reversed; apply them, then the next run reads the result`);
      return 0;
    }
    case 'keep': {
      validateFlags(args, [...HELP, '--forget'], USAGE);
      const forget = args.includes('--forget');
      const addresses = args.filter(a => a !== '--forget');
      if (forget && !addresses.length) throw new Error('usage: node mailbox.mjs keep --forget <address> ...');
      let list = readKeep(p.keep);
      if (addresses.length) {
        // A plan already printed was made with the old list, and its label changes
        // may be applied before its commit: change the list only between runs.
        const { fresh, aged } = pendingPlans(p);
        if (fresh.length) throw new Halt(`a mailbox run is in progress (plan ${fresh.join(', ')} not committed): commit it, or run \`node mailbox.mjs clean --run <id>\`, then change the keep list`);
        // An aged plan's label changes can still be applied before `commit` refuses it.
        if (aged.length) throw new Halt(`plan ${aged.join(', ')} is more than a day old and was never committed: run \`node mailbox.mjs clean\` (it removes plans older than a day), then change the keep list`);
        list = updateKeep(list, addresses, forget);
        mkdirSync(p.dir, { recursive: true });
        writeFileAtomic(p.keep, `${JSON.stringify({ version: 1, senders: list }, null, 2)}\n`);
      }
      console.log(list.length ? list.join('\n') : 'No kept senders.');
      return 0;
    }
    default:
      console.error(USAGE);
      return 1;
  }
}

if (isMainModule(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    if (err instanceof Halt) {
      console.log(`HALT: ${err.message}`);
      process.exitCode = 2;
    } else {
      console.error(`mailbox: ${err.message}`);
      process.exitCode = 1;
    }
  }
}
