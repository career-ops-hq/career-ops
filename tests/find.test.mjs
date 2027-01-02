// find.mjs: one lookup from a report number, tracker number or company/role
// fragment to the application's row, report and PDF (#1431).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findMatches, parsePdfIndex, parseTrackerRows } from '../find.mjs';

// Row 3 carries report 12 and another row is numbered 12: the two counters
// diverge in real trackers, which is why the lookup exists.
const rows = parseTrackerRows([
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 3 | 2026-06-01 | Acme Labs | Platform Engineer | 4.2/5 | **Applied** (2026-06-02) | ✅ | [12](reports/012-acme-labs-2026-06-01.md) | strong fit |',
  '| 12 | 2026-06-10 | Globex | Data Engineer | 3.8/5 | Evaluated | ❌ | [15](reports/015-globex-2026-06-10.md) | — |',
].join('\n'));
const pdfIndex = parsePdfIndex([
  '# report\tpdf\thtml\tformat\tdate — written by generate-pdf.mjs, do not edit',
  '012\toutput/cv-acme-labs.pdf\toutput/cv-acme-labs.html\tats\t2026-06-01',
  '',
].join('\n'));
const companies = (query) => findMatches(rows, query, pdfIndex).map((match) => match.company);

test('a tracker number resolves to the row, its report and its PDF', () => {
  assert.deepEqual(findMatches(rows, '3', pdfIndex), [{
    trackerNum: 3,
    date: '2026-06-01',
    company: 'Acme Labs',
    role: 'Platform Engineer',
    score: '4.2/5',
    status: 'Applied',
    reportNum: '12',
    reportPath: 'reports/012-acme-labs-2026-06-01.md',
    pdfPath: 'output/cv-acme-labs.pdf',
  }]);
});

test('a number that is one row\'s report and another row\'s number returns both', () => {
  assert.deepEqual(companies('12'), ['Acme Labs', 'Globex']);
  assert.deepEqual(companies('012'), ['Acme Labs', 'Globex'], 'zero padding does not matter');
});

test('text matches a company fragment in any case, or a role phrase', () => {
  assert.deepEqual(companies('acme'), ['Acme Labs']);
  assert.deepEqual(companies('remote data engineer'), ['Globex'], '"remote" is not part of the role');
  assert.deepEqual(companies('no-such-company'), []);
});

test('a row whose report has no PDF says so', () => {
  assert.equal(findMatches(rows, 'Globex', pdfIndex)[0].pdfPath, null);
});
