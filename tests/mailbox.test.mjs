// tests/mailbox.test.mjs — the mailbox mode's decisions (mailbox.mjs) on
// invented mail. No Gmail: every input is the metadata and reader records the
// agent would pass, and every CLI run uses a disposable data root.
//
// Run: node --test tests/mailbox.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LABELS, MAX_PROPOSALS, Halt, accountId, checkRecord, emptyState, isCalendarDate, parseFetched,
  pendingThreads, plan, senderAddress, summaryLine, todoItems, updateKeep,
} from '../mailbox.mjs';
import { readReplyProposals } from '../lib/reply-proposals.mjs';
import { resolveColumns, parseTrackerRow } from '../tracker-parse.mjs';
import { loadCanonicalStates } from '../tracker-utils.mjs';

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
    thread_id: id, category: 'interview', company: 'Example Labs', role: 'Backend Engineer', original_sender: '',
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
  assert.deepEqual(ok.threads[0], { ...thread('t1'), sender: 'jobs@examplelabs.com', date: '2026-12-01' });
  for (const [bad, re] of [
    [{ threads: [] }, /account/],
    [{ account: ACCOUNT, threads: [thread('t1'), thread('t1')] }, /twice/],
    [{ account: ACCOUNT, threads: [thread('t/1')] }, /Gmail ids/],
    [{ account: ACCOUNT, threads: [thread('t1', { date: 'yesterday' })] }, /date/],
    [{ account: ACCOUNT, threads: [thread('t1', { messages: 0 })] }, /messages/],
    [{ account: ACCOUNT, threads: [thread('t1', { subject: 'a\u202eb' })] }, /plain text/],
    [{ account: ACCOUNT, threads: [thread('t1', { labels: 'INBOX' })] }, /labels/],
  ]) assert.throws(() => parseFetched(bad), err => err instanceof Halt && re.test(err.message));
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

function sandbox(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-mailbox-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(join(dir, 'data', 'applications.md'), TRACKER);
  writeFileSync(join(dir, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jane Placeholder"\n  email: "jane@example.com"\n');
  const env = {
    ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '', CAREER_OPS_PROFILE: '', CAREER_OPS_INBOX: '',
  };
  const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, env, encoding: 'utf8', timeout: 30_000 });
  const write = (name, value) => {
    const file = join(dir, name);
    writeFileSync(file, JSON.stringify(value));
    return file;
  };
  // `commit` must name the plan the user saw: the run id the last `plan` printed.
  let shown = '000000000000';
  const plan = (...args) => {
    const r = cli('plan', ...args);
    shown = r.stderr.match(/^run: ([0-9a-f]{12})$/m)?.[1] ?? shown;
    return r;
  };
  const commit = (...args) => cli('commit', '--run', shown, ...args);
  return { dir, cli, write, plan, commit };
}

test('CLI: plan changes nothing; commit writes drops that core\'s reply-watch reader accepts', t => {
  const { dir, cli, write, plan, commit } = sandbox(t);
  mkdirSync(join(dir, 'data', 'mailbox'), { recursive: true });
  const fetched = write('data/mailbox/fetched.json', { account: ACCOUNT, threads: [thread('t1'), thread('t2', { sender: 'deals@shop.example', labels: ['INBOX', 'STARRED'] })] });
  const records = write('data/mailbox/records-01.json', [record('t1', { deadline: '2099-12-05' }), record('t2', { category: 'junk', company: '', role: '', quote: '' })]);

  assert.equal(cli('pending', fetched).stdout, 't1,t2\n');
  const planned = plan(fetched, records);
  assert.equal(planned.status, 0, planned.stderr);
  assert.deepEqual(planned.stdout.trim().split('\n').map(l => JSON.parse(l)), [
    { thread: 't1', add: [LABELS.todo], remove: [] },
    { thread: 't2', add: [LABELS.junk], remove: ['INBOX'] },
  ]);
  assert.equal(existsSync(join(dir, 'data', 'reply-proposals')), false, 'plan is a dry run');
  assert.equal(existsSync(join(dir, 'data', 'mailbox', 'state.json')), false);

  const committed = commit();
  assert.equal(committed.status, 0, committed.stderr);
  assert.equal(committed.stdout.trim(), 'mailbox: 2 sorted, 1 to do, 1 tracker update to review, 1 to delete');

  const lines = readFileSync(join(dir, 'data', 'applications.md'), 'utf8').split('\n');
  const rows = lines.map(line => parseTrackerRow(line, resolveColumns(lines))).filter(Boolean);
  const { recommendations, warnings } = readReplyProposals(dir, join(dir, 'data', 'applications.md'), rows, STATES);
  assert.deepEqual(warnings, []);
  assert.deepEqual(recommendations.map(r => [r.num, r.oldStatus, r.newStatus]), [[7, 'Applied', 'Interview']]);

  const report = readFileSync(join(dir, 'data', 'mailbox', 'report.md'), 'utf8');
  assert.match(report, /- interview: #7 "Example Labs" — "Backend Engineer" · by 2099-12-05 \(thread t1\)/);
  assert.doesNotMatch(report, /invite you/, 'no email text in the report');
  assert.equal(existsSync(join(dir, 'data', 'agent-inbox.md')), false, 'a starred junk thread asks for no help');
  assert.deepEqual(readdirSync(join(dir, 'data', 'mailbox')).sort(), ['log.jsonl', 'report.md', 'state.json'], 'scratch files with email text are gone');
  assert.equal(commit().status, 2, 'a plan is committed once');
  writeFileSync(fetched, JSON.stringify({ account: ACCOUNT, threads: [thread('t1'), thread('t2', { sender: 'deals@shop.example', labels: ['INBOX', 'STARRED'] })] }));

  // Committing the same message again rewrites nothing.
  const again = write('records-02.json', [record('t1', { deadline: '2099-12-05' })]);
  rmSync(join(dir, 'data', 'mailbox', 'state.json'));
  assert.equal(plan(fetched, again).status, 0);
  assert.equal(commit().status, 0);
  assert.equal(readdirSync(join(dir, 'data', 'reply-proposals')).length, 1);
});

test('CLI: failed label changes are read again; a stale plan is refused; undo reverses a day', t => {
  const { dir, cli, write, plan, commit } = sandbox(t);
  const fetched = write('fetched.json', { account: ACCOUNT, threads: [thread('t1'), thread('t2', { sender: 'deals@shop.example' })] });
  const records = write('records.json', [record('t1'), record('t2', { category: 'junk', company: '', role: '', quote: '' })]);
  assert.equal(plan(fetched, records).status, 0);
  writeFileSync(join(dir, 'data', 'mailbox', 'state.json'), JSON.stringify(emptyState()));
  const stale = commit();
  assert.equal(stale.status, 2);
  assert.match(stale.stdout, /HALT: the mailbox state changed/);
  const log = join(dir, 'data', 'mailbox', 'log.jsonl');
  assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 2, 'changes applied before the halt are logged for undo');
  rmSync(log);

  rmSync(join(dir, 'data', 'mailbox', 'state.json'));
  assert.equal(plan(fetched, records).status, 0);
  const committed = commit('--failed', 't2');
  assert.match(committed.stdout, /1 label change failed/);
  assert.equal(cli('pending', fetched).stdout, 't2\n');

  const state = JSON.parse(readFileSync(join(dir, 'data', 'mailbox', 'state.json'), 'utf8'));
  const day = state.last_run;
  const undo = cli('undo', day);
  assert.deepEqual(undo.stdout.trim().split('\n').map(l => JSON.parse(l)), [{ thread: 't1', add: [], remove: [LABELS.todo] }]);
  assert.match(cli('query').stdout, new RegExp(`^\\{after:\\d{4}/\\d{2}/\\d{2} label:"${LABELS.todo}" label:"${LABELS.review}" label:"${LABELS.junk}"\\} -in:sent -in:chats$`, 'm'));
});

test('CLI: a failed thread older than the window is searched again', t => {
  const { dir, cli, write, plan, commit } = sandbox(t);
  const old = thread('t1', { date: '2026-01-05T10:00:00Z' });
  const fetched = write('fetched.json', { account: ACCOUNT, threads: [old] });
  assert.equal(plan(fetched, write('records.json', [record('t1')])).status, 0);
  assert.equal(commit('--failed', 't1').status, 0);
  assert.match(cli('query').stdout, /^\{after:2026\/01\/04 /, 'the window reaches back to the failed thread');
  assert.equal(plan(fetched, write('records.json', [record('t1')])).status, 0);
  assert.equal(commit().status, 0);
  assert.doesNotMatch(cli('query').stdout, /after:2026\/01\/04/, 'once applied, the window is the normal one');
});

test('CLI: a run that halts prints no run id, so nothing of it is committed; clean deletes the run files', t => {
  const { dir, cli, write, plan, commit } = sandbox(t);
  mkdirSync(join(dir, 'data', 'mailbox'), { recursive: true });
  const bad = write('data/mailbox/fetched.json', { account: ACCOUNT, threads: [thread('t1'), thread('t1')] });
  const records = write('data/mailbox/records-01.json', [record('t1')]);
  const halted = plan(bad, records);
  assert.equal(halted.status, 2);
  assert.doesNotMatch(halted.stderr, /^run:/m);
  const refused = commit();
  assert.equal(refused.status, 2);
  assert.match(refused.stdout, /HALT: no plan 0{12} to commit/);
  assert.equal(existsSync(join(dir, 'data', 'mailbox', 'state.json')), false);
  assert.equal(cli('commit', '--run', '../state').status, 1, 'a run id is 12 hex digits, never a path');
  assert.equal(cli('dir').stdout.trim(), join(dir, 'data', 'mailbox'));
  assert.equal(cli('clean').status, 0);
  assert.deepEqual(readdirSync(join(dir, 'data', 'mailbox')), []);
});

test('CLI: commit records the plan the user saw, even after another plan', t => {
  const { dir, cli, write, plan } = sandbox(t);
  const fetched = write('fetched.json', { account: ACCOUNT, threads: [thread('t1')] });
  const records = write('records.json', [record('t1')]);
  const runId = r => r.stderr.match(/^run: (\w+)$/m)[1];
  const first = runId(plan(fetched, records));
  const second = runId(plan(fetched, records));
  assert.notEqual(first, second);
  assert.equal(cli('commit').status, 1, 'the run id is required');
  assert.equal(cli('commit', '--run', first).status, 0, 'the plan shown is committed');
  const late = cli('commit', '--run', second);
  assert.equal(late.status, 2, 'the other plan was made on the old state');
  assert.match(late.stdout, /logged for `undo`/);
  const log = readFileSync(join(dir, 'data', 'mailbox', 'log.jsonl'), 'utf8').trim().split('\n');
  assert.equal(log.length, 2, 'both runs\' applied changes can be undone');
});

test('CLI: clean --run deletes only that run\'s plan; a bare clean keeps fresh plans', t => {
  const { dir, cli, write, plan } = sandbox(t);
  const fetched = write('fetched.json', { account: ACCOUNT, threads: [thread('t1')] });
  const records = write('records.json', [record('t1')]);
  const runId = r => r.stderr.match(/^run: (\w+)$/m)[1];
  const mine = runId(plan(fetched, records));
  const other = runId(plan(fetched, records));
  const box = join(dir, 'data', 'mailbox');
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  utimesSync(join(box, `plan-${other}.json`), old, old);
  assert.equal(cli('clean', '--run', '../state').status, 1, 'a run id is 12 hex digits, never a path');
  assert.equal(cli('clean', '--run', mine).status, 0);
  assert.deepEqual(readdirSync(box).sort(), [`plan-${other}.json`], 'clean --run never deletes another run\'s plan');
  utimesSync(join(box, `plan-${other}.json`), new Date(), new Date());
  assert.equal(cli('clean').status, 0);
  assert.deepEqual(readdirSync(box), [`plan-${other}.json`], 'a fresh plan is never swept');
  utimesSync(join(box, `plan-${other}.json`), old, old);
  assert.equal(cli('clean').status, 0);
  assert.deepEqual(readdirSync(box), [], 'an abandoned plan, with its quotes, does not stay forever');
});

test('CLI: a malformed fetched.json halts with exit 2 and writes nothing', t => {
  const { dir, cli, write, plan, commit } = sandbox(t);
  const fetched = write('fetched.json', { account: ACCOUNT, threads: [thread('t1'), thread('t1')] });
  const r = plan(fetched);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /^HALT: .*twice/);
  assert.equal(existsSync(join(dir, 'data', 'mailbox')), false);
  assert.equal(cli('query', '--skip-label').status, 1, 'a value flag without its value is refused');
  assert.equal(cli('frobnicate').status, 1);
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
  const { dir, cli, write, plan, commit } = sandbox(t);
  const fetched = write('fetched.json', { account: ACCOUNT, threads: [thread('t1', { labels: ['INBOX', 'STARRED'] })] });
  const records = write('records.json', [record('t1')]);
  assert.equal(plan(fetched, records).status, 0);
  assert.equal(commit('--failed', 't1').status, 0);
  assert.equal(existsSync(join(dir, 'data', 'agent-inbox.md')), false, 'a failed thread waits for the next run');
  assert.equal(plan(fetched, records).status, 0);
  assert.equal(commit().status, 0);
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
  const { dir, cli, write, plan } = sandbox(t);
  assert.equal(cli('keep').stdout, 'No kept senders.\n');
  assert.equal(cli('keep', 'alerts@cam.example').status, 0);
  assert.equal(cli('keep').stdout, 'alerts@cam.example\n');
  const fetched = write('fetched.json', { account: ACCOUNT, threads: [thread('cam', { sender: 'alerts@cam.example' })] });
  const records = write('records-01.json', [record('cam', { category: 'junk', company: '', role: '', quote: '' })]);
  const planned = plan(fetched, records);
  assert.equal(planned.status, 0, planned.stderr);
  assert.equal(planned.stdout, '');
  const waiting = cli('keep', 'other@cam.example');
  assert.equal(waiting.status, 2, 'a plan waiting for its commit was made with the old list');
  assert.match(waiting.stdout + waiting.stderr, /a mailbox run is in progress/);
  assert.equal(cli('keep').status, 0, 'listing is always fine');
  assert.equal(cli('clean', '--run', planned.stderr.match(/^run: (\w+)$/m)[1]).status, 0);
  assert.equal(cli('keep', '--forget', 'alerts@cam.example').stdout, 'No kept senders.\n');
  // A plan older than a day: `commit` refuses it, and `keep` waits until it is cleaned,
  // since its label changes (junking this sender) may still be applied.
  const aged = plan(fetched, records);
  const agedId = aged.stderr.match(/^run: (\w+)$/m)[1];
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  utimesSync(join(dir, 'data', 'mailbox', `plan-${agedId}.json`), old, old);
  const blocked = cli('keep', 'alerts@cam.example');
  assert.equal(blocked.status, 2, 'an aged plan was made without this sender on the list');
  assert.match(blocked.stdout + blocked.stderr, /more than a day old/);
  assert.equal(cli('keep').stdout, 'No kept senders.\n');
  const late = cli('commit', '--run', agedId);
  assert.equal(late.status, 2);
  assert.match(late.stdout, /more than a day old/);
  assert.equal(existsSync(join(dir, 'data', 'mailbox', 'state.json')), false, 'nothing of the abandoned plan is recorded');
  const stale = plan(fetched, records).stderr.match(/^run: (\w+)$/m)[1];
  utimesSync(join(dir, 'data', 'mailbox', `plan-${stale}.json`), old, old);
  assert.equal(cli('clean').status, 0);
  assert.equal(cli('keep', 'alerts@cam.example').status, 0, 'a bare clean removes the aged plan');
  assert.equal(cli('keep', '--forget', 'alerts@cam.example').status, 0);
  writeFileSync(join(dir, 'data', 'mailbox', 'keep.json'), '{"version":1,"senders":["Not An Address"]}');
  assert.equal(plan(fetched, records).status, 2);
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

test('CLI: query records the labels it skipped, and plan keeps queued threads it could not see', t => {
  const { dir, cli, write, plan, commit } = sandbox(t);
  assert.equal(plan(write('fetched.json', { account: ACCOUNT, threads: [thread('t1')] }), write('records.json', [record('t1')])).status, 0);
  assert.equal(commit().status, 0);
  assert.match(cli('query', '--skip-label', 'Private').stdout, /-label:"Private"$/m);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'data', 'mailbox', 'query.json'), 'utf8')), { skip_labels: ['Private'] });
  assert.equal(plan(write('fetched.json', { account: ACCOUNT, threads: [] })).status, 0);
  assert.equal(commit().status, 0);
  assert.equal(existsSync(join(dir, 'data', 'mailbox', 'query.json')), false, 'commit removes it with the run files');
  assert.match(cli('todo').stdout, /thread t1/, 'the to-do is still listed');
});

test('CLI: a junk thread whose archive failed is sorted again, though it already has the delete label', t => {
  const { cli, write, plan, commit } = sandbox(t);
  const junk = { category: 'junk', company: '', role: '', quote: '' };
  const fetched = write('fetched.json', { account: ACCOUNT, threads: [thread('t1', { sender: 'deals@shop.example' })] });
  assert.equal(plan(fetched, write('records.json', [record('t1', junk)])).status, 0);
  assert.equal(commit('--failed', 't1').status, 0);
  // The label was added, removing INBOX failed.
  const half = write('fetched.json', { account: ACCOUNT, threads: [thread('t1', { sender: 'deals@shop.example', labels: ['INBOX', LABELS.junk] })] });
  assert.equal(cli('pending', half).stdout, 't1\n');
  assert.equal(plan(half, write('records.json', [record('t1', junk)])).status, 0);
  assert.equal(commit().status, 0);
  assert.equal(cli('pending', half).stdout, '', 'once the archive is applied, it is done');
});

test('CLI: an unrelated successful run does not drop the retry window of a failed thread', t => {
  const { cli, write, plan, commit } = sandbox(t);
  const old = write('fetched.json', { account: ACCOUNT, threads: [thread('t1', { date: '2026-01-05T10:00:00Z' })] });
  assert.equal(plan(old, write('records.json', [record('t1')])).status, 0);
  assert.equal(commit('--failed', 't1').status, 0);
  // A run whose search skipped a label t1 also carries commits other mail.
  assert.equal(cli('query', '--skip-label', 'Private').status, 0);
  assert.equal(plan(write('fetched.json', { account: ACCOUNT, threads: [thread('t2')] }), write('records.json', [record('t2')])).status, 0);
  assert.equal(commit().status, 0);
  assert.match(cli('query').stdout, /^\{after:2026\/01\/04 /, 'the window still reaches the failed thread');
});

test('CLI: a failed thread that a complete search no longer returns stops widening the search', t => {
  const { cli, write, plan, commit } = sandbox(t);
  assert.equal(plan(write('fetched.json', { account: ACCOUNT, threads: [thread('t1', { date: '2026-01-05T10:00:00Z' })] }), write('records.json', [record('t1')])).status, 0);
  assert.equal(commit('--failed', 't1').status, 0);
  // The user deleted it: a search with no skipped label does not return it.
  assert.equal(cli('query').status, 0);
  assert.equal(plan(write('fetched.json', { account: ACCOUNT, threads: [thread('t2')] }), write('records.json', [record('t2')])).status, 0);
  assert.equal(commit().status, 0);
  assert.doesNotMatch(cli('query').stdout, /after:2026\/01\/04/);
});

test('CLI: a commit halts while another one holds the lock, and leaves its plan to retry', t => {
  const { dir, write, plan, commit } = sandbox(t);
  assert.equal(plan(write('fetched.json', { account: ACCOUNT, threads: [thread('t1')] }), write('records.json', [record('t1')])).status, 0);
  const lock = join(dir, 'data', 'mailbox', 'commit.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'held-by-test', started_at: new Date().toISOString() }));
  const busy = commit();
  assert.equal(busy.status, 2);
  assert.match(busy.stdout, /HALT: another mailbox commit is running/);
  assert.equal(existsSync(join(dir, 'data', 'mailbox', 'log.jsonl')), false, 'nothing was logged');
  rmSync(lock, { recursive: true });
  assert.equal(commit().status, 0, 'the same plan commits once the lock is free');
});

test('CLI: a commit retried after it queued a help request does not queue it twice', t => {
  const { dir, write, plan, commit } = sandbox(t);
  const fetched = write('fetched.json', { account: ACCOUNT, threads: [thread('t1', { labels: ['INBOX', 'STARRED'] })] });
  assert.equal(plan(fetched, write('records.json', [record('t1')])).status, 0);
  const mailbox = join(dir, 'data', 'mailbox');
  const planFile = readdirSync(mailbox).find(n => n.startsWith('plan-'));
  const saved = readFileSync(join(mailbox, planFile), 'utf8');
  assert.equal(commit().status, 0);
  // As if the commit had stopped after queueing, before writing the state.
  rmSync(join(mailbox, 'state.json'));
  writeFileSync(join(mailbox, planFile), saved);
  assert.equal(commit().status, 0);
  const items = readFileSync(join(dir, 'data', 'agent-inbox.md'), 'utf8').split('\n').filter(l => l.startsWith('- [ ]'));
  assert.equal(items.length, 1);
  assert.match(items[0], /\[once:mailbox-[0-9a-f]{24}\]$/);
});

test('agent-inbox add --once queues a key once, pending or resolved', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-once-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, CAREER_OPS_INBOX: join(dir, 'inbox.md') };
  const add = (...args) => spawnSync(process.execPath, [join(ROOT, 'agent-inbox.mjs'), 'add', ...args], { env, encoding: 'utf8' });
  assert.match(add('look at thread a', '--once', 'k-1').stdout, /^Queued: look at thread a \[once:k-1\]$/m);
  assert.match(add('look at thread a', '--once=k-1').stdout, /^Already queued: \[once:k-1\]$/m);
  assert.equal(add('look at thread b', '--once', 'k 2').status, 1, 'a key with a space is refused');
  assert.match(add('look at thread b', '--once', 'k-2').stdout, /^Queued:/m);
  const items = readFileSync(join(dir, 'inbox.md'), 'utf8').split('\n').filter(l => l.startsWith('- [ ]'));
  assert.equal(items.length, 2);
});
