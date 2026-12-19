// tests/tracker-req-id-date-count.test.mjs — a date or a count written after
// `posting`, `job`, `ref` or `req` is not a requisition id (#9504).
//
// merge-tracker.mjs and dedup-tracker.mjs treat two rows with different ids as
// two openings (#1524), so `Posting 2026-11-30 on LinkedIn` and `Posting
// 2026-12-10 re-listed` for one company and role became two rows. The comment
// above REQ_NUMBER_RE already said a date must not be read as an id; the plain
// spelling `job 2026-10-01` was not covered, because an id may be a calendar
// date or a lone count.
import { pass, fail } from './helpers.mjs';
import { extractReqNumber } from '../tracker-parse.mjs';

console.log('\ntracker-parse — a date or a count after a label is not a req id (#9504)');

// The issue's table.
for (const [notes, want, label] of [
  ['Posting 2026-11-30 on LinkedIn', null, 'date after Posting'],
  ['job 2026-12-01 re-listed', null, 'date after job'],
  ['Posting 3 days old', null, 'count of days'],
  ['Reference 3 contacts', null, 'count of contacts'],
  ['Req 2 interviews left', null, 'count of interviews'],
  ['job 2 of 3 at this company', null, 'count before "of"'],
  ['Posting 10 days old', null, 'double-digit count of days'],
  ['req 6 months old', null, 'count of months'],
  ['Posting 3-days old', null, 'hyphenated count of days'],
  ['Req 2-interviews in', null, 'hyphenated count of interviews'],
]) {
  const got = extractReqNumber(notes);
  if (got === want) pass(`${label}: ${JSON.stringify(notes)} → ${want}`);
  else fail(`${label}: ${JSON.stringify(notes)} — expected ${want}, got ${got}`);
}

// The next match wins: the count is skipped, the real id is kept.
for (const [notes, want, label] of [
  ['Posting 3 days old, req JR-10423', 'JR-10423', 'count skipped, later req id read'],
  ['Posting 2026-11-30 on LinkedIn, job 202606-116491', '202606-116491', 'date skipped, later job id read'],
  ['job 2 of 3 at this company, Req #1311', '1311', 'count skipped, later Req # read'],
]) {
  const got = extractReqNumber(notes);
  if (got === want) pass(`${label}: ${JSON.stringify(notes)} → ${want}`);
  else fail(`${label}: ${JSON.stringify(notes)} — expected ${want}, got ${got}`);
}

// The ids the tracker already reads keep reading the same way.
for (const [notes, want] of [
  ['Job 202606-116491', '202606-116491'],
  ['REQ-2026-32061', '2026-32061'],
  ['Job ID 65136', '65136'],
  ['Req #1311', '1311'],
  ['Req 1311, applied 2026-10-01', '1311'],
  ['Posting ID 5340', '5340'],
  ['Job 3M', '3M'],
]) {
  const got = extractReqNumber(notes);
  if (got === want) pass(`unchanged: ${JSON.stringify(notes)} → ${want}`);
  else fail(`unchanged: ${JSON.stringify(notes)} — expected ${want}, got ${got}`);
}
