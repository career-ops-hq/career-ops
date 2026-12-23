// reply-watch proposes a status only on evidence that supports it (#9082): a
// confident match, a forward lifecycle move, and a reply not already reviewed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { isForwardMove } from '../reply-watch.mjs';

const SCRIPT = join(ROOT, 'reply-watch.mjs');
const HEADER = '# Applications\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n';

function workspace(t, rows) {
  const tmp = mkdtempSync(join(tmpdir(), 'career-ops-reply-gates-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  mkdirSync(join(tmp, 'data'), { recursive: true });
  const tracker = join(tmp, 'data', 'applications.md');
  writeFileSync(tracker, HEADER + rows.map(([num, company, status]) =>
    `| ${num} | 2026-06-01 | ${company} | Backend Engineer | 4.0/5 | ${status} | ❌ | - | |`).join('\n') + '\n');
  return { tmp, tracker, candidates: join(tmp, 'candidates.json') };
}

function run(ws, input = '') {
  const res = spawnSync(NODE, [SCRIPT, ws.candidates], {
    cwd: ws.tmp,
    input,
    encoding: 'utf-8',
    timeout: 30000,
    // Drop every inherited CAREER_OPS_* override (a lock, an activity folder,
    // a database) and pin the workspace paths, so a run never touches real
    // data and behaves the same on every machine.
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CAREER_OPS_'))),
      CAREER_OPS_ROOT: ws.tmp,
      CAREER_OPS_TRACKER: ws.tracker,
      CAREER_OPS_TRACKER_DB: join(ws.tmp, 'data', 'applications.db'),
    },
  });
  assert.equal(res.status, 0, describeSpawn(res));
  return res;
}

const invite = (company, id = `${company}-invite`) => ({
  message_id: id,
  from: `hr@${company.toLowerCase()}.com`,
  subject: `${company} — Backend Engineer`,
  body_snippet: 'We would like to invite you to interview.',
});

test('isForwardMove allows only later lifecycle states', () => {
  assert.equal(isForwardMove('Applied', 'Interview'), true);
  assert.equal(isForwardMove('Interview', 'Rejected'), true);
  assert.equal(isForwardMove('Offer', 'Interview'), false);
  assert.equal(isForwardMove('Hired', 'Responded'), false);
  assert.equal(isForwardMove('Rejected', 'Hired'), false, 'two terminal outcomes are not comparable');
  assert.equal(isForwardMove('Interview', 'Interview'), false);
});

test('reply-watch never proposes a move to an earlier lifecycle state', t => {
  const ws = workspace(t, [[1, 'Acme', 'Offer'], [2, 'Beta', 'Hired']]);
  writeFileSync(ws.candidates, JSON.stringify([
    invite('Acme'),
    { message_id: 'beta-chat', from: 'hr@beta.com', subject: 'Beta — Backend Engineer', body_snippet: 'The hiring manager would like to chat.' },
  ]));
  const before = readFileSync(ws.tracker, 'utf-8');

  const res = run(ws, 'y\n');
  assert.match(res.stdout, /Not proposed: #1 is Offer, and Interview would move it back/);
  assert.match(res.stdout, /Not proposed: #2 is Hired, and Responded would move it back/);
  assert.doesNotMatch(res.stdout, /Suggested status updates to apply/);
  assert.equal(readFileSync(ws.tracker, 'utf-8'), before);
});

test('a low-confidence match proposes nothing', t => {
  const ws = workspace(t, [[1, 'Acme', 'Applied']]);
  writeFileSync(ws.candidates, JSON.stringify([{
    message_id: 'gmail-chat',
    from: 'someone@gmail.com',
    subject: 'Acme',
    body_snippet: 'Our hiring manager would like to chat.',
  }]));

  const res = run(ws, 'y\n');
  assert.match(res.stdout, /Type: Responded/);
  assert.match(res.stdout, /Not proposed: medium-confidence match/);
  assert.doesNotMatch(res.stdout, /Suggested status updates to apply/);
});

test('each recommendation shows the sender and subject of its reply', t => {
  const ws = workspace(t, [[1, 'Acme', 'Applied']]);
  writeFileSync(ws.candidates, JSON.stringify([invite('Acme')]));

  const res = run(ws, 'n\n');
  assert.match(res.stdout,
    /#1 Acme \(Backend Engineer\): Applied → Interview\n {6}From: "hr@acme\.com" {2}Subject: "Acme — Backend Engineer"\n/);
});

test('a second run over the same mailbox proposes nothing new', t => {
  const ws = workspace(t, [[1, 'Acme', 'Applied'], [2, 'Beta', 'Applied']]);
  writeFileSync(ws.candidates, JSON.stringify([
    invite('Acme'),
    invite('Beta'),
    { message_id: 'alert', from: 'alerts@zhaopin.com', subject: 'Zhaopin job alert', body_snippet: '立即投递！' },
  ]));

  // Declining the batch leaves both replies for later review.
  const declined = run(ws, 'n\n');
  assert.match(declined.stdout, /Today: 3 application updates need review/);
  const deferred = run(ws, '');
  assert.match(deferred.stdout, /Today: 2 application updates need review/);
  assert.match(deferred.stdout, /#2 Beta \(Backend Engineer\): Applied → Interview/);

  // Accepting #1 alone resolves both: #2 was left out of an explicit selection.
  run(ws, '1\n');
  assert.match(readFileSync(ws.tracker, 'utf-8'), /\| 1 \|.+?\| Interview \|/);
  assert.match(readFileSync(ws.tracker, 'utf-8'), /\| 2 \|.+?\| Applied \|/);

  const rerun = run(ws, 'y\n');
  assert.match(rerun.stdout, /Today: 0 application updates need review/);
  assert.match(rerun.stdout, /Skipped 3 replies already reviewed in an earlier run/);
  assert.doesNotMatch(rerun.stdout, /Suggested status updates to apply/);
  assert.match(readFileSync(ws.tracker, 'utf-8'), /\| 2 \|.+?\| Applied \|/);
});

test('candidates without a message_id each keep their own match', t => {
  const ws = workspace(t, [[1, 'Acme', 'Applied']]);
  writeFileSync(ws.candidates, JSON.stringify([
    { from: 'hr@acme.com', subject: 'Acme — Backend Engineer', body_snippet: 'Thank you for applying. We received your application.' },
    { from: 'hr@acme.com', subject: 'Acme — Backend Engineer interview', body_snippet: 'We would like to invite you to interview.' },
  ]));

  const res = run(ws, 'n\n');
  assert.match(res.stdout, /Type: Auto-confirmation/);
  assert.match(res.stdout, /#1 Acme \(Backend Engineer\): Applied → Interview\n {6}From: "hr@acme\.com" {2}Subject: "Acme — Backend Engineer interview"\n/);
});

test('replies in a conflict stay for the next run', t => {
  const ws = workspace(t, [[1, 'Acme', 'Applied']]);
  writeFileSync(ws.candidates, JSON.stringify([
    invite('Acme'),
    { message_id: 'acme-no', from: 'hr@acme.com', subject: 'Acme — Backend Engineer', body_snippet: 'We have decided to move forward with other candidates.' },
  ]));

  const first = run(ws, '');
  assert.match(first.stderr, /#1: (Interview|Rejected) \(1 reply\) vs (Interview|Rejected) \(1 reply\) — no automatic update/);
  const second = run(ws, '');
  assert.match(second.stdout, /Today: 2 application updates need review/);
});

test('a reply reviewed against one tracker is still new to another in the same folder', t => {
  const ws = workspace(t, [[1, 'Acme', 'Applied']]);
  const other = join(ws.tmp, 'data', 'other.md');
  writeFileSync(other, readFileSync(ws.tracker, 'utf-8'));
  writeFileSync(ws.candidates, JSON.stringify([invite('Acme')]));

  run(ws, 'y\n');
  const res = run({ ...ws, tracker: other }, 'n\n');
  assert.match(res.stdout, /Today: 1 application updates need review/);
  assert.match(res.stdout, /#1 Acme \(Backend Engineer\): Applied → Interview/);
});

test('a backward reply still conflicts with a forward one for the same row', t => {
  const ws = workspace(t, [[1, 'Acme', 'Interview']]);
  writeFileSync(ws.candidates, JSON.stringify([
    { message_id: 'acme-chat', from: 'hr@acme.com', subject: 'Acme — Backend Engineer', body_snippet: 'The hiring manager would like to chat.' },
    { message_id: 'acme-no', from: 'hr@acme.com', subject: 'Acme — Backend Engineer', body_snippet: 'We have decided to move forward with other candidates.' },
  ]));

  const res = run(ws, 'y\n');
  assert.match(res.stderr, /#1: Responded \(1 reply\) vs Rejected \(1 reply\) — no automatic update/);
  assert.match(readFileSync(ws.tracker, 'utf-8'), /\| 1 \|.+?\| Interview \|/);
});

test('adding a received date makes a reviewed reply new again', t => {
  const ws = workspace(t, [[1, 'Acme', 'Applied']]);
  const reply = { message_id: 'acme-ack', from: 'hr@acme.com', subject: 'Acme', body_snippet: 'Thank you for applying.' };
  writeFileSync(ws.candidates, JSON.stringify([reply]));
  run(ws);
  assert.match(run(ws).stdout, /Today: 0 application updates need review/);

  writeFileSync(ws.candidates, JSON.stringify([{ ...reply, received_at: '2026-06-10' }]));
  assert.match(run(ws).stdout, /Today: 1 application updates need review/);
});
