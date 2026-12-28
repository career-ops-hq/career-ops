// tests/tracker-req-id-not-date-or-count.test.mjs: a date or a count behind a
// requisition label is not a requisition id.
//
// "Posting 2026-11-30 on LinkedIn" read 2026-11-30 as the posting's id, and
// "Posting 3 days old" read 3. Two rows for one opening, noted on two days,
// then carried two different ids: merge-tracker.mjs appended the re-evaluation
// as a second row instead of updating the first, and dedup-tracker.mjs kept
// both. tracker-parse.mjs already says a date must not be read as an id
// (`job posted_at 2026-10-01`); this covers the plain spelling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NODE, ROOT, isolatedBatchStatePath, rmSync } from './helpers.mjs';
import { extractReqNumber } from '../tracker-parse.mjs';

const cases = (title, rows) => test(title, () => {
  for (const [notes, want] of rows) assert.equal(extractReqNumber(notes), want, JSON.stringify(notes));
});

cases('a calendar date behind a label is not an id', [
  ['Posting 2026-11-30 on LinkedIn', null],
  ['job 2026-12-01 re-listed', null],
  ['Ref: 2026-10-01 call with recruiter', null],
]);

cases('a count behind a label is not an id', [
  ['Posting 3 days old', null],
  ['Reference 3 contacts', null],
  ['Req 2 interviews left', null],
  ['job 2 of 3 at this company', null],
  ['Posting 1 week old', null],
  ['Req 1311 days', null],
  ['Posting 3-days old', null],
  ['Req 2-interviews left', null],
  ['job 2-of-3 at this company', null],
]);

cases('an id later in the same note is still read', [
  ['Posting 3 days old, req JR-10423', 'JR-10423'],
  ['Posting 3-days old, req JR-10423', 'JR-10423'],
  ['Posting 2026-11-30, Job ID 65136', '65136'],
]);

cases('ids that look like dates or counts but are not stay ids', [
  ['Job 202606-116491', '202606-116491'],
  ['REQ-2026-32061', '2026-32061'],
  ['Job ID 65136', '65136'],
  ['Req #1311', '1311'],
  ['Req 1311, applied 2026-10-01', '1311'],
  ['Posting ID 5340', '5340'],
  ['Req 10423-A', '10423-A'],
  ['Req 123-DAYS-456', '123-DAYS-456'],
]);

// A count noun after an explicit id label (`Job ID`, `Req No.`, `Req #`) or an
// id that carries its own prefix (`JR`, `R_`) is just the next word: the label
// already says the number is an id, so only a bare label (`Posting 3 days old`)
// is read as a count.
cases('a count noun after an explicit id label keeps the id', [
  ['R_1494379 interviews scheduled', '1494379'],
  ['Job ID 65136 of the Berlin team', '65136'],
  ['Req ID: 1312 contacts: recruiter', '1312'],
  ['Requisition Number 1311 days to close', '1311'],
  ['Req No. 1311 rounds done', '1311'],
  ['ReqNo. 1311 interviews', '1311'],
  ['ReqNo: 1311 interviews', '1311'],
  ['Req #1311 interviews', '1311'],
  ['JR25919 weeks open', '25919'],
  ['Req ID: REQ-1311 of the Berlin team', '1311'],
  ['Req No. JOB-1311 of the Berlin team', '1311'],
]);

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|---|---|---|---|---|---|---|---|';
const row = (num, status, score, notes) =>
  `| ${num} | 2026-11-0${num} | Acme | Data Analyst | ${score}/5 | ${status} | ❌ | [${num}](reports/00${num}-acme.md) | ${notes} |`;

function runTracker(t, script, rows, addition) {
  const base = mkdtempSync(join(tmpdir(), 'req-id-not-date-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const additions = join(base, 'additions');
  for (const dir of [additions, join(base, 'reports')]) mkdirSync(dir);
  for (const num of [1, 2]) writeFileSync(join(base, 'reports', `00${num}-acme.md`), '# Acme\n');
  const tracker = join(base, 'applications.md');
  writeFileSync(tracker, ['# Applications Tracker', '', HEADER, SEP, ...rows, ''].join('\n'));
  if (addition) {
    writeFileSync(join(additions, '2-acme.tsv'), [
      ['num', 'date', 'company', 'role', 'status', 'score', 'pdf', 'report', 'notes'].join('\t'),
      ['2', '2026-11-02', 'Acme', 'Data Analyst', 'Evaluated', '4.5/5', '❌', '—', addition].join('\t'),
      '',
    ].join('\n'));
  }
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: base,
    CAREER_OPS_TRACKER: tracker,
    CAREER_OPS_ADDITIONS: additions,
    CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(additions),
    // dedup-tracker redirects follow-up history when it removes a row: keep
    // that history, its lock and the tracker index in this temp folder.
    CAREER_OPS_FOLLOWUPS: join(base, 'follow-ups.md'),
    CAREER_OPS_FOLLOWUPS_LOCK: join(base, 'follow-ups.lock'),
    CAREER_OPS_TRACKER_DB: join(base, 'tracker.db'),
  };
  delete env.CAREER_OPS_DATA_DIR;
  delete env.CAREER_OPS_CODE_ROOT;
  delete env.CAREER_OPS_PROFILE;
  execFileSync(NODE, [join(ROOT, script)], { encoding: 'utf-8', env });
  return readFileSync(tracker, 'utf-8').split('\n').filter((line) => /^\|\s*\d+\s*\|/.test(line));
}

test('merge-tracker updates the row when both notes only date the posting', (t) => {
  const rows = runTracker(t, 'merge-tracker.mjs', [row(1, 'Evaluated', '4.2', 'Posting 2026-11-30 on LinkedIn')], 'Posting 2026-12-10 re-listed');
  assert.equal(rows.length, 1, rows.join('\n'));
  assert.ok(rows[0].includes('4.5/5'), rows[0]);
});

test('dedup-tracker merges one opening noted on two days', (t) => {
  const rows = runTracker(t, 'dedup-tracker.mjs', [row(1, 'Evaluated', '4.2', 'Posting 3 days old'), row(2, 'Evaluated', '4.5', 'Posting 10 days old')]);
  assert.equal(rows.length, 1, rows.join('\n'));
});

test('merge-tracker keeps two openings apart when an explicit id is followed by a count noun', (t) => {
  const rows = runTracker(t, 'merge-tracker.mjs', [row(1, 'Evaluated', '4.2', 'Req ID: 1311')], 'Req ID: 1312 contacts: recruiter');
  assert.equal(rows.length, 2, rows.join('\n'));
});
