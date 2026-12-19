// tests/mailbox.test.mjs — the mailbox mode's decisions (mailbox.mjs) on
// invented mail. No Gmail: every input is the metadata and reader records the
// agent would pass, and every CLI run uses a disposable data root.
//
// Run: node --test tests/mailbox.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  LABELS, MAX_PROPOSALS, Halt, accountId, checkRecord, emptyState, isCalendarDate, parseFetched,
  pendingThreads, plan, senderAddress, summaryLine, todoItems, updateKeep,
} from '../mailbox.mjs';
import { readReplyProposals } from '../lib/reply-proposals.mjs';
import { resolveColumns, parseTrackerRow } from '../tracker-parse.mjs';
import { loadCanonicalStates } from '../tracker-utils.mjs';
import { localToday } from '../lib/local-today.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'mailbox.mjs');
const STATES = loadCanonicalStates(join(ROOT, 'templates', 'states.yml'));
const ACCOUNT = 'jobs.agent@example.org';
const OWN = new Set(['jane@example.com']);

const TRACKER = `# Applications

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|---|---|---|---|---|---|---|---|
| 7 | 2026-11-01 | Example Labs | Backend Engineer | 4.0/5 | Applied | ❌ | [12](../reports/012-example.md) | applied on site |
| 9 | 2026-11-02 | Fictional Works | Platform Engineer | 4.1/5 | Interview | ❌ | - | |
| 11 | 2026-11-03 | Sample Systems | Data Engineer | 3.9/5 | Evaluated | ❌ | - | |
`;

/** The day `n` days before today, so no fixture ages out of a search window or a retention limit. */
function daysAgo(n) {
  const d = new Date(`${localToday()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/** The start of a query that reaches back to `day`. */
function after(day) {
  return `{after:${day.replaceAll('-', '/')} `;
}

function apps(text = TRACKER) {
  const lines = text.split('\n');
  const columns = resolveColumns(lines);
  return lines.map(line => parseTrackerRow(line, columns)).filter(Boolean);
}

function thread(id, extra = {}) {
  return {
    thread_id: id, message_id: `m-${id}`, sender: 'Hiring <jobs@examplelabs.com>', subject: 'Your application',
    date: '2026-12-01T10:00:00Z', messages: 1, labels: ['INBOX'], ...extra,
  };
}

function record(id, extra = {}) {
  return {
    thread_id: id, message_id: `m-${id}`, category: 'interview', company: 'Example Labs', role: 'Backend Engineer', original_sender: '',
    deadline: '', time: '', quote: 'We would like to invite you to an interview for the Backend Engineer role.', ...extra,
  };
}

function run({ threads, records = [], state = emptyState(), tracker = TRACKER, keep }) {
  return plan({
    fetched: parseFetched({ account: ACCOUNT, threads }), records: [records], state,
    apps: apps(tracker), states: STATES, own: OWN, trackerPath: '/data/applications.md', keep,
  });
}

// ---------------------------------------------------------------- inputs

test('fetched.json: a faulty file halts the run instead of being guessed at', () => {
  const ok = parseFetched({ account: `Me <${ACCOUNT}>`, threads: [thread('t1')] });
  assert.equal(ok.account, ACCOUNT);
  assert.deepEqual(ok.threads[0], { ...thread('t1'), sender: 'jobs@examplelabs.com', date: '2026-12-01', at: '2026-12-01T10:00:00.000Z' });
  for (const [bad, re] of [
    [{ threads: [] }, /account/],
    [{ account: ACCOUNT, threads: [thread('t1'), thread('t1')] }, /twice/],
    [{ account: ACCOUNT, threads: [thread('t/1')] }, /Gmail ids/],
    [{ account: ACCOUNT, threads: [thread(['t1'])] }, /Gmail ids/],
    [{ account: ACCOUNT, threads: [thread('t1', { message_id: ['m-t1'] })] }, /Gmail ids/],
    [{ account: ACCOUNT, threads: [thread('t1', { date: 'yesterday' })] }, /date/],
    [{ account: ACCOUNT, threads: [thread('t1', { date: { toString: null } })] }, /date/],
    [{ account: { toString: null }, threads: [] }, /account/],
    [{ account: ACCOUNT, threads: [thread('t1', { messages: 0 })] }, /messages/],
    [{ account: ACCOUNT, threads: [thread('t1', { subject: 'a\u202eb' })] }, /plain text/],
    [{ account: ACCOUNT, threads: [thread('t1', { labels: 'INBOX' })] }, /labels/],
  ]) assert.throws(() => parseFetched(bad), err => err instanceof Halt && re.test(err.message));
  // A long search is not refused: a cap would stop every run until a run retried the thread.
  const many = Array.from({ length: 5001 }, (_, i) => thread(`t${i}`));
  assert.equal(parseFetched({ account: ACCOUNT, threads: many }).threads.length, 5001);
});

test('reader records: only the closed schema with checkable values is used', () => {
  assert.equal(checkRecord(record('t1', { deadline: '2026-12-05', time: '14:00' })), null);
  assert.equal(checkRecord(record('t1', { category: 'junk', quote: '' })), null);
  for (const [bad, re] of [
    [record('t1', { label: 'career-ops/To do' }), /^unknown field$/],
    [record('t1', { category: 'urgent' }), /category/],
    [record('t1', { deadline: '2026-02-30' }), /deadline/],
    [record('t1', { time: '14:00' }), /time/],
    [record('t1', { deadline: '2026-12-05', time: '25:00' }), /time/],
    [record('t1', { quote: '' }), /quote/],
    [record('t1', { quote: 'x'.repeat(301) }), /quote/],
    [record('t1', { quote: 'Interview confirmed.\nPlease join at 14:00.' }), /one line/],
    [record('t1', { quote: 'Interview\tconfirmed.' }), /one line/],
    [record('t1', { company: 'Acme\u0000' }), /company/],
    [record('t1', { original_sender: 'not an address' }), /original_sender/],
    [record('t1', { original_sender: { toString: null } }), /original_sender/],
    [record('t1', { original_sender: ['jobs@examplelabs.com'] }), /original_sender/],
    [record('t1', { message_id: undefined }), /message_id/],
    [record('t1', { message_id: ['m-t1'] }), /message_id/],
    [record('t1', { deadline: { toString: null } }), /deadline/],
    [record('t1', { deadline: '2026-12-05', time: ['14:00'] }), /time/],
    [record('t1', { deadline: '2026-12-05', time: { toString: null } }), /time/],
  ]) assert.match(checkRecord(bad), re);
  assert.equal(isCalendarDate('2028-02-29'), true);
  assert.equal(isCalendarDate('2026-02-29'), false);
  assert.equal(senderAddress('"Hiring, Team" <Jobs@ExampleLabs.com>'), 'jobs@examplelabs.com');
  assert.equal(senderAddress('nobody'), '');
});

// ---------------------------------------------------------------- sorting

test('an interview from the application\'s company becomes a to-do and an Applied → Interview proposal', () => {
  const r = run({ threads: [thread('t1')], records: [record('t1', { deadline: '2026-12-05', time: '14:00' })] });
  assert.deepEqual(r.ops, [{ thread: 't1', add: [LABELS.todo], remove: [] }]);
  assert.equal(r.proposals.length, 1);
  const p = r.proposals[0];
  assert.deepEqual(p.source, { kind: 'gmail', account_id: accountId(ACCOUNT), message_id: 'm-t1' });
  assert.deepEqual([p.application.num, p.from_status, p.to_status], [7, 'applied', 'interview']);
  assert.equal(p.application.report, '[12](../reports/012-example.md)');
  assert.equal(p.evidence, record('t1').quote);
  assert.equal(r.threads.t1.deadline, '2026-12-05');
});

test('each category gets its label; filed and junk mail leaves the inbox; other mail is not touched', () => {
  const threads = [
    thread('rej', { sender: 'talent@fictionalworks.io' }),
    thread('junk', { sender: 'deals@shop.example' }),
    thread('other', { sender: 'pal@example.net' }),
    thread('rcpt', { sender: 'no-reply@samplesystems.com' }),
  ];
  const records = [
    record('rej', { category: 'rejection', company: 'Fictional Works', role: 'Platform Engineer', quote: 'we will not move forward with your application' }),
    record('junk', { category: 'junk', company: '', role: '', quote: '' }),
    record('other', { category: 'other', company: '', role: '', quote: '' }),
    record('rcpt', { category: 'receipt', company: 'Sample Systems', role: 'Data Engineer', quote: 'Thank you for applying to Sample Systems' }),
  ];
  const r = run({ threads, records });
  assert.deepEqual(r.ops, [
    { thread: 'rej', add: [LABELS.filed], remove: ['INBOX'] },
    { thread: 'junk', add: [LABELS.junk], remove: ['INBOX'] },
    { thread: 'rcpt', add: [LABELS.filed], remove: ['INBOX'] },
  ]);
  assert.deepEqual(r.proposals.map(p => [p.application.num, p.from_status, p.to_status]), [[9, 'interview', 'rejected'], [11, 'evaluated', 'applied']]);
  assert.equal(r.threads.other.category, 'other');
});

test('job mail that no application matches, or a refused record, goes to Needs review with no proposal', () => {
  const threads = [thread('stranger', { sender: 'x@unknown-agency.example', subject: 'Opportunity' }), thread('bad'), thread('missing')];
  const records = [
    record('stranger', { category: 'action', company: 'Unknown Agency', role: 'Developer', quote: 'Send me your CV today' }),
    record('bad', { category: 'urgent' }),
  ];
  const r = run({ threads, records });
  assert.deepEqual(r.ops.map(o => [o.thread, o.add]), [['stranger', [LABELS.review]], ['bad', [LABELS.review]], ['missing', [LABELS.review]]]);
  assert.equal(r.proposals.length, 0);
  assert.deepEqual(r.events.map(e => e.note), ['job mail that matches no application', 'reader record refused: unknown category', 'reader record refused: no record']);
});

test('two records for one thread are both refused', () => {
  const r = run({ threads: [thread('t1')], records: [record('t1'), record('t1', { category: 'offer' })] });
  assert.deepEqual(r.ops, [{ thread: 't1', add: [LABELS.review], remove: [] }]);
  assert.equal(r.proposals.length, 0);
  assert.match(r.events[0].note, /two records for one thread/);
});

test('a thread that fits several applications goes to Needs review, even a to-do', () => {
  // Two open applications at one company, and mail that names no role.
  const tracker = `${TRACKER}| 13 | 2026-11-04 | Example Labs | Frontend Engineer | 4.0/5 | Applied | ❌ | - | |\n`;
  const quote = 'We would like to invite you to an interview.';
  const r = run({
    tracker,
    threads: [thread('t1'), thread('t2')],
    records: [record('t1', { role: '', quote }), record('t2', { role: '', category: 'update', quote: 'Your application is moving to the next stage.' })],
  });
  assert.deepEqual(r.ops, [
    { thread: 't1', add: [LABELS.review], remove: [] },
    { thread: 't2', add: [LABELS.review], remove: [] },
  ]);
  assert.equal(r.proposals.length, 0);
  assert.ok(r.events.every(e => /fits several applications/.test(e.note)));
});

test('a reader cannot write its own error note', () => {
  const r = run({ threads: [thread('t1')], records: [{ ...record('t1'), __error: 'private email excerpt' }] });
  assert.deepEqual(r.ops, [{ thread: 't1', add: [LABELS.review], remove: [] }]);
  assert.equal(r.events[0].note, 'reader record refused: unknown field');
});

test('a forward counts as its original sender only when the user sent it', () => {
  const quote = 'Please complete the coding assessment by Friday';
  const fromUser = run({
    threads: [thread('fwd', { sender: 'Jane <jane@example.com>', subject: 'Fwd: next steps' })],
    records: [record('fwd', { category: 'assessment', original_sender: 'jobs@examplelabs.com', quote })],
  });
  assert.deepEqual(fromUser.proposals.map(p => [p.application.num, p.to_status]), [[7, 'assessment']]);

  // A stranger cannot borrow an employer's identity by claiming a forward.
  const spoof = run({
    threads: [thread('spoof', { sender: 'x@unknown-agency.example', subject: 'Fwd: offer' })],
    records: [record('spoof', { category: 'offer', company: '', role: '', original_sender: 'jobs@examplelabs.com', quote: 'We are pleased to offer you' })],
  });
  assert.deepEqual(spoof.ops, [{ thread: 'spoof', add: [LABELS.review], remove: [] }]);
  assert.equal(spoof.proposals.length, 0);
});

test('proposals only move an open application forward, or end it with a rejection', () => {
  const tracker = TRACKER.replace('| Interview |', '| Offer |').replace('| Evaluated |', '| Discarded |');
  const r = run({
    tracker,
    threads: [thread('a', { sender: 'talent@fictionalworks.io' }), thread('b', { sender: 'no-reply@samplesystems.com' })],
    records: [
      record('a', { category: 'update', company: 'Fictional Works', role: 'Platform Engineer', quote: 'Your interview feedback is in' }),
      record('b', { category: 'rejection', company: 'Sample Systems', role: 'Data Engineer', quote: 'we have filled the Data Engineer position' }),
    ],
  });
  assert.equal(r.proposals.length, 0, 'Offer → Responded is backwards; a Discarded row is not reopened');
  assert.deepEqual(r.ops.map(o => o.add), [[LABELS.filed], [LABELS.filed]]);
});

test('mail archived before the run is sorted but never becomes a to-do', () => {
  const r = run({ threads: [thread('t1', { labels: [] })], records: [record('t1')] });
  assert.deepEqual(r.ops, [{ thread: 't1', add: [LABELS.filed], remove: [] }]);
  assert.equal(r.threads.t1.archived_before, true);
  assert.equal(r.proposals.length, 1, 'the tracker still learns about the interview');
});

test('more proposals than a normal day halts the run', () => {
  const names = Array.from({ length: MAX_PROPOSALS + 1 }, (_, i) => `Firm${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}works`);
  const rows = names.map((name, i) => `| ${100 + i} | 2026-11-01 | ${name} | Engineer | 4.0/5 | Applied | ❌ | - | |`);
  const tracker = `${TRACKER.trimEnd()}\n${rows.join('\n')}\n`;
  const threads = names.map((name, i) => thread(`t${i}`, { sender: `jobs@${name.toLowerCase()}.example`, subject: `Interview at ${name}` }));
  const records = names.map((name, i) => record(`t${i}`, { company: name, role: 'Engineer', quote: `Interview at ${name}` }));
  assert.throws(() => run({ tracker, threads, records }), err => err instanceof Halt && /tracker proposals in one run/.test(err.message));
  assert.equal(run({ tracker, threads: threads.slice(0, MAX_PROPOSALS), records }).proposals.length, MAX_PROPOSALS);
});

// ---------------------------------------------------------------- the user's answers

test('next run: an archived to-do is filed as handled; a star queues code-made help text; hand edits are kept', () => {
  const first = run({ threads: [thread('t1'), thread('t2', { sender: 'x@unknown-agency.example' })], records: [record('t1'), record('t2', { category: 'action', quote: 'Reply now' })] });
  const state = { version: 1, last_run: '2026-12-01', threads: first.threads };
  assert.deepEqual(pendingThreads(parseFetched({ account: ACCOUNT, threads: [thread('t1')] }), state), []);

  const second = run({
    state,
    threads: [
      thread('t1', { labels: [LABELS.todo, 'STARRED'] }),
      thread('t2', { labels: ['INBOX'] }),
    ],
  });
  assert.deepEqual(second.ops, [{ thread: 't1', add: [LABELS.filed], remove: [LABELS.todo] }]);
  assert.deepEqual(second.events.map(e => e.kind), ['handled']);
  assert.equal(second.help.length, 1);
  assert.equal(second.help[0].thread, 't1');
  assert.match(second.help[0].text, /^mailbox: the user starred Gmail thread t1 \(from examplelabs\.com, tracker #7\)/);
  assert.doesNotMatch(second.help[0].text, /interview|Backend/i, 'no email or reader text in the agent queue');
  assert.deepEqual(second.threads.t2.labels, [], 'the user removed Needs review by hand: that is the truth now');

  // A known thread with a new message is read again.
  assert.deepEqual(pendingThreads(parseFetched({ account: ACCOUNT, threads: [thread('t1', { messages: 2 })] }), state), ['t1']);
});

test('to-dos sort by deadline and ask for news once an interview date has passed', () => {
  const state = {
    version: 1, last_run: '2026-12-01', threads: {
      a: { labels: [LABELS.todo], category: 'interview', app: 7, domain: 'examplelabs.com', date: '2026-11-20', deadline: '2026-11-25', time: '', starred: false },
      b: { labels: [LABELS.todo], category: 'action', app: null, domain: 'x.example', date: '2026-11-30', deadline: '', time: '', starred: true },
      c: { labels: [LABELS.filed], category: 'update', app: 9, domain: 'y.example', date: '2026-11-30', deadline: '', time: '', starred: false },
    },
  };
  const items = todoItems(state, apps(), '2026-12-01');
  assert.deepEqual(items.map(i => [i.id, i.passed]), [['a', true], ['b', false]]);
  assert.equal(summaryLine(state, { sorted: 3, proposals: 1 }), 'mailbox: 3 sorted, 2 to do, 1 tracker update to review');
});

// ---------------------------------------------------------------- the CLI

function sandbox(t, extraEnv = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-mailbox-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(join(dir, 'data', 'applications.md'), TRACKER);
  writeFileSync(join(dir, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jane Placeholder"\n  email: "jane@example.com"\n');
  const env = {
    ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '', CAREER_OPS_PROFILE: '', CAREER_OPS_INBOX: '', ...extraEnv,
  };
  const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, env, encoding: 'utf8', timeout: 30_000 });
  const box = join(dir, 'data', 'mailbox');
  /** Start a run with `query`; `search` is what it printed. */
  const start = (...args) => {
    const r = cli('query', ...args);
    assert.equal(r.status, 0, r.stderr);
    const id = r.stderr.match(/^run: ([0-9a-f]{12})$/m)[1];
    const files = r.stderr.match(/^files: (.*)$/m)[1];
    assert.equal(files, join(box, `run-${id}`));
    const put = (name, value) => writeFileSync(join(files, name), JSON.stringify(value));
    return {
      id, files, put, search: r.stdout,
      fetched: (...threads) => put('fetched.json', { account: ACCOUNT, threads }),
      records: (...records) => put('records-01.json', records),
      pending: () => cli('pending', '--run', id),
      plan: () => cli('plan', '--run', id),
      commit: () => cli('commit', '--run', id),
    };
  };
  /** A run up to its plan, which must succeed. */
  const planned = (threads, records = [], ...args) => {
    const r = start(...args);
    r.fetched(...threads);
    if (records.length) r.records(...records);
    const p = r.plan();
    assert.equal(p.status, 0, p.stdout + p.stderr);
    return { ...r, ops: p.stdout.split('\n').filter(Boolean).map(l => JSON.parse(l)), stderr: p.stderr };
  };
  /** The thread ids a new run would give the reader for these threads. */
  const pending = (...threads) => {
    const r = start();
    r.fetched(...threads);
    const out = r.pending();
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.equal(cli('clean', '--run', r.id).status, 0);
    return out.stdout;
  };
  const state = () => JSON.parse(readFileSync(join(box, 'state.json'), 'utf8'));
  const log = () => readFileSync(join(box, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const undo = () => cli('undo', localToday()).stdout.split('\n').filter(Boolean).map(l => JSON.parse(l));
  return { dir, box, cli, start, planned, pending, state, log, undo };
}

/** Make a run's files look `days` days old. */
function age(files, days) {
  const then = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  for (const name of readdirSync(files)) utimesSync(join(files, name), then, then);
}

const JUNK = { category: 'junk', company: '', role: '', quote: '' };
const AD = { sender: 'deals@shop.example' };

test('CLI: plan changes nothing; commit writes drops that core\'s reply-watch reader accepts', t => {
  const { dir, box, cli, start, planned } = sandbox(t);
  const threads = [thread('t1'), thread('t2', { ...AD, labels: ['INBOX', 'STARRED'] })];
  const records = [record('t1', { deadline: '2099-12-05' }), record('t2', JUNK)];
  const run = start();
  run.fetched(...threads);
  run.records(...records);
  assert.equal(run.pending().stdout, 't1,t2\n');
  const p = run.plan();
  assert.equal(p.status, 0, p.stderr);
  assert.deepEqual(p.stdout.trim().split('\n').map(l => JSON.parse(l)), [
    { thread: 't1', add: [LABELS.todo], remove: [] },
    { thread: 't2', add: [LABELS.junk], remove: ['INBOX'] },
  ]);
  assert.equal(existsSync(join(dir, 'data', 'reply-proposals')), false, 'plan is a dry run');
  assert.equal(existsSync(join(box, 'state.json')), false);

  const committed = run.commit();
  assert.equal(committed.status, 0, committed.stderr);
  assert.equal(committed.stdout.trim(), 'mailbox: 2 sorted, 1 to do, 1 tracker update to review, 1 to delete');

  const lines = readFileSync(join(dir, 'data', 'applications.md'), 'utf8').split('\n');
  const rows = lines.map(line => parseTrackerRow(line, resolveColumns(lines))).filter(Boolean);
  const { recommendations, warnings } = readReplyProposals(dir, join(dir, 'data', 'applications.md'), rows, STATES);
  assert.deepEqual(warnings, []);
  assert.deepEqual(recommendations.map(r => [r.num, r.oldStatus, r.newStatus]), [[7, 'Applied', 'Interview']]);

  const report = readFileSync(join(box, 'report.md'), 'utf8');
  assert.match(report, /- interview: #7 "Example Labs" — "Backend Engineer" · by 2099-12-05 \(thread t1\)/);
  assert.doesNotMatch(report, /invite you/, 'no email text in the report');
  assert.equal(existsSync(join(dir, 'data', 'agent-inbox.md')), false, 'a starred junk thread asks for no help');
  assert.deepEqual(readdirSync(box).sort(), ['log.jsonl', 'report.md', 'state.json'], 'the run\'s files, with email text, are gone');
  assert.equal(run.commit().status, 2, 'a plan is committed once');
  assert.equal(cli('dir').stdout.trim(), box);

  // Committing the same message again rewrites nothing.
  const drops = join(dir, 'data', 'reply-proposals');
  const [drop] = readdirSync(drops);
  const then = new Date('2026-01-01T00:00:00Z');
  utimesSync(join(drops, drop), then, then);
  rmSync(join(box, 'state.json'));
  assert.equal(planned(threads, records).commit().status, 0);
  assert.deepEqual(readdirSync(drops), [drop]);
  assert.equal(statSync(join(drops, drop)).mtimeMs, then.getTime(), 'the proposal is not written again');
});

test('CLI: failed label changes are read again; a stale plan is refused; undo reverses a day', t => {
  const { box, planned, pending, log, undo, start } = sandbox(t);
  const threads = [thread('t1'), thread('t2', AD)];
  const records = [record('t1'), record('t2', JUNK)];
  const late = planned(threads, records);
  writeFileSync(join(box, 'state.json'), JSON.stringify(emptyState()));
  const stale = late.commit();
  assert.equal(stale.status, 2);
  assert.match(stale.stdout, /HALT: the mailbox state changed.*start again with `query`/);
  assert.equal(log().length, 2, 'changes applied before the halt are logged for undo');
  assert.equal(existsSync(late.files), false, 'its subjects and quotes do not stay behind');
  rmSync(join(box, 'log.jsonl'));
  rmSync(join(box, 'state.json'));

  const run = planned(threads, records);
  run.put('failed.json', [{ thread: 't2', add: [LABELS.junk], remove: ['INBOX'] }]);
  assert.match(run.commit().stdout, /1 label change failed/);
  assert.equal(pending(...threads), 't2\n');
  assert.deepEqual(undo(), [{ thread: 't1', add: [], remove: [LABELS.todo] }]);
  assert.match(start().search, new RegExp(`^\\{after:\\d{4}/\\d{2}/\\d{2} label:"${LABELS.todo}" label:"${LABELS.review}" label:"${LABELS.junk}"\\} -in:sent -in:chats$`, 'm'));
});

test('CLI: undo also reverses the applied half of a label change that failed', t => {
  const { planned, pending, undo } = sandbox(t);
  const first = planned([thread('t1', AD)], [record('t1', JUNK)]);
  // The label was added, removing INBOX failed.
  first.put('failed.json', [{ thread: 't1', remove: ['INBOX'] }]);
  assert.equal(first.commit().status, 0);
  assert.deepEqual(undo(), [{ thread: 't1', add: [], remove: [LABELS.junk] }]);

  const half = thread('t1', { ...AD, labels: ['INBOX', LABELS.junk] });
  assert.equal(pending(half), 't1\n', 'sorted again, though it already has the delete label');
  const retry = planned([half], [record('t1', JUNK)]);
  assert.deepEqual(retry.ops, [{ thread: 't1', add: [], remove: ['INBOX'] }], 'the retry asks for the archive');
  assert.equal(retry.commit().status, 0);
  assert.equal(pending(thread('t1', { ...AD, labels: [LABELS.junk] })), '', 'once the archive is applied, it is done');
  assert.deepEqual(undo(), [
    { thread: 't1', add: ['INBOX'], remove: [] },
    { thread: 't1', add: [], remove: [LABELS.junk] },
  ]);
});

test('CLI: a failed.json that does not fit the plan halts before anything is logged, and keeps the plan', t => {
  const { box, planned } = sandbox(t);
  const run = planned([thread('t1'), thread('t2', AD)], [record('t1'), record('t2', JUNK)]);
  for (const bad of [
    { thread: 't1' },
    ['t1'],
    [{ thread: 'unknown', add: [LABELS.todo] }],
    [{ thread: 't1' }],
    [{ thread: 't1', add: [LABELS.junk] }],
    [{ thread: 't1', add: LABELS.todo }],
  ]) {
    run.put('failed.json', bad);
    const r = run.commit();
    assert.equal(r.status, 2, JSON.stringify(bad));
    assert.match(r.stdout, /HALT: failed\.json .*run this commit again/);
  }
  writeFileSync(join(run.files, 'failed.json'), 't1, t2');
  assert.match(run.commit().stdout, /HALT: failed\.json is not valid JSON.*run this commit again/);
  assert.deepEqual(readdirSync(box), [`run-${run.id}`]);
  run.put('failed.json', []);
  assert.equal(run.commit().status, 0);
});

test('CLI: an unfinished thread older than the window is searched again, however old its mail is', t => {
  for (const days of [60, 800]) {
    const { planned, start } = sandbox(t);
    const old = thread('t1', { date: `${daysAgo(days)}T10:00:00Z` });
    const first = planned([old], [record('t1')]);
    first.put('failed.json', [{ thread: 't1', add: [LABELS.todo] }]);
    assert.equal(first.commit().status, 0);
    assert.ok(start().search.startsWith(after(daysAgo(days + 1))), 'the window reaches back to the failed thread');
    assert.equal(planned([old], [record('t1')]).commit().status, 0);
    assert.ok(start().search.startsWith(after(daysAgo(1))), 'once applied, the window is the normal one');
  }
});

test('CLI: an unfinished thread is dropped a year after the last run that left it so', t => {
  const { box, planned, state } = sandbox(t);
  const left = { date: daysAgo(900), on: daysAgo(364) };
  const write = on => writeFileSync(join(box, 'state.json'), JSON.stringify({ ...emptyState(), last_run: daysAgo(1), failed: { t1: { ...left, on } } }));
  mkdirSync(box, { recursive: true });
  // A search that skipped a label never proves the thread gone.
  write(left.on);
  assert.equal(planned([], [], '--skip-label', 'Private').commit().status, 0);
  assert.deepEqual(state().failed, { t1: left });
  write(daysAgo(366));
  assert.equal(planned([], [], '--skip-label', 'Private').commit().status, 0);
  assert.equal(state().failed, undefined);
});

test('CLI: a run that halts has no plan to commit; clean deletes its files', t => {
  const { box, cli, start } = sandbox(t);
  const run = start();
  run.fetched(thread('t1'), thread('t1'));
  run.records(record('t1'));
  const halted = run.plan();
  assert.equal(halted.status, 2);
  assert.match(halted.stdout, /^HALT: .*twice/);
  const refused = run.commit();
  assert.equal(refused.status, 2);
  assert.match(refused.stdout, /HALT: no plan [0-9a-f]{12} to commit/);
  assert.equal(existsSync(join(box, 'state.json')), false);
  for (const cmd of ['pending', 'plan', 'commit', 'clean']) {
    assert.equal(cli(cmd, '--run', '../state').status, 1, `${cmd}: a run id is 12 hex digits, never a path`);
    if (cmd !== 'clean') assert.equal(cli(cmd).status, 1, `${cmd}: the run id is required`);
  }
  assert.equal(cli('clean', '--run', run.id).status, 0);
  assert.deepEqual(readdirSync(box), []);
  assert.match(run.plan().stdout, /HALT: there is no run/);
  assert.equal(cli('query', '--skip-label').status, 1, 'a value flag without its value is refused');
  assert.equal(cli('frobnicate').status, 1);
});

test('CLI: commit records the plan the user saw; a run is planned once', t => {
  const { start, planned, log } = sandbox(t);
  const first = planned([thread('t1')], [record('t1')]);
  const second = planned([thread('t1')], [record('t1')]);
  first.records(record('t1', JUNK));
  const again = first.plan();
  assert.equal(again.status, 0);
  assert.deepEqual(again.stdout.trim().split('\n').map(l => JSON.parse(l)), first.ops, 'the plan whose changes may be applied is never replaced');
  const third = start();
  third.fetched(thread('t1'));
  assert.equal(first.commit().status, 0, 'the plan shown is committed');
  const late = second.commit();
  assert.equal(late.status, 2, 'the other plan was made on the old state');
  assert.match(late.stdout, /logged for `undo`/);
  assert.deepEqual(log().map(e => [e.run, e.add]), [[first.id, [LABELS.todo]], [second.id, [LABELS.todo]]], 'both runs\' applied changes can be undone');
  for (const step of [third.pending, third.plan]) assert.match(step().stdout, /HALT: the mailbox state changed after this run's search/);
});

test('CLI: runs never share files: each plan uses its own search, and commit and clean leave other runs alone', t => {
  const { cli, start, planned, state } = sandbox(t);
  assert.equal(planned([thread('t1')], [record('t1')]).commit().status, 0);
  const a = start('--skip-label', 'Private');
  a.fetched();
  // Another run searches without the exclusion, then ends.
  const b = planned([thread('t1', { labels: ['INBOX', LABELS.todo] })]);
  assert.equal(cli('clean', '--run', b.id).status, 0);
  assert.equal(cli('clean').status, 0);
  assert.equal(a.plan().status, 0, 'its files are still there');
  assert.equal(a.commit().status, 0);
  assert.deepEqual(state().threads.t1.labels, [LABELS.todo], 'what its own search skipped is not taken as gone');

  const c = start();
  const d = planned([thread('t1', { labels: ['INBOX', LABELS.todo] })]);
  assert.equal(d.commit().status, 0);
  assert.equal(existsSync(c.files), true, 'a commit deletes only its own run');
});

test('CLI: clean --run deletes only that run; a bare clean only abandoned ones', t => {
  const { box, cli, start, planned } = sandbox(t);
  const mine = planned([thread('t1')], [record('t1')]);
  const other = planned([thread('t1')], [record('t1')]);
  const unplanned = start();
  age(other.files, 2);
  assert.equal(cli('clean', '--run', mine.id).status, 0);
  assert.deepEqual(readdirSync(box).sort(), [`run-${other.id}`, `run-${unplanned.id}`].sort(), 'clean --run never deletes another run');
  age(other.files, 0);
  assert.equal(cli('clean').status, 0);
  assert.equal(readdirSync(box).length, 2, 'fresh runs are never swept');
  age(other.files, 2);
  age(unplanned.files, 2);
  assert.equal(cli('clean').status, 0);
  assert.deepEqual(readdirSync(box), [], 'an abandoned run, with its quotes, does not stay forever');
});

test('a reply that arrives while the run reads decides nothing; the next run reads the thread again', t => {
  // The reader saw m-new; the search, and so the label change and the quote's source, m-t1.
  const late = run({ threads: [thread('t1', AD), thread('t2')], records: [record('t1', { ...JUNK, message_id: 'm-new' }), record('t2')] });
  assert.deepEqual(late.ops.map(o => o.thread), ['t2']);
  assert.deepEqual(late.proposals.map(p => p.source.message_id), ['m-t2']);
  assert.equal(late.threads.t1, undefined);

  const { planned, pending, state, start } = sandbox(t);
  const old = thread('t1', { date: `${daysAgo(60)}T10:00:00Z` });
  const first = planned([old], [record('t1', { message_id: 'm-new' })]);
  assert.deepEqual(first.ops, []);
  assert.equal(first.commit().stdout.trim(), 'mailbox: 0 sorted, 0 to do, 1 left for the next run');
  assert.ok(start().search.startsWith(after(daysAgo(61))), 'the next search reaches back to it');
  assert.equal(pending(old), 't1\n');

  // The next run sees the new message: the thread is sorted as usual.
  const fixed = planned([{ ...old, message_id: 'm-new', messages: 2 }], [record('t1', { message_id: 'm-new' })]);
  assert.deepEqual(fixed.ops, [{ thread: 't1', add: [LABELS.todo], remove: [] }]);
  assert.equal(fixed.commit().status, 0);
  assert.equal(state().failed, undefined);
});

test('a reader that twice names another message for the same one sends the thread to Needs review', () => {
  const state = { ...emptyState(), failed: { t1: { date: '2026-12-01', on: '2026-12-01', unread: 'm-t1' } } };
  const r = run({ state, threads: [thread('t1')], records: [record('t1', { message_id: 'm-wrong' })] });
  assert.deepEqual(r.ops, [{ thread: 't1', add: [LABELS.review], remove: [] }]);
  assert.deepEqual(r.deferred, []);
  assert.equal(r.proposals.length, 0);
});

test('a new latest message is read even when a deletion keeps the count; a deletion alone is not new mail', () => {
  const first = run({ threads: [thread('t1', { messages: 2 })], records: [record('t1')] });
  const state = { ...emptyState(), threads: first.threads };
  const pending = (extra, s = state) => pendingThreads(parseFetched({ account: ACCOUNT, threads: [thread('t1', { messages: 2, ...extra })] }), s);
  assert.deepEqual(pending({}), []);
  assert.deepEqual(pending({ message_id: 'm-reply', date: '2026-12-02T09:00:00Z' }), ['t1']);
  assert.deepEqual(pending({ message_id: 'm-older', date: '2026-11-20T09:00:00Z', messages: 1 }), []);
  // The same day: an earlier message left as the latest by a deletion is not new;
  // a later one, with a deletion keeping the count, is.
  assert.deepEqual(pending({ message_id: 'm-morning', date: '2026-12-01T08:00:00Z', messages: 1 }), []);
  assert.deepEqual(pending({ message_id: 'm-evening', date: '2026-12-01T18:00:00Z' }), ['t1']);
  // State written before times were kept: the day decides.
  const { at: _at, ...dayOnly } = first.threads.t1;
  assert.deepEqual(pending({ message_id: 'm-evening', date: '2026-12-01T18:00:00Z' }, { ...emptyState(), threads: { t1: dayOnly } }), ['t1']);
  // State written before message ids were kept: the count still decides.
  const { message_id: _, ...legacy } = first.threads.t1;
  const before = { ...emptyState(), threads: { t1: legacy } };
  assert.deepEqual(pending({ message_id: 'm-reply' }, before), []);
  assert.deepEqual(pending({ message_id: 'm-reply', messages: 3 }, before), ['t1']);
});

test('a follow-up that is not job mail keeps the thread\'s labels and its to-do', () => {
  const first = run({ threads: [thread('t1')], records: [record('t1', { deadline: '2026-12-05' })] });
  const state = { version: 1, last_run: '2026-12-01', threads: first.threads };
  const second = run({
    state,
    threads: [thread('t1', { messages: 2, labels: ['INBOX', LABELS.todo] })],
    records: [record('t1', { category: 'other', company: '', role: '', quote: '' })],
  });
  assert.deepEqual(second.ops, []);
  assert.deepEqual([second.threads.t1.category, second.threads.t1.deadline, second.threads.t1.messages], ['interview', '2026-12-05', 2]);
  assert.equal(second.proposals.length, 0);
});

test('a queued thread that is gone (deleted, or its label removed) leaves the counts', () => {
  const first = run({
    threads: [thread('junk', { sender: 'deals@shop.example' }), thread('t1')],
    records: [record('junk', { category: 'junk', company: '', role: '', quote: '' }), record('t1')],
  });
  const state = { version: 1, last_run: '2026-12-01', threads: first.threads };
  assert.equal(summaryLine(state), 'mailbox: 1 to do, 1 to delete');
  const second = run({ state, threads: [thread('t1', { labels: ['INBOX', LABELS.todo] })] });
  assert.deepEqual(second.ops, []);
  assert.deepEqual(second.threads.junk.labels, []);
  assert.equal(summaryLine({ ...state, threads: { ...state.threads, ...second.threads } }), 'mailbox: 1 to do');
});

test('CLI: a starred thread is queued in data/agent-inbox.md once its labels are applied', t => {
  const { dir, planned } = sandbox(t);
  const threads = [thread('t1', { labels: ['INBOX', 'STARRED'] })];
  const first = planned(threads, [record('t1')]);
  first.put('failed.json', [{ thread: 't1', add: [LABELS.todo] }]);
  assert.equal(first.commit().status, 0);
  assert.equal(existsSync(join(dir, 'data', 'agent-inbox.md')), false, 'a failed thread waits for the next run');
  assert.equal(planned(threads, [record('t1')]).commit().status, 0);
  const queue = readFileSync(join(dir, 'data', 'agent-inbox.md'), 'utf8');
  assert.match(queue, /- \[ \] .* — mailbox: the user starred Gmail thread t1 \(from examplelabs\.com, tracker #7\) and wants help with it/);
  assert.doesNotMatch(queue, /invite you/);
});

test('a match on the company name alone is flagged for the user to check the sender', () => {
  const r = run({
    threads: [thread('t1', { sender: 'notifications@ats.example', subject: 'Example Labs: interview' })],
    records: [record('t1')],
  });
  assert.deepEqual(r.ops, [{ thread: 't1', add: [LABELS.todo], remove: [] }]);
  assert.match(r.events[0].note, /^matched tracker #7 by name only: check that ats\.example really writes for this employer$/);
  const known = run({ threads: [thread('t2', { sender: 'jobs@examplelabs.com' })], records: [record('t2')] });
  assert.equal(known.events[0].note, '', 'the employer\'s own domain needs no warning');
});

test('junk from a kept sender is left alone and recorded as other; other junk is still junk', () => {
  const threads = [
    thread('cam', { sender: 'Camera <alerts@cam.example>' }),
    thread('ad', { sender: 'deals@shop.example' }),
  ];
  const records = [
    record('cam', { category: 'junk', company: '', role: '', quote: '' }),
    record('ad', { category: 'junk', company: '', role: '', quote: '' }),
  ];
  const r = run({ threads, records, keep: new Set(['alerts@cam.example']) });
  assert.deepEqual(r.ops, [{ thread: 'ad', add: [LABELS.junk], remove: ['INBOX'] }]);
  assert.equal(r.threads.cam.category, 'other');
  assert.deepEqual(r.threads.cam.labels, []);
  assert.match(r.events.find(e => e.thread === 'cam').note, /keep list/);
});

test('new mail from a kept sender takes its thread out of the delete queue; other junk stays', () => {
  const kept = new Set(['alerts@cam.example']);
  const state = { version: 1, last_run: '2026-11-20', threads: {
    cam: { messages: 1, category: 'junk', labels: [LABELS.junk], app: null, domain: 'cam.example', date: '2026-11-19', deadline: '', time: '', starred: false, archived_before: false },
    ad: { messages: 1, category: 'junk', labels: [LABELS.junk], app: null, domain: 'shop.example', date: '2026-11-19', deadline: '', time: '', starred: false, archived_before: false },
  } };
  const threads = [
    thread('cam', { sender: 'alerts@cam.example', messages: 2, labels: [LABELS.junk] }),
    thread('ad', { sender: 'deals@shop.example', messages: 2, labels: [LABELS.junk] }),
  ];
  const fetched = parseFetched({ account: ACCOUNT, threads });
  assert.deepEqual(pendingThreads(fetched, state, kept), ['cam']);
  assert.deepEqual(pendingThreads(fetched, state), []);
  const records = [record('cam', { category: 'junk', company: '', role: '', quote: '' })];
  const r = run({ threads, records, state, keep: kept });
  assert.deepEqual(r.ops, [{ thread: 'cam', add: [], remove: [LABELS.junk] }]);
  assert.deepEqual(r.threads.cam.labels, []);
  assert.deepEqual(r.threads.ad.labels, [LABELS.junk], 'a sender nobody kept stays in the queue');
  assert.equal(r.threads.cam.category, 'other', 'no longer junk, so a star on it asks for help');
  const starred = run({ threads: [thread('cam', { sender: 'alerts@cam.example', messages: 2, labels: ['STARRED'] })], state: { ...state, threads: { cam: r.threads.cam } }, keep: kept });
  assert.equal(starred.help.length, 1);
});

test('the keep list takes only addresses, lowercased, and forgets on request', () => {
  assert.deepEqual(updateKeep([], ['Cam <Alerts@Cam.Example>', 'b@x.example'], false), ['alerts@cam.example', 'b@x.example']);
  assert.deepEqual(updateKeep(['alerts@cam.example', 'b@x.example'], ['b@x.example'], true), ['alerts@cam.example']);
  assert.throws(() => updateKeep([], ['not an address'], false), /not an email address/);
});

test('CLI: keep adds a sender, plan honours it, a broken keep.json halts', t => {
  const { box, cli, start, planned } = sandbox(t);
  const threads = [thread('cam', { sender: 'alerts@cam.example' })];
  const records = [record('cam', JUNK)];
  assert.equal(cli('keep').stdout, 'No kept senders.\n');
  assert.equal(cli('keep', 'alerts@cam.example').status, 0);
  assert.equal(cli('keep').stdout, 'alerts@cam.example\n');
  const run = planned(threads, records);
  assert.deepEqual(run.ops, []);
  const waiting = cli('keep', 'other@cam.example');
  assert.equal(waiting.status, 2, 'a plan waiting for its commit was made with the old list');
  assert.match(waiting.stdout, /a mailbox run is in progress/);
  assert.equal(cli('keep').status, 0, 'listing is always fine');
  assert.equal(cli('clean', '--run', run.id).status, 0);
  assert.equal(cli('keep', '--forget', 'alerts@cam.example').stdout, 'No kept senders.\n');
  // A plan older than a day: `commit` refuses it, and `keep` waits until it is cleaned,
  // since its label changes (junking this sender) may still be applied.
  const aged = planned(threads, records);
  age(aged.files, 2);
  const blocked = cli('keep', 'alerts@cam.example');
  assert.equal(blocked.status, 2, 'an aged plan was made without this sender on the list');
  assert.match(blocked.stdout, /more than a day old/);
  assert.equal(cli('keep').stdout, 'No kept senders.\n');
  const late = aged.commit();
  assert.equal(late.status, 2);
  assert.match(late.stdout, /more than a day old/);
  assert.equal(existsSync(join(box, 'state.json')), false, 'nothing of the abandoned plan is recorded');
  age(planned(threads, records).files, 2);
  assert.equal(cli('clean').status, 0);
  assert.equal(cli('keep', 'alerts@cam.example').status, 0, 'a bare clean removes the aged plan');
  writeFileSync(join(box, 'keep.json'), '{"version":1,"senders":["Not An Address"]}');
  const broken = start();
  broken.fetched(...threads);
  assert.equal(broken.plan().status, 2);
});

test('a search that skipped labels concludes nothing about the queued threads it did not fetch', () => {
  const first = run({ threads: [thread('t1')], records: [record('t1')] });
  const state = { version: 1, last_run: '2026-12-01', threads: first.threads };
  const skipped = plan({
    fetched: parseFetched({ account: ACCOUNT, threads: [] }), records: [[]], state,
    apps: apps(), states: STATES, own: OWN, trackerPath: '/data/applications.md', skipped: ['Private'],
  });
  assert.equal(skipped.threads.t1, undefined, 'the to-do keeps its label in the state');
  const complete = run({ state, threads: [] });
  assert.deepEqual(complete.threads.t1.labels, [], 'a complete search still clears a label that is gone');
});

test('CLI: a run whose search skipped a label keeps the queued and unfinished threads it could not see', t => {
  const { cli, start, planned } = sandbox(t);
  const first = planned([thread('t1'), thread('t2', { date: `${daysAgo(60)}T10:00:00Z` })], [record('t1'), record('t2')]);
  first.put('failed.json', [{ thread: 't2', add: [LABELS.todo] }]);
  assert.equal(first.commit().status, 0);
  const skipping = planned([thread('t3')], [record('t3')], '--skip-label', 'Private');
  assert.match(skipping.search, /-label:"Private"$/m);
  assert.equal(skipping.commit().status, 0);
  assert.match(cli('todo').stdout, /thread t1/, 'the to-do is still listed');
  assert.ok(start().search.startsWith(after(daysAgo(61))), 'the window still reaches the failed thread');
});

test('CLI: a failed thread that a complete search no longer returns stops widening the search', t => {
  const { start, planned, state } = sandbox(t);
  const early = start();
  const first = planned([thread('t1', { date: `${daysAgo(60)}T10:00:00Z` })], [record('t1')]);
  first.put('failed.json', [{ thread: 't1', add: [LABELS.todo] }]);
  assert.equal(first.commit().status, 0);
  // A search made before the failure did not reach back to it, so it proves nothing.
  early.fetched(thread('t2'));
  early.records(record('t2'));
  assert.equal(early.plan().status, 2);
  assert.deepEqual(Object.keys(state().failed), ['t1']);
  // The user deleted it: a later search with no skipped label does not return it.
  assert.equal(planned([thread('t2')], [record('t2')]).commit().status, 0);
  assert.ok(start().search.startsWith(after(daysAgo(1))));
});

test('CLI: the next search starts from the day of this one, not of its plan', t => {
  const { start, state } = sandbox(t);
  const run = start();
  const query = JSON.parse(readFileSync(join(run.files, 'query.json'), 'utf8'));
  run.put('query.json', { ...query, date: daysAgo(3) });
  run.fetched();
  assert.equal(run.plan().status, 0);
  assert.equal(run.commit().status, 0);
  assert.equal(state().last_run, daysAgo(3), 'mail that came while the run was reading is inside the next window');
});

test('CLI: a commit halts while another one holds the lock, and leaves its plan to retry', t => {
  const { box, planned, log } = sandbox(t);
  const run = planned([thread('t1')], [record('t1')]);
  const lock = join(box, 'commit.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'held-by-test', started_at: new Date().toISOString() }));
  const busy = run.commit();
  assert.equal(busy.status, 2);
  assert.match(busy.stdout, /HALT: another mailbox commit is running.*run this commit again/);
  assert.equal(existsSync(join(box, 'log.jsonl')), false, 'nothing was logged');
  rmSync(lock, { recursive: true });
  assert.equal(run.commit().status, 0, 'the same plan commits once the lock is free');
  assert.equal(log().length, 1);
});

test('CLI: a commit run again after it stopped before the state repeats nothing', t => {
  const { dir, box, planned, log } = sandbox(t);
  const run = planned([thread('t1', { labels: ['INBOX', 'STARRED'] })], [record('t1')]);
  // As if it had stopped after delivering, before writing the state.
  copyFileSync(join(run.files, 'plan.json'), join(dir, 'plan.json'));
  copyFileSync(join(run.files, 'query.json'), join(dir, 'query.json'));
  assert.equal(run.commit().status, 0);
  rmSync(join(box, 'state.json'));
  mkdirSync(run.files);
  for (const name of ['plan.json', 'query.json']) copyFileSync(join(dir, name), join(run.files, name));
  const again = run.commit();
  assert.equal(again.status, 0);
  assert.match(again.stdout, /1 tracker update to review/);
  const items = readFileSync(join(dir, 'data', 'agent-inbox.md'), 'utf8').split('\n').filter(l => l.startsWith('- [ ]'));
  assert.equal(items.length, 1);
  assert.match(readFileSync(join(dir, 'data', 'agent-inbox.md.once'), 'utf8'), /^mailbox-[0-9a-f]{24}\n$/);
  assert.equal(log().length, 1);
});

test('CLI: a commit whose report could not be written finishes it when run again', t => {
  const { box, planned, state, log } = sandbox(t);
  const run = planned([thread('t1'), thread('t2', AD)], [record('t1'), record('t2', JUNK)]);
  run.put('failed.json', [{ thread: 't2', remove: ['INBOX'] }]);
  const report = join(box, 'report.md');
  mkdirSync(join(report, 'in-the-way'), { recursive: true });
  assert.equal(run.commit().status, 1);
  const saved = state();
  assert.equal(existsSync(join(run.files, 'plan.json')), true, 'the plan stays for the retry');
  rmSync(report, { recursive: true });
  const again = run.commit();
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(again.stdout.trim(), 'mailbox: 2 sorted, 1 to do, 1 tracker update to review, 1 label change failed');
  assert.match(readFileSync(report, 'utf8'), /Tracker updates proposed: 1/);
  assert.deepEqual(state(), saved);
  assert.equal(log().length, 2, 'one line per thread, not repeated');
  assert.equal(existsSync(run.files), false);
});

test('agent-inbox add --once queues a key once, pending or resolved', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-once-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, CAREER_OPS_INBOX: join(dir, 'inbox.md') };
  const add = (...args) => spawnSync(process.execPath, [join(ROOT, 'agent-inbox.mjs'), 'add', ...args], { env, encoding: 'utf8' });
  assert.match(add('look at thread a', '--once', 'k-1').stdout, /^Queued: look at thread a$/m);
  assert.match(add('look at thread a', '--once=k-1').stdout, /^Already queued: k-1$/m);
  assert.equal(add('look at thread b', '--once', 'k 2').status, 1, 'a key with a space is refused');
  assert.match(add('look at thread b', '--once', 'k-2').stdout, /^Queued:/m);
  // A request that only mentions a key is not that key.
  assert.match(add('note about [once:k-3] and k-3').stdout, /^Queued:/m);
  assert.match(add('look at thread c', '--once', 'k-3').stdout, /^Queued: look at thread c$/m);
  // Resolved or deleted, the item was queued once: the key still counts.
  writeFileSync(join(dir, 'inbox.md'), '# Agent Inbox\n');
  assert.match(add('look at thread a', '--once', 'k-1').stdout, /^Already queued: k-1$/m);
  assert.equal(readFileSync(join(dir, 'inbox.md.once'), 'utf8'), 'k-1\nk-2\nk-3\n');
});

test('agent-inbox add --once: a symlinked queue shares its keys, and a key that cannot be recorded queues nothing', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-once-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const add = (queue, ...args) => spawnSync(process.execPath, [join(ROOT, 'agent-inbox.mjs'), 'add', ...args], {
    env: { ...process.env, CAREER_OPS_INBOX: join(dir, queue) }, encoding: 'utf8',
  });
  const items = () => readFileSync(join(dir, 'inbox.md'), 'utf8').split('\n').filter(l => l.startsWith('- [ ]'));
  assert.match(add('inbox.md', 'first', '--once', 'k-0').stdout, /^Queued:/m);
  // Creating a symlink on Windows needs a privilege the runners do not grant.
  if (process.platform !== 'win32') {
    symlinkSync(join(dir, 'inbox.md'), join(dir, 'alias.md'));
    assert.match(add('alias.md', 'look at thread a', '--once', 'k-1').stdout, /^Queued:/m);
    assert.match(add('inbox.md', 'look at thread a', '--once', 'k-1').stdout, /^Already queued: k-1$/m);
    assert.equal(existsSync(join(dir, 'alias.md.once')), false);
  } else {
    assert.match(add('inbox.md', 'look at thread a', '--once', 'k-1').stdout, /^Queued:/m);
  }
  // The key file cannot be replaced, after the item is appended: the queue is put back
  // as it was, items the add would have superseded included, and the retry queues it once.
  const keys = join(dir, 'inbox.md.once');
  const failKeys = join(dir, 'fail-keys.mjs');
  writeFileSync(failKeys, [
    "import fs from 'node:fs';",
    "import { syncBuiltinESMExports } from 'node:module';",
    'const rename = fs.renameSync;',
    'let queueRenames = 0;',
    'const fail = () => { throw Object.assign(new Error(\'EIO: injected\'), { code: \'EIO\' }); };',
    "fs.renameSync = (from, to) => {",
    "  if (String(to).endsWith('.once')) fail();",
    "  if (process.env.FAIL_SECOND_QUEUE_WRITE && String(to).endsWith('inbox.md') && ++queueRenames === 2) fail();",
    '  return rename(from, to);',
    '};',
    'syncBuiltinESMExports();',
  ].join('\n'));
  const failing = (args, env = {}) => spawnSync(process.execPath, ['--import', pathToFileURL(failKeys).href, join(ROOT, 'agent-inbox.mjs'), 'add', ...args], {
    env: { ...process.env, CAREER_OPS_INBOX: join(dir, 'inbox.md'), ...env }, encoding: 'utf8',
  });
  assert.match(add('inbox.md', 'alert: old').stdout, /^Queued:/m);
  const before = readFileSync(join(dir, 'inbox.md'), 'utf8');
  for (const extra of [[], ['--supersede', 'alert:']]) {
    const failed = failing(['alert: new', '--once', 'k-2', ...extra]);
    assert.ok(exitedNonZero(failed), describeSpawn(failed, `add ${extra.join(' ')}`));
    assert.match(failed.stderr, /EIO: injected/);
    assert.equal(readFileSync(join(dir, 'inbox.md'), 'utf8'), before, extra.join(' '));
    assert.equal(readFileSync(keys, 'utf8'), 'k-0\nk-1\n');
  }
  // Nor can the queue be written back: the item still comes out, and the ticked items are named.
  const stuck = failing(['alert: new', '--once', 'k-2', '--supersede', 'alert:'], { FAIL_SECOND_QUEUE_WRITE: '1' });
  assert.ok(exitedNonZero(stuck), describeSpawn(stuck, 'add with the queue write failing'));
  assert.match(stuck.stderr, /the 1 item\(s\) --supersede ticked stay ticked/);
  assert.equal(readFileSync(join(dir, 'inbox.md'), 'utf8'), before.replace(/- \[ \] (.* — alert: old)\n/, '- [x] $1 → result: superseded by a newer item\n'));
  assert.equal(readFileSync(keys, 'utf8'), 'k-0\nk-1\n');
  writeFileSync(join(dir, 'inbox.md'), before);
  assert.match(add('inbox.md', 'alert: new', '--once', 'k-2', '--supersede', 'alert:').stdout, /^Superseded #3: alert: old$/m);
  assert.match(add('inbox.md', 'alert: new', '--once', 'k-2', '--supersede', 'alert:').stdout, /^Already queued: k-2$/m);
  assert.deepEqual(items().map(l => l.split(' — ').pop()), ['first', 'look at thread a', 'alert: new']);
  assert.equal(readFileSync(keys, 'utf8'), 'k-0\nk-1\nk-2\n');
});

test('CLI: a thread that got new mail, or left the search, before the label changes is left as it was', t => {
  const { dir, box, cli, planned, state, log, pending } = sandbox(t);
  // t3 sits in the delete queue already: fetched, but nothing is decided on it.
  const threads = [thread('t1', { labels: ['INBOX', 'STARRED'] }), thread('t2', AD), thread('t3', { labels: [LABELS.junk] })];
  const run = planned(threads, [record('t1'), record('t2', JUNK)]);
  assert.deepEqual(run.ops.map(o => o.thread), ['t1', 't2']);
  run.put('changed.json', ['t1', 'never-fetched']);
  const stray = run.commit();
  assert.equal(stray.status, 2);
  assert.match(stray.stdout, /HALT: changed.json names 1 thread this run did not fetch/);
  run.put('changed.json', ['t1', 't3']);
  const done = run.commit();
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.equal(done.stdout.trim(), 'mailbox: 2 sorted, 0 to do, 1 to delete, 1 left for the next run');
  assert.equal(existsSync(join(dir, 'data', 'reply-proposals')), false, 'no proposal from mail with a newer reply');
  assert.equal(existsSync(join(dir, 'data', 'agent-inbox.md')), false, 'its star is seen next run');
  assert.deepEqual(log().map(l => l.thread), ['t2'], 'its changes were not applied, so undo has nothing to reverse');
  assert.equal(state().threads.t1, undefined);
  assert.deepEqual(Object.keys(state().failed), ['t1']);
  assert.match(readFileSync(join(box, 'report.md'), 'utf8'), /new mail before their label changes: 1/);
  assert.equal(pending(thread('t1', { labels: ['INBOX', 'STARRED'] })), 't1\n', 'the next run reads it again');

  const bad = planned([thread('t3')], [record('t3')]);
  bad.put('changed.json', { thread: 't3' });
  const refused = bad.commit();
  assert.equal(refused.status, 2);
  assert.match(refused.stdout, /HALT: changed.json must be a list of thread ids/);
  assert.equal(cli('commit', '--run', bad.id).status, 2, 'the plan is kept for the corrected retry');
});

test('CLI: a bare clean keeps a run whose commit stopped, until that commit logs its changes', t => {
  const { box, cli, planned, log } = sandbox(t);
  const run = planned([thread('t1')], [record('t1')]);
  writeFileSync(join(run.files, 'failed.json'), '{');
  assert.equal(run.commit().status, 2);
  age(run.files, 2);
  const clean = cli('clean');
  assert.equal(clean.status, 0);
  assert.match(clean.stderr, new RegExp(`kept run ${run.id}: its commit stopped`));
  assert.equal(existsSync(join(run.files, 'plan.json')), true);
  const keep = cli('keep', 'friend@example.net');
  assert.equal(keep.status, 2);
  assert.match(keep.stdout, /commit of run .* stopped/);
  rmSync(join(run.files, 'failed.json'));
  const again = run.commit();
  assert.equal(again.status, 2, 'a day-old plan is still refused');
  assert.match(again.stdout, /logged for `undo`/);
  assert.equal(log().length, 1, 'but its applied changes are logged');
  assert.equal(existsSync(run.files), false);
  assert.deepEqual(readdirSync(box).filter(n => n.startsWith('run-')), []);
});

test('CLI: a search that includes a label again reaches back to the last run that read it', t => {
  const { box, start, planned, state } = sandbox(t);
  mkdirSync(box, { recursive: true });
  writeFileSync(join(box, 'state.json'), JSON.stringify({ ...emptyState(), last_run: daysAgo(10) }));
  assert.equal(planned([], [], '--skip-label', 'Private').commit().status, 0);
  assert.deepEqual(state().skipped, { Private: daysAgo(10) });
  assert.equal(state().last_run, localToday());
  // Still skipping it: the window starts at the last run.
  const still = start('--skip-label', 'Private');
  assert.ok(still.search.startsWith(after(daysAgo(1))), still.search);
  // Including it again: back to the last run that read its mail.
  const all = start();
  assert.ok(all.search.startsWith(after(daysAgo(11))), all.search);
  all.fetched();
  assert.equal(all.plan().status, 0);
  assert.equal(all.commit().status, 0);
  assert.equal(state().skipped, undefined);
  assert.ok(start().search.startsWith(after(daysAgo(1))));
});

test('CLI: skipping one label after another keeps the older bound; any label name counts', t => {
  const { box, start, planned, state } = sandbox(t);
  mkdirSync(box, { recursive: true });
  writeFileSync(join(box, 'state.json'), JSON.stringify({ ...emptyState(), last_run: daysAgo(10) }));
  assert.equal(planned([], [], '--skip-label', 'A').commit().status, 0);
  // B is skipped from a search that reached back for A: mail carrying both was kept
  // out of both searches, so B's bound is that search's, not the last run's.
  const second = planned([], [], '--skip-label', 'B');
  assert.equal(second.commit().status, 0);
  assert.deepEqual(state().skipped, { B: daysAgo(10) });
  assert.ok(start().search.startsWith(after(daysAgo(11))));
  for (const name of ['constructor', '__proto__']) {
    assert.equal(planned([], [], '--skip-label', 'B', '--skip-label', name).commit().status, 0);
    const kept = state().skipped;
    assert.ok(Object.hasOwn(kept, name), name);
    assert.equal(kept[name], localToday(), name);
  }
});

test('CLI: a search widened for one skipped label moves another skipped label\'s bound back', t => {
  // As after skipping A, then A and B, on two days: A's mail is unread since longer.
  const { box, start, planned, state } = sandbox(t);
  mkdirSync(box, { recursive: true });
  writeFileSync(join(box, 'state.json'), JSON.stringify({ ...emptyState(), last_run: daysAgo(1), skipped: { A: daysAgo(10), B: daysAgo(1) } }));
  // Skipping only B reaches back for A: B's mail from then on was kept out too.
  assert.equal(planned([], [], '--skip-label', 'B').commit().status, 0);
  assert.deepEqual(state().skipped, { B: daysAgo(10) });
  assert.ok(start().search.startsWith(after(daysAgo(11))));
});

test('CLI: a plan waits for another plan of the same run', t => {
  const { start } = sandbox(t);
  const run = start();
  run.fetched(thread('t1'));
  run.records(record('t1'));
  const lock = join(run.files, 'plan.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'held-by-test', started_at: new Date().toISOString() }));
  const busy = run.plan();
  assert.equal(busy.status, 2);
  assert.match(busy.stdout, /HALT: another `plan` of this run is running/);
  assert.equal(existsSync(join(run.files, 'plan.json')), false);
  rmSync(lock, { recursive: true });
  assert.equal(run.plan().status, 0);
});

test('CLI: forwards from an address in the CAREER_OPS_PROFILE profile are matched by their original sender', t => {
  const other = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-profile-')));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  const profile = join(other, 'profile.yml');
  writeFileSync(profile, 'candidate:\n  email: "jane@example.com"\n  alternate_emails: ["jane.forwards@example.net"]\n');
  const { box, planned } = sandbox(t, { CAREER_OPS_PROFILE: profile });
  const fwd = thread('t1', { sender: 'Jane <jane.forwards@example.net>', subject: 'Fwd: next steps' });
  const run = planned([fwd], [record('t1', { original_sender: 'jobs@examplelabs.com' })]);
  assert.deepEqual(run.ops, [{ thread: 't1', add: [LABELS.todo], remove: [] }]);
  assert.equal(run.commit().status, 0);
  // Read as the user's own forward, it matched on the employer's domain, not on a name.
  assert.doesNotMatch(readFileSync(join(box, 'report.md'), 'utf8'), /by name only/);
});
