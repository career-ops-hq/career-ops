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
 *   log.jsonl    every label change applied, for `undo`
 *   keep.json    senders the user said are never junk (`keep`)
 *   report.md    the last run's report
 *   run-<id>/    one run's files, from its `query` to its `commit` or `clean`:
 *     query.json      what the search covered and the state it started from
 *     fetched.json    the search's thread metadata (written by the agent)
 *     records-*.json  the reader's answers (written by the agent)
 *     plan.json       what `plan` decided, consumed by `commit`
 *     failed.json     label changes that were not applied (written by the agent)
 *     changed.json    threads that got new mail before the changes were applied
 *                     (written by the agent)
 *     commit-started  `commit` was run: the plan's changes were applied
 *     plan.lock       held while `plan` runs
 *
 * Usage:
 *   node mailbox.mjs dir                          the folder all of this is in
 *   node mailbox.mjs labels                       the labels the mode uses
 *   node mailbox.mjs query [--skip-label <name>]  start a run: the Gmail search, and
 *                                                 on stderr `run: <id>` and
 *                                                 `files: <the run's folder>`
 *   node mailbox.mjs pending --run <id>           thread ids to read, 10 per line
 *   node mailbox.mjs plan --run <id>              label changes (one JSON per line);
 *                                                 changes nothing in the mailbox
 *   node mailbox.mjs commit --run <id>            record what was applied: state,
 *                                                 log, reply proposals, help requests,
 *                                                 report; prints the summary line
 *   node mailbox.mjs clean [--run <id>]           delete that run's files after a no or
 *                                                 a HALT; without an id, the files of
 *                                                 runs abandoned more than a day ago
 *   node mailbox.mjs todo                         the open to-dos
 *   node mailbox.mjs summary                      one line of counts, for a notify plugin
 *   node mailbox.mjs undo <YYYY-MM-DD>            reverse label changes of that day
 *   node mailbox.mjs keep [--forget] [<address> ...]
 *                                                 list, add or remove senders whose
 *                                                 mail is never sorted as junk
 *
 * Exit status: 0 done, 2 HALT (the input was refused: nothing was planned, and a
 * refused `commit` recorded at most the undo log), 1 any other error.
 */

import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCareerOpsRoot, getProfilePath, resolveTrackerPath } from './path-resolver.mjs';
import { resolveColumns, parseTrackerRow } from './tracker-parse.mjs';
import { loadCanonicalStates, writeFileAtomic } from './tracker-utils.mjs';
import { matchCandidates } from './reply-matcher.mjs';
import { loadSelfIdentities } from './followup-cadence.mjs';
import { localToday } from './lib/local-today.mjs';
import { validateFlags, flagValue, hasFlag } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { tryAcquireDirLockSync, releaseOrWarn } from './lib/dir-lock.mjs';

const CODE_ROOT = dirname(fileURLToPath(import.meta.url));
const HELP = ['--help', '-h'];
const USAGE = `Usage: node mailbox.mjs <command>
  dir                             the folder of the mode's files (under the data root)
  labels                          the Gmail labels the mode uses
  query [--skip-label <name>]     start a run: its Gmail search, run id and folder
  pending --run <id>              thread ids to read, 10 per line
  plan --run <id>                 label changes, one JSON per line (changes nothing)
  commit --run <id>               record what was applied, write proposals and the report
  clean [--run <id>]              delete a run's files after a no or a HALT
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
/**
 * Threads with none of the queue labels are forgotten this long after their mail,
 * and unfinished ones this long after the run that could not finish them.
 */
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
  if (typeof from !== 'string') return '';
  const s = from.trim();
  const angle = s.match(/<([^<>\s]+)>\s*$/);
  const addr = (angle ? angle[1] : s).toLowerCase();
  return EMAIL.test(addr) ? addr : '';
}

function domainOf(address) {
  return address ? address.slice(address.lastIndexOf('@') + 1) : '';
}

/** A real calendar date, YYYY-MM-DD. */
export function isCalendarDate(s) {
  if (typeof s !== 'string' || !DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** A Gmail id. A pattern alone would accept ["abc"], which becomes "abc" as text. */
function isId(v) {
  return typeof v === 'string' && ID.test(v);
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
  // No cap: a search that reaches back to an unfinished thread can be long, and a
  // cap would halt every run until the thread was retried, which only a run can do.
  if (!Array.isArray(value.threads)) throw new Halt('fetched.json "threads" must be a list of threads');
  const seen = new Set();
  const threads = value.threads.map((t, i) => {
    const where = `fetched.json thread ${i + 1}`;
    if (!isObject(t)) throw new Halt(`${where} is not an object`);
    if (!isId(t.thread_id) || !isId(t.message_id)) throw new Halt(`${where}: thread_id and message_id must be Gmail ids`);
    if (seen.has(t.thread_id)) throw new Halt(`${where}: thread ${t.thread_id} is listed twice`);
    seen.add(t.thread_id);
    if (!cleanText(t.sender, 512) || !cleanText(t.subject ?? '', 1000)) throw new Halt(`${where}: sender and subject must be plain text`);
    const date = new Date(typeof t.date === 'string' ? t.date : NaN);
    if (Number.isNaN(date.getTime())) throw new Halt(`${where}: date does not parse`);
    if (!Number.isSafeInteger(t.messages) || t.messages < 1) throw new Halt(`${where}: messages must be a positive whole number`);
    if (!Array.isArray(t.labels) || t.labels.some(l => !cleanText(l, 225, { empty: false }))) throw new Halt(`${where}: labels must be a list of label names`);
    return {
      thread_id: t.thread_id,
      message_id: t.message_id,
      sender: senderAddress(t.sender),
      subject: t.subject ?? '',
      date: date.toISOString().slice(0, 10),
      at: date.toISOString(),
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
  const keys = ['thread_id', 'message_id', 'category', 'company', 'role', 'original_sender', 'deadline', 'time', 'quote'];
  if (!isObject(rec)) return 'not an object';
  const extra = Object.keys(rec).filter(k => !keys.includes(k));
  // The name is not echoed: a reader could put email text in a key, and errors reach the report.
  if (extra.length) return 'unknown field';
  if (!isId(rec.message_id)) return 'message_id is not a Gmail id';
  if (!CATEGORIES.includes(rec.category)) return 'unknown category';
  for (const k of ['company', 'role']) if (!cleanText(rec[k] ?? '', 200)) return `${k} is not plain text of at most 200 characters`;
  const original = rec.original_sender ?? '';
  if (original !== '' && !senderAddress(original)) return 'original_sender is not an address';
  const deadline = rec.deadline ?? '';
  if (deadline !== '' && !isCalendarDate(deadline)) return 'deadline is not a YYYY-MM-DD date';
  const time = rec.time ?? '';
  if (time !== '' && (typeof time !== 'string' || !TIME.test(time) || deadline === '')) return 'time must be HH:MM and come with a deadline';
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
 * Threads with mail nobody has sorted yet: new threads, or known ones with a new
 * latest message. The count alone would miss a reply that arrived after the user
 * deleted a message; the time keeps a deletion alone, which makes an older message
 * the latest, from counting as new mail (a state written before times were kept
 * compares days). A thread in the delete queue is left there,
 * unless its sender is kept: new mail from a kept sender must take it out of the
 * queue. A thread an earlier run left unfinished is sorted again until a run finishes
 * it, whatever labels a half-applied change left on it.
 */
export function pendingThreads(fetched, state, keep = new Set()) {
  const failed = isObject(state.failed) ? state.failed : {};
  const retry = t => Object.hasOwn(failed, t.thread_id);
  const fresh = (t, known) => !known || t.messages > known.messages
    || (known.message_id !== undefined && t.message_id !== known.message_id
      && (known.at !== undefined ? t.at >= known.at : t.date >= known.date));
  return fetched.threads
    .filter(t => retry(t) || !t.labels.includes(LABELS.junk) || keep.has(t.sender))
    .filter(t => retry(t) || fresh(t, state.threads[t.thread_id]))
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
 * @returns {{ops, threads, proposals, help, events, deferred, gone}}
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
  const deferred = [];

  for (const t of fetched.threads) {
    const prev = state.threads[t.thread_id];
    const current = new Set(t.labels);
    const starred = current.has('STARRED');
    let entry;

    if (pending.has(t.thread_id)) {
      const rec = byThread.get(t.thread_id);
      let error = !rec ? 'no record' : rec === DOUBLED ? DOUBLED.description : checkRecord(rec);
      if (!error && rec.message_id !== t.message_id) {
        // The reader judged another message than the one this run would label and
        // quote: a reply arrived since the search. Nothing is decided on it; the
        // next run searches and reads the thread again. The same disagreement on
        // the same message twice is not a new reply, so the user looks.
        if (state.failed?.[t.thread_id]?.unread !== t.message_id) {
          deferred.push({ thread: t.thread_id, message_id: t.message_id, date: t.date });
          events.push({ thread: t.thread_id, kind: 'deferred', category: null, app: null, note: 'the reader saw another message than the search did, so it is read again next run' });
          continue;
        }
        error = 'it judged another message than the latest, twice';
      }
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
      entry = kind === 'none' && prev ? { ...prev, ...(kept && { category: 'other' }), message_id: t.message_id, date: t.date, at: t.at, messages: t.messages, labels: target, starred } : {
        message_id: t.message_id,
        messages: t.messages,
        category: error ? 'review' : kind === 'none' ? 'other' : rec.category,
        labels: target,
        app: app ? app.num : null,
        domain: domainOf(t.sender),
        date: t.date,
        at: t.at,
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
  // An unfinished thread that a complete search did not return is gone (deleted, or
  // moved where the search does not look): the query reached back to its date,
  // so keeping it would widen every later search for nothing. That holds because
  // `plan` refuses a search made before the state, and its list, last changed.
  const gone = skipped.length || !isObject(state.failed) ? [] : Object.keys(state.failed).filter(id => !fetchedIds.has(id));

  if (proposals.length > MAX_PROPOSALS) {
    throw new Halt(`${proposals.length} tracker proposals in one run (limit ${MAX_PROPOSALS}); check the reader's records before trusting this run`);
  }
  return { ops, threads, proposals, help, events, deferred, gone };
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
  if (run.deferred) parts.push(`${run.deferred} left for the next run`);
  return `mailbox: ${parts.join(', ')}`;
}

export function renderReport({ state, apps, today, since, events, proposals, failed, changed = 0 }) {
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
  if (failed) lines.push(`- Threads whose label changes were not all applied: ${failed} (read again next run)`);
  if (by('deferred')) lines.push(`- Threads that got new mail while the run was reading: ${by('deferred')} (read again next run)`);
  if (changed) lines.push(`- Threads that got new mail before their label changes: ${changed} (left as they were, read again next run)`);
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
    run: id => {
      const files = join(dir, `run-${id}`);
      return {
        dir: files,
        query: join(files, 'query.json'),
        fetched: join(files, 'fetched.json'),
        plan: join(files, 'plan.json'),
        failed: join(files, 'failed.json'),
        changed: join(files, 'changed.json'),
        started: join(files, 'commit-started'),
        planLock: join(files, 'plan.lock'),
      };
    },
    log: join(dir, 'log.jsonl'),
    report: join(dir, 'report.md'),
    keep: join(dir, 'keep.json'),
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

/**
 * A run between its `query` and its `plan`: what the search covered, and the state
 * it was made from. A HALT when another run committed since: that search does not
 * cover what the commit added (a failed thread it must reach back to), so nothing
 * may be concluded from what it did not return.
 */
function openRun(p, id) {
  const files = p.run(id);
  if (!existsSync(files.query)) throw new Halt(`there is no run ${id}: it was committed or cleaned already; start again with \`query\``);
  const q = readJson(files.query, `run-${id}/query.json`);
  if (!isObject(q) || !isCalendarDate(q.date) || !isCalendarDate(q.since) || typeof q.based_on !== 'string'
      || !Array.isArray(q.skip_labels) || q.skip_labels.some(l => !cleanText(l, 225, { empty: false }))) {
    throw new Halt(`run-${id}/query.json is not a query record; start again with \`query\``);
  }
  const { text, state } = loadState(p.state);
  if (q.based_on !== sha256(text)) throw new Halt('the mailbox state changed after this run\'s search (another run committed); start again with `query`');
  return { files, query: q, state };
}

/**
 * The label changes the agent could not apply (failed.json), by thread. Each must be
 * part of a change the plan printed: the rest of the plan is recorded as applied, so
 * a mistake here must stop the commit, not be skipped.
 */
export function readFailed(file, ops) {
  const failed = new Map();
  if (!existsSync(file)) return failed;
  const refuse = why => new Halt(`failed.json ${why}; correct it and run this commit again`);
  let list;
  try {
    list = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw refuse(err instanceof SyntaxError ? 'is not valid JSON' : `cannot be read (${err.code ?? err.message})`);
  }
  if (!Array.isArray(list)) throw refuse('is not a list');
  for (const [i, f] of list.entries()) {
    const op = isObject(f) ? ops.find(o => o.thread === f.thread) : undefined;
    if (!op) throw refuse(`entry ${i + 1} names no thread this plan changes`);
    const add = f.add ?? [];
    const remove = f.remove ?? [];
    if (!Array.isArray(add) || !Array.isArray(remove) || !(add.length + remove.length)
        || add.some(l => !op.add.includes(l)) || remove.some(l => !op.remove.includes(l))) {
      throw refuse(`entry ${i + 1} must list, in "add" and "remove", label changes the plan printed for that thread`);
    }
    const before = failed.get(op.thread) ?? { add: [], remove: [] };
    failed.set(op.thread, { add: [...before.add, ...add], remove: [...before.remove, ...remove] });
  }
  return failed;
}

/**
 * The threads that got new mail, or left the search, between `plan` and the label
 * changes (changed.json): none of their changes were applied. A thread this run
 * fetched but made no decision on is skipped; an id it never fetched, or anything
 * that is not a list of ids, stops the commit. `fetchedIds` is null for a plan
 * written before plans listed them.
 */
export function readChanged(file, threads, fetchedIds = null) {
  const changed = new Set();
  if (!existsSync(file)) return changed;
  const refuse = why => new Halt(`changed.json ${why}; correct it and run this commit again`);
  let list;
  try {
    list = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw refuse(err instanceof SyntaxError ? 'is not valid JSON' : `cannot be read (${err.code ?? err.message})`);
  }
  if (!Array.isArray(list) || list.some(id => !isId(id))) throw refuse('must be a list of thread ids');
  const stray = fetchedIds ? list.filter(id => !fetchedIds.includes(id)) : [];
  if (stray.length) throw refuse(`names ${stray.length} thread${stray.length === 1 ? '' : 's'} this run did not fetch`);
  for (const id of list) if (Object.hasOwn(threads, id)) changed.add(id);
  return changed;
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
  const unfinished = f => isObject(f) && Object.values(f).every(u => isObject(u) && isCalendarDate(u.date) && isCalendarDate(u.on));
  const skipped = k => isObject(k) && Object.values(k).every(isCalendarDate);
  if (!isObject(s) || s.version !== 1 || !isObject(s.threads) || (s.failed !== undefined && !unfinished(s.failed))
      || (s.skipped !== undefined && !skipped(s.skipped))) {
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

/** A run this old was abandoned, not one still waiting for its commit. */
const ABANDONED_MS = 24 * 60 * 60 * 1000;

function isAbandoned(file) {
  return Date.now() - statSync(file).mtimeMs > ABANDONED_MS;
}

/** The ids of the runs whose files are still on disk. */
function runIds(p) {
  if (!existsSync(p.dir)) return [];
  return readdirSync(p.dir).map(name => name.match(/^run-([0-9a-f]{12})$/)?.[1]).filter(Boolean).sort();
}

/**
 * Runs with a plan not yet committed or cleaned: `fresh` ones still wait for their
 * commit; `aged` ones (older than a day) `commit` refuses, but their label changes
 * may still be applied, so they count until a bare `clean` removes them; `stopped`
 * ones had their changes applied and a commit that stopped before logging them,
 * so only that commit, run again, may remove them.
 */
function pendingPlans(p) {
  const fresh = [];
  const aged = [];
  const stopped = [];
  for (const id of runIds(p)) {
    try {
      const files = p.run(id);
      (existsSync(files.started) ? stopped : isAbandoned(files.plan) ? aged : fresh).push(id);
    } catch { /* no plan yet, or gone already */ }
  }
  return { fresh, aged, stopped };
}

/** Delete one run's files. They hold subjects and quotes; the state, log and report do not. */
function removeRun(p, id) {
  rmSync(p.run(id).dir, { recursive: true, force: true });
}

/**
 * Delete the files of abandoned runs. A fresh run is left alone: another session may
 * be in it. So is one whose commit stopped: its plan is the only record of label
 * changes already applied, and that commit, run again, logs them for `undo`.
 * Returns the ids of those.
 */
function removeAbandoned(p) {
  const stopped = [];
  for (const id of runIds(p)) {
    const files = p.run(id);
    try {
      if (existsSync(files.started)) stopped.push(id);
      else if (isAbandoned([files.plan, files.query].find(f => existsSync(f)) ?? files.dir)) removeRun(p, id);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err; // another `clean` got there first
    }
  }
  return stopped;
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
  // A thread a run left unfinished may have no queue label: only the date window reaches it again.
  for (const { date } of Object.values(state.failed ?? {})) if (addDays(date, -1) < since) since = addDays(date, -1);
  const skips = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--skip-label') skips.push(args[++i]);
    else if (args[i].startsWith('--skip-label=')) skips.push(args[i].slice('--skip-label='.length));
  }
  for (const s of skips) if (!cleanText(s ?? '', 225, { empty: false }) || /"/.test(s)) throw new Error('--skip-label needs a label name without quotes');
  // Mail under a label earlier runs skipped was not read after the last run that
  // included it: a search that includes it again reaches back that far.
  for (const [label, day] of Object.entries(state.skipped ?? {})) {
    if (!skips.includes(label) && addDays(day, -1) < since) since = addDays(day, -1);
  }
  const known = QUEUES.map(l => `label:"${l}"`).join(' ');
  return {
    query: [`{after:${since.replaceAll('-', '/')} ${known}}`, '-in:sent', '-in:chats', ...skips.map(s => `-label:"${s}"`)].join(' '),
    skips: [...new Set(skips)],
    since,
  };
}

/**
 * Log the label changes of a plan that were applied, for `undo`: all but the failed
 * ones, so a thread whose archive failed still gets its new label taken off. A commit
 * run again after an error logs nothing twice.
 */
function logApplied(p, run, saved, failed) {
  const logged = existsSync(p.log) && readFileSync(p.log, 'utf8').includes(`"run":"${run}"`);
  if (logged) return;
  const stamp = new Date().toISOString();
  const lines = saved.ops.map(op => {
    const not = failed.get(op.thread) ?? { add: [], remove: [] };
    return { date: saved.today, at: stamp, run, thread: op.thread, add: op.add.filter(l => !not.add.includes(l)), remove: op.remove.filter(l => !not.remove.includes(l)) };
  }).filter(op => op.add.length || op.remove.length);
  if (!lines.length) return;
  const size = existsSync(p.log) ? statSync(p.log).size : 0;
  try {
    appendFileSync(p.log, lines.map(l => `${JSON.stringify(l)}\n`).join(''));
  } catch (err) {
    // A partial append would make a retry find this run and skip the rest of it.
    try { truncateSync(p.log, size); } catch { /* the error below says what failed */ }
    throw err;
  }
}

/** Put this run's results in the state, in place. */
function applyPlan(state, saved, failed) {
  for (const [id, entry] of Object.entries(saved.threads)) {
    if (!failed.has(id)) state.threads[id] = entry;
  }
  const forget = addDays(saved.today, -KEEP_DAYS);
  for (const [id, t] of Object.entries(state.threads)) {
    if (t.date < forget && !t.labels.some(l => QUEUES.includes(l))) delete state.threads[id];
  }
  // Per skipped label, how far back its mail was last read (see cmdQuery). Each label
  // keeps the earlier of its own bound and this search's: a search that reached
  // further back for another label kept this label's mail out from that earlier
  // day on. No prototype: a label can be any name.
  const skipped = Object.assign(Object.create(null), state.skipped);
  for (const label of saved.skipped ?? []) {
    const bound = addDays(saved.since, 1);
    if (!Object.hasOwn(skipped, label) || bound < skipped[label]) skipped[label] = bound;
  }
  for (const label of Object.keys(skipped)) if (!(saved.skipped ?? []).includes(label)) delete skipped[label];
  if (Object.keys(skipped).length) state.skipped = skipped;
  else delete state.skipped;
  // The day of the search, not of the plan: mail that came in between was not seen.
  state.last_run = saved.searched;
  // Threads this mode still owes a decision or a label change: `date` is how far back
  // the query must reach, `on` the last run that left it unfinished, `unread` the
  // message the reader did not judge. One leaves the list when a later run finishes
  // it, when a complete search no longer finds it, or a year after `on`, for searches
  // that always skip a label and so never prove it gone. An unrelated run changes nothing.
  const unfinished = { ...state.failed };
  for (const e of saved.events) if (e.kind !== 'handled') delete unfinished[e.thread];
  for (const id of saved.gone) delete unfinished[id];
  for (const id of failed.keys()) unfinished[id] = { date: saved.threads[id].date, on: saved.today };
  for (const d of saved.deferred) unfinished[d.thread] = { date: d.date, on: saved.today, unread: d.message_id };
  for (const [id, u] of Object.entries(unfinished)) if (u.on < forget) delete unfinished[id];
  if (Object.keys(unfinished).length) state.failed = unfinished;
  else delete state.failed;
}

function commit(p, run, root) {
  const files = p.run(run);
  if (!existsSync(files.plan)) throw new Halt(`no plan ${run} to commit: it was committed already, or cleaned, or never planned; start again with \`query\``);
  const saved = readJson(files.plan, `run-${run}/plan.json`);
  const failed = readFailed(files.failed, saved.ops);
  // A thread that changed after the plan was left as it was: none of its changes
  // count as applied, and nothing is concluded from what the plan read.
  const changed = readChanged(files.changed, saved.threads, Array.isArray(saved.fetched) ? saved.fetched : null);
  for (const id of changed) {
    const op = saved.ops.find(o => o.thread === id);
    failed.set(id, { add: op?.add ?? [], remove: op?.remove ?? [] });
  }
  const outdated = new Set([...changed].map(id => saved.threads[id].message_id));
  const { text: stateText, state } = loadState(p.state);
  // A commit that stopped after writing the state only has its report left to write.
  if (state.last_commit !== run) {
    // The applied changes are logged first, so `undo` can reverse them even
    // when the rest of this commit is refused below.
    logApplied(p, run, saved, failed);
    if (saved.based_on !== sha256(stateText)) {
      removeRun(p, run);
      throw new Halt('the mailbox state changed after this plan was made (another run committed); its label changes are logged for `undo`, and the next run reads them as your own edits: start again with `query`');
    }
    // A plan this old belongs to an abandoned run: its mail may have changed since.
    if (isAbandoned(files.plan)) {
      removeRun(p, run);
      throw new Halt('this plan is more than a day old, so its run counts as abandoned; its label changes are logged for `undo`, and the next run reads them as your own edits: start again with `query`');
    }
    applyPlan(state, saved, failed);
    state.last_commit = run;
    // A proposal from mail that has a newer reply since may be out of date: the next
    // run reads the thread again and proposes from its latest message.
    for (const proposal of saved.proposals) if (!outdated.has(proposal.source.message_id)) writeProposal(p.proposals, proposal);
    // A failed thread keeps its old state, so its star is seen, and queued, next run.
    // A commit run again after a failure here does not queue the delivered ones again.
    for (const h of saved.help) if (!failed.has(h.thread)) queueHelp(run, h);
    writeFileAtomic(p.state, `${JSON.stringify(state, null, 2)}\n`);
  }
  const proposals = saved.proposals.filter(x => !outdated.has(x.source.message_id)).length;
  const notApplied = failed.size - changed.size;
  const { apps } = loadTracker(root);
  writeFileAtomic(p.report, renderReport({ state, apps, today: saved.today, since: saved.since, events: saved.events, proposals, failed: notApplied, changed: changed.size }));
  removeRun(p, run);
  console.log(summaryLine(state, { sorted: sortedCount(saved.events), proposals, failed: notApplied, deferred: saved.deferred.length + changed.size }));
  return 0;
}

/** Threads a run read and sorted: not to-dos the user handled, nor ones left for the next run. */
function sortedCount(events) {
  return events.filter(e => e.kind !== 'handled' && e.kind !== 'deferred').length;
}

/** The label changes on stdout, one JSON per line, and the counts on stderr. */
function printPlan(result) {
  for (const op of result.ops) console.log(JSON.stringify(op));
  const used = new Set(result.ops.flatMap(o => o.add));
  console.error(`plan: ${sortedCount(result.events)} sorted, ${result.ops.length} label changes, ${result.proposals.length} tracker proposals, ${result.help.length} help requests${result.deferred.length ? `, ${result.deferred.length} left for the next run` : ''}`);
  if (used.size) console.error(`labels used: ${[...used].join(', ')}`);
  return 0;
}

/** `plan`, with the run's plan lock held. */
function planRun(p, run, root, today) {
  // A run has one plan: its label changes may be applied already, and `commit`
  // must record those. Asked again, it prints that plan, whatever changed since.
  if (existsSync(p.run(run).plan)) {
    console.error('plan: this run is planned already; this is the same plan');
    return printPlan(readJson(p.run(run).plan, `run-${run}/plan.json`));
  }
  const { files, query, state } = openRun(p, run);
  const fetched = parseFetched(readJson(files.fetched, 'fetched.json'));
  // A reader answer that is not JSON is the reader failing, not the run:
  // its threads simply have no record and go to Needs review.
  const records = readdirSync(files.dir).filter(name => /^records-[\w-]+\.json$/.test(name)).sort().map(name => {
    try { return JSON.parse(readFileSync(join(files.dir, name), 'utf8')); } catch { return []; }
  });
  const { path: trackerPath, apps } = loadTracker(root);
  const states = loadCanonicalStates(join(CODE_ROOT, 'templates', 'states.yml'));
  // No argument: CAREER_OPS_PROFILE wins, then the data root's profile.
  const own = loadSelfIdentities(getProfilePath());
  const keep = new Set(readKeep(p.keep));
  const result = plan({ fetched, records, state, apps, states, own, trackerPath, keep, skipped: query.skip_labels });
  writeFileAtomic(files.plan, `${JSON.stringify({ run, based_on: query.based_on, searched: query.date, since: query.since, today, skipped: query.skip_labels, fetched: fetched.threads.map(t => t.thread_id), ...result }, null, 2)}\n`);
  return printPlan(result);
}

/** The --run id, which names a folder: 12 hex digits, never a path. */
function runArg(args, usage) {
  const run = flagValue(args, '--run');
  if (!/^[0-9a-f]{12}$/.test(run ?? '')) throw new Error(`usage: node mailbox.mjs ${usage} (the id \`query\` printed)`);
  return run;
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
      if (hasFlag(args, '--run')) {
        removeRun(p, runArg(args, 'clean [--run <id>]'));
        console.error('clean: the run\'s files are deleted; nothing was recorded');
      } else {
        const stopped = removeAbandoned(p);
        console.error('clean: the files of runs older than a day are deleted; nothing was recorded');
        for (const id of stopped) console.error(`clean: kept run ${id}: its commit stopped after its label changes were applied; run \`node mailbox.mjs commit --run ${id}\` again to log them for \`undo\``);
      }
      return 0;
    }
    case 'labels': {
      validateFlags(args, HELP, USAGE);
      console.log(Object.values(LABELS).join('\n'));
      return 0;
    }
    case 'query': {
      validateFlags(args, [...HELP, '--skip-label'], USAGE, { valueFlags: ['--skip-label'], requireOperand: true });
      const { text, state } = loadState(p.state);
      const { query, skips, since } = cmdQuery(state, args, today);
      // Each run keeps its files apart under its own id, so two runs never read, or
      // delete, each other's, and `commit` records exactly the plan the user saw.
      const run = randomBytes(6).toString('hex');
      const files = p.run(run);
      mkdirSync(files.dir, { recursive: true });
      writeFileAtomic(files.query, `${JSON.stringify({ date: today, since, skip_labels: skips, based_on: sha256(text) }, null, 2)}\n`);
      console.error(`run: ${run}`);
      console.error(`files: ${files.dir}`);
      console.log(query);
      return 0;
    }
    case 'pending': {
      validateFlags(args, [...HELP, '--run'], USAGE, { valueFlags: ['--run'], requireOperand: true });
      const { files, state } = openRun(p, runArg(args, 'pending --run <id>'));
      const fetched = parseFetched(readJson(files.fetched, 'fetched.json'));
      const ids = pendingThreads(fetched, state, new Set(readKeep(p.keep)));
      for (let i = 0; i < ids.length; i += BATCH) console.log(ids.slice(i, i + BATCH).join(','));
      return 0;
    }
    case 'plan': {
      validateFlags(args, [...HELP, '--run'], USAGE, { valueFlags: ['--run'], requireOperand: true });
      const run = runArg(args, 'plan --run <id>');
      if (!existsSync(p.run(run).query)) openRun(p, run); // HALTs: no such run
      // One `plan` of a run at a time, so two cannot each write a plan of their own.
      const lock = tryAcquireDirLockSync(p.run(run).planLock, { staleMs: 10 * 60 * 1000, owner: { mailbox: 'plan', run } });
      if (!lock) throw new Halt('another `plan` of this run is running; run this one again when it has finished');
      try {
        return planRun(p, run, root, today);
      } finally {
        releaseOrWarn(lock);
      }
    }
    case 'commit': {
      validateFlags(args, [...HELP, '--run'], USAGE, { valueFlags: ['--run'], requireOperand: true });
      const run = runArg(args, 'commit --run <id>');
      // `commit` comes after the label changes were applied: from now on a bare
      // `clean` keeps this run, whose plan is the only record of them until logged.
      try {
        if (existsSync(p.run(run).plan)) writeFileSync(p.run(run).started, '', { flag: 'a' });
      } catch (err) {
        if (err.code !== 'ENOENT') throw err; // committed or cleaned in between
      }
      // One commit at a time: each reads the state, checks it against its plan and
      // writes it back, and two overlapping ones would both pass the check.
      const lock = tryAcquireDirLockSync(p.lock, { staleMs: 10 * 60 * 1000, createParent: true, owner: { mailbox: 'commit', run } });
      if (!lock) throw new Halt('another mailbox commit is running; keep this plan and run this commit again when the other one has finished');
      try {
        return commit(p, run, root);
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
        const { fresh, aged, stopped } = pendingPlans(p);
        if (stopped.length) throw new Halt(`the commit of run ${stopped.join(', ')} stopped before it finished: run \`node mailbox.mjs commit --run <id>\` again, then change the keep list`);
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
