// tests/hired-share-time-to-hire.test.mjs — time to hire ends on the day of the
// offer, not the day the posting was evaluated.
//
// The tracker's Date column is the evaluation date. hired-share.mjs measured
// from the first scan to that date, so a posting evaluated in week 1 and won in
// week 13 was drafted for the Hired Wall as "1 weeks". The Hired Wall form asks
// for the "Time from first scan to offer", and status-log.tsv, which
// set-status.mjs and outcome.mjs write, has the day the row moved to Offer.
//
// Run: node --test tests/hired-share-time-to-hire.test.mjs

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { offerDateFromStatusLog } from '../hired-share.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const tmp = mkdtempSync(join(tmpdir(), 'career-ops-time-to-hire-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

let roots = 0;
// Row #4 carries report 12, so reading the log by report number finds nothing.
function timeToHire({ log = null, logDir = false, shared = false, evaluated = '2026-06-08', extra = [] } = {}) {
  const root = join(tmp, `root-${roots++}`);
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    `| 4 | ${evaluated} | Acme | Backend Engineer | 4.2/5 | Hired | ❌ | [12](../reports/012-acme.md) | |`,
    // A second row with the same tracker number, which the log cannot tell apart.
    ...(shared ? ['| 4 | 2026-06-09 | Globex | Data Engineer | 3.9/5 | Evaluated | ❌ | [13](../reports/013-globex.md) | |'] : []),
    '',
  ].join('\n'));
  writeFileSync(join(root, 'data', 'scan-history.tsv'), 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n'
    + 'https://jobs.example.com/1\t2026-06-01\tgreenhouse\tBackend Engineer\tAcme\tadded\n');
  if (log) writeFileSync(join(root, 'data', 'status-log.tsv'), log.map((r) => `${r.join('\t')}\n`).join(''));
  // A folder where the log should be: present, but not readable as a file.
  if (logDir) mkdirSync(join(root, 'data', 'status-log.tsv'));
  const result = spawnSync(process.execPath, [join(ROOT, 'hired-share.mjs'), '--report', '12', '--dry-run', ...extra], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 60_000,
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '', CAREER_OPS_SCAN_HISTORY: '' },
  });
  assert.equal(result.status, 0, describeSpawn(result));
  return result.stdout.match(/"timeToHire": "([^"]*)"/)?.[1];
}

const LOG = [
  ['4', '2026-06-10', 'Evaluated', 'Applied', 'set-status', ''],
  ['4', '2026-08-20', 'Applied', 'Offer', 'set-status', ''],
  ['4', '2026-08-31', 'Offer', 'Hired', 'set-status', ''],
];
const NO_OFFER = [
  ['4', '2026-06-10', 'Evaluated', 'Applied', 'set-status', ''],
  ['4', '2026-08-31', 'Applied', 'Hired', 'set-status', ''],
];
const text = (rows) => rows.map((r) => r.join('\t')).join('\n');

test('the weeks run to the day the row moved to Offer', () => {
  assert.equal(timeToHire({ log: LOG }), '11 weeks');
});

test('without a dated Offer move, the tracker date is used as before', () => {
  // The form asks for the offer, so the day of the hire does not stand in for it.
  assert.equal(timeToHire({ evaluated: '2026-07-13', log: NO_OFFER }), '6 weeks');
});

test('a tracker number two rows share leaves the tracker date', () => {
  assert.equal(timeToHire({ evaluated: '2026-07-13', log: LOG, shared: true }), '6 weeks');
});

test('without a log, or with none for this row, the tracker date is used', () => {
  assert.equal(timeToHire({ evaluated: '2026-07-13' }), '6 weeks');
  assert.equal(timeToHire({ evaluated: '2026-07-13', log: [['9', '2026-08-31', 'Offer', 'Hired', 'set-status', '']] }), '6 weeks');
});

test('one week is singular', () => {
  assert.equal(timeToHire(), '1 week');
});

test('--weeks still wins', () => {
  assert.equal(timeToHire({ log: LOG, extra: ['--weeks', '6'] }), '6 weeks');
});

test('a corrected date replaces the logged one, and a retracted hire has none', () => {
  assert.equal(offerDateFromStatusLog(text([...LOG, ['4', '2026-08-18', 'Applied', 'Offer', 'correction', '']]), 4), '2026-08-18');
  assert.equal(offerDateFromStatusLog(text([...LOG, ['4', '2026-09-01', 'Hired', '-', 'correction', '']]), 4), null);
});

test('a reconstructed Offer is not trusted, and a reconstructed hire still counts as the hire', () => {
  assert.equal(offerDateFromStatusLog(text([['4', '2026-08-20', 'Applied', 'Offer', 'backfill', ''], LOG[2]]), 4), null);
  assert.equal(offerDateFromStatusLog(text([LOG[1], ['4', '2026-08-31', 'Offer', 'Hired', 'backfill', '']]), 4), '2026-08-20');
});

test('a hire restored with an earlier date is still the current hire', () => {
  // Hired, then Interview by mistake, then Hired again with --on 2026-08-31.
  assert.equal(offerDateFromStatusLog(text([
    ...LOG,
    ['4', '2026-09-02', 'Hired', 'Interview', 'set-status', ''],
    ['4', '2026-08-31', 'Interview', 'Hired', 'set-status', ''],
  ]), 4), '2026-08-20');
});

test('a status log that cannot be read leaves the tracker date', () => {
  assert.equal(timeToHire({ evaluated: '2026-07-13', logDir: true }), '6 weeks');
});

test('a row that is no longer Hired has no offer date', () => {
  assert.equal(offerDateFromStatusLog(text([...LOG, ['4', '2026-09-02', 'Hired', 'Interview', 'set-status', '']]), 4), null);
});

test('an offer that closed before the hire is not the one that led to it', () => {
  const reopened = [
    ['4', '2026-08-01', 'Interview', 'Offer', 'set-status', ''],
    ['4', '2026-08-05', 'Offer', 'Discarded', 'set-status', ''],
    ['4', '2026-08-20', 'Discarded', 'Interview', 'set-status', ''],
    ['4', '2026-09-10', 'Interview', 'Hired', 'set-status', ''],
  ];
  assert.equal(offerDateFromStatusLog(text(reopened), 4), null);
  assert.equal(offerDateFromStatusLog(text([
    ...reopened.slice(0, 3),
    ['4', '2026-09-01', 'Interview', 'Offer', 'set-status', ''],
    ['4', '2026-09-10', 'Offer', 'Hired', 'set-status', ''],
  ]), 4), '2026-09-01');
});

test('an offer and a closure on the same day go by log order', () => {
  const hired = ['4', '2026-08-31', 'Offer', 'Hired', 'set-status', ''];
  // Closed, reopened and offered again the same day: the new offer led to the hire.
  assert.equal(offerDateFromStatusLog(text([
    ['4', '2026-08-01', 'Interview', 'Offer', 'set-status', ''],
    ['4', '2026-08-20', 'Offer', 'Discarded', 'set-status', ''],
    ['4', '2026-08-20', 'Discarded', 'Offer', 'set-status', ''],
    hired,
  ]), 4), '2026-08-20');
  // Offered and closed the same day, then hired after a new interview: no offer.
  assert.equal(offerDateFromStatusLog(text([
    ['4', '2026-08-20', 'Interview', 'Offer', 'set-status', ''],
    ['4', '2026-08-20', 'Offer', 'Discarded', 'set-status', ''],
    ['4', '2026-08-25', 'Discarded', 'Interview', 'set-status', ''],
    ['4', '2026-08-31', 'Interview', 'Hired', 'set-status', ''],
  ]), 4), null);
});

test('a move missing from the log between the offer and the hire leaves no offer date', () => {
  // The tracker went to Discarded, but that move never reached the log.
  assert.equal(offerDateFromStatusLog(text([
    ['4', '2026-08-01', 'Interview', 'Offer', 'set-status', ''],
    ['4', '2026-08-20', 'Discarded', 'Interview', 'set-status', ''],
    ['4', '2026-08-31', 'Interview', 'Hired', 'set-status', ''],
  ]), 4), null);
});

test('an offer on the day of the first scan leaves the tracker date', () => {
  const log = [['4', '2026-06-01', 'Applied', 'Offer', 'set-status', ''], ['4', '2026-08-31', 'Offer', 'Hired', 'set-status', '']];
  assert.equal(timeToHire({ log, evaluated: '2026-07-13' }), '6 weeks');
});

test('a closure recorded with an earlier date still closes the offer before it', () => {
  // Offer on 08-20, then Discarded with --on 2026-08-01, reopened and hired.
  assert.equal(offerDateFromStatusLog(text([
    ['4', '2026-08-20', 'Interview', 'Offer', 'set-status', ''],
    ['4', '2026-08-01', 'Offer', 'Discarded', 'set-status', ''],
    ['4', '2026-08-25', 'Discarded', 'Interview', 'set-status', ''],
    ['4', '2026-08-31', 'Interview', 'Hired', 'set-status', ''],
  ]), 4), null);
});
