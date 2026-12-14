// tests/followup-cadence-crlf-bullets.test.mjs: a follow-ups.md saved with
// CRLF line endings must count its `- YYYY-MM-DD · #N Company — note` bullets
// the same as an LF file. parseFollowups() split on '\n' only, so every bullet
// line kept a trailing \r, BULLET_RE stopped matching, and the follow-ups
// vanished from the cadence, the tracker count and followup-seed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFollowups, analyzeFromContent } from '../followup-cadence.mjs';

const BULLETS = [
  '# Follow-up History',
  '',
  '- 2026-01-09 · #9 Acme — pinged the recruiter',
  '- 2026-01-16 · #9 Acme',
];

const TRACKER = [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 9 | 2026-01-02 | Acme | Platform Engineer | 4.0/5 | Applied | ❌ | [40](reports/040-acme.md) |  |',
  '',
].join('\n');

test('CRLF bullets parse the same as LF bullets', () => {
  const lf = parseFollowups(BULLETS.join('\n'));
  const crlf = parseFollowups(BULLETS.join('\r\n'));
  assert.equal(lf.length, 2);
  assert.deepEqual(crlf, lf);
  assert.equal(crlf[0].notes, 'pinged the recruiter');
});

test('CRLF table rows keep a clean last cell', () => {
  const rows = [
    '| # | App | Date | Company | Role | Channel | Contact | Notes |',
    '|---|-----|------|---------|------|---------|---------|-------|',
    '| 1 | 9 | 2026-01-09 | Acme | Platform Engineer | Email | Jo | sent |',
  ];
  assert.deepEqual(parseFollowups(rows.join('\r\n')), parseFollowups(rows.join('\n')));
});

test('the cadence counts CRLF bullet follow-ups', () => {
  const entry = (eol) => analyzeFromContent(TRACKER, BULLETS.join(eol)).entries.find((e) => e.num === 9);
  const lf = entry('\n');
  const crlf = entry('\r\n');
  assert.equal(lf.followupCount, 2);
  assert.equal(crlf.followupCount, 2);
  assert.equal(crlf.urgency, lf.urgency);
  assert.equal(crlf.nextFollowupDate, lf.nextFollowupDate);
});
