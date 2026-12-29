// tests/scan-dedup-expired-release.test.mjs — a company+role key seeded by an
// `added` scan-history row is released once a later `skipped_expired` row
// records the same URL (#9084).
//
// Live shape: Acme posts "Staff Platform Engineer", a scan adds it, the posting
// closes and a later scan records the URL as skipped_expired. Acme then opens a
// new requisition with the same title at a new URL and no requisition id. The
// `added` row kept seeding the key, so the new req was dropped as a duplicate
// on every scan.
import { pass, fail } from './helpers.mjs';
import {
  collectSeenCompanyRoles,
  companyRoleDedupKey,
  matchesSeenCompanyRole,
} from '../scan.mjs';

console.log('\nscan.mjs — company+role key released after the posting expires (#9084)');

const HEADER = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation';
const OLD_URL = 'https://boards.greenhouse.io/acme/jobs/111';
const OTHER_URL = 'https://boards.greenhouse.io/acme/jobs/222';
const row = (url, date, status) => `${url}\t${date}\tgreenhouse\tStaff Platform Engineer\tAcme\t${status}\tRemote`;
const history = (...rows) => `${[HEADER, ...rows].join('\n')}\n`;

const key = companyRoleDedupKey('Acme', 'Staff Platform Engineer');
// A new requisition at a new URL that names no requisition id.
const isDuplicate = (scanHistoryText) => {
  const requisitions = new Map();
  const seen = collectSeenCompanyRoles({ scanHistoryText }, {}, undefined, { requisitionsByBase: requisitions });
  return matchesSeenCompanyRole({ key, baseKey: key, seen, requisitions, locatedRequisitions: new Map() }, []);
};

function check(cond, msg) {
  if (cond) pass(msg); else fail(msg);
}

check(isDuplicate(history(row(OLD_URL, '2026-10-01', 'added'))) === true,
  'a live added posting still blocks a same-title req at another URL');

check(isDuplicate(history(
  row(OLD_URL, '2026-10-01', 'added'),
  row(OLD_URL, '2026-11-01', 'skipped_expired'),
)) === false,
  'added → expired: a new req with the same title is admitted');

check(isDuplicate(history(
  row(OLD_URL, '2026-10-01', 'added'),
  row(OLD_URL, '2026-11-01', 'skipped_expired'),
  row(OLD_URL, '2026-12-01', 'added'),
)) === true,
  'added → expired → relisted at the same URL: the key is seeded again');

check(isDuplicate(history(
  row(OLD_URL, '2026-10-01', 'added'),
  row(OTHER_URL, '2026-11-01', 'skipped_expired'),
)) === true,
  'an expired row for another URL does not release a live posting\'s key');

check(isDuplicate(history(
  row(OLD_URL, '2026-10-01', 'added'),
  row(OTHER_URL, '2026-10-15', 'added'),
  row(OLD_URL, '2026-11-01', 'skipped_expired'),
)) === true,
  'one expired posting does not release a key a second live posting still holds');

check(isDuplicate(history(
  row(OLD_URL, '2026-11-01', 'skipped_expired'),
  row(OLD_URL, '2026-12-01', 'added'),
)) === true,
  'an expired row earlier than the added row releases nothing');

check(isDuplicate(history(
  row(`${OLD_URL}?utm_source=x`, '2026-10-01', 'added'),
  row(OLD_URL, '2026-11-01', 'skipped_expired'),
)) === false,
  'the expired row matches the added row through URL normalization');
