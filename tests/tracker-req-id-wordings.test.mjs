// tests/tracker-req-id-wordings.test.mjs: a requisition label spelled out with
// "ID", "Number" or "No." (`Req ID: 1311`) is read like `Req 1311`.
//
// `Job ID 1311` was read and `Req ID 1311` was not, so two openings with one
// title at one company had no id to tell them apart: merge-tracker.mjs updated
// the first opening's row with the second one's evaluation, and
// dedup-tracker.mjs deleted one of the two.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NODE, ROOT, isolatedBatchStatePath, rmSync } from './helpers.mjs';
import { extractReqNumber } from '../tracker-parse.mjs';
import { parseAppliedDate } from '../followup-cadence.mjs';

const cases = (title, rows) => test(title, () => {
  for (const [notes, want] of rows) assert.equal(extractReqNumber(notes), want, JSON.stringify(notes));
});

cases('a label followed by ID, Number or No. is read', [
  ['Requisition ID: 1311', '1311'],
  ['Req ID 1311', '1311'],
  ['Req ID: STORE001234', 'STORE001234'],
  ['Job Requisition ID: R-1311', 'R-1311'],
  ['Requisition ID # 4521', '4521'],
  ['Reference ID: 1311', '1311'],
  ['Requisition Number: 1311', '1311'],
  ['Job Number 1311', '1311'],
  ['Req No. 1311', '1311'],
  ['Req No: 1311', '1311'],
  ['Posting No #1311', '1311'],
  ['Req ID gh_jid 1234567', '1234567'],
]);

cases('ordinary text after a label is still not an id', [
  // "no" the word, not the abbreviation.
  ['Posting: no H1B sponsorship', null],
  ['Job: no 401k match', null],
  ['job no 3rd-party agencies', null],
  ['Remote job: no. 3 days on site', null],
  ['req no longer open, closed 2026-10-01', null],
  // "number" and "id" with no id behind them.
  ['a number of job openings, 12 in total', null],
  ['job: number 1 choice', null],
  ['Req ID not listed, applied 2026-10-01', null],
  ['Req ID: N/A, salary 120000', null],
  ['requisition identified 2026-10-01', null],
]);

cases('an id that was already read is read the same way', [
  // An id that starts with a label of its own matches its bare spelling.
  ['JR25919', '25919'],
  ['Req ID: JR25919', '25919'],
  ['REQ-2026-32061', '2026-32061'],
  ['Requisition ID: REQ-2026-32061', '2026-32061'],
  // "ID" and "NO" at the start of the id itself belong to the id.
  ['Req ID-1311', 'ID-1311'],
  ['Req IDX100', 'IDX100'],
  ['Req NO-2026-14', 'NO-2026-14'],
]);

// followup-cadence.mjs keeps its own copy of the label list: a `#NNN` behind a
// label is this row's requisition, not a pointer at tracker row NNN.
test('followup-cadence keeps the applied date behind the same labels', () => {
  for (const label of ['Req ID', 'Requisition ID:', 'Job Requisition ID', 'Requisition Number', 'Req No', 'Job ID', 'Posting ID']) {
    assert.equal(parseAppliedDate(`${label} #1311 - applied 2026-08-06`), '2026-08-06', label);
  }
  assert.equal(parseAppliedDate('Sibling #1311 - applied 2026-08-06'), null, 'an unlabelled #N is still a row pointer');
});

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|---|---|---|---|---|---|---|---|';
const row = (num, status, score, notes) =>
  `| ${num} | 2026-11-0${num} | Acme | Data Analyst | ${score}/5 | ${status} | ❌ | [${num}](reports/00${num}-acme.md) | ${notes} |`;

// Runs a real tracker script on a scratch workspace and returns the data rows.
function runTracker(t, script, rows, addition) {
  const base = mkdtempSync(join(tmpdir(), 'req-id-wordings-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const additions = join(base, 'additions');
  for (const dir of [additions, join(base, 'reports')]) mkdirSync(dir);
  for (const num of [1, 2]) writeFileSync(join(base, 'reports', `00${num}-acme.md`), '# Acme\n');
  const tracker = join(base, 'applications.md');
  writeFileSync(tracker, ['# Applications Tracker', '', HEADER, SEP, ...rows, ''].join('\n'));
  if (addition) {
    writeFileSync(join(additions, '2-acme.tsv'), [
      ['num', 'date', 'company', 'role', 'status', 'score', 'pdf', 'report', 'notes'].join('\t'),
      ['2', '2026-11-02', 'Acme', 'Data Analyst', 'Evaluated', '4.5/5', '❌', '[2](reports/002-acme.md)', addition].join('\t'),
      '',
    ].join('\n'));
  }
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: base,
    CAREER_OPS_TRACKER: tracker,
    CAREER_OPS_ADDITIONS: additions,
    CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(additions),
  };
  delete env.CAREER_OPS_DATA_DIR;
  delete env.CAREER_OPS_CODE_ROOT;
  execFileSync(NODE, [join(ROOT, script)], { encoding: 'utf-8', env });
  return readFileSync(tracker, 'utf-8').split('\n').filter((line) => /^\|\s*\d+\s*\|/.test(line));
}

test('merge-tracker adds a second opening instead of updating the Applied row', (t) => {
  const rows = runTracker(t, 'merge-tracker.mjs', [row(1, 'Applied', '4.2', 'Req ID: 1311')], 'Req ID: 1312');
  assert.equal(rows.length, 2, rows.join('\n'));
  const applied = rows.find((line) => line.includes('| Applied |'));
  assert.ok(applied?.includes('4.2/5') && applied.includes('001-acme.md') && !applied.includes('1312'), applied);
});

test('merge-tracker still updates the row when the requisition is the same', (t) => {
  const rows = runTracker(t, 'merge-tracker.mjs', [row(1, 'Evaluated', '4.2', 'Req 1311')], 'Requisition ID: 1311');
  assert.equal(rows.length, 1, rows.join('\n'));
  assert.ok(rows[0].includes('4.5/5'), rows[0]);
});

test('dedup-tracker keeps two openings and still merges one listed twice', (t) => {
  const two = runTracker(t, 'dedup-tracker.mjs', [row(1, 'Evaluated', '4.2', 'Requisition ID: 1311'), row(2, 'Evaluated', '4.5', 'Requisition ID: 1312')]);
  assert.equal(two.length, 2, two.join('\n'));
  const one = runTracker(t, 'dedup-tracker.mjs', [row(1, 'Evaluated', '4.2', 'Requisition ID: 1311'), row(2, 'Evaluated', '4.5', 'Req 1311')]);
  assert.equal(one.length, 1, one.join('\n'));
});
