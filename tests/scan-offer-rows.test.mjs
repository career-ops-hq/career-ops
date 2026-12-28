// tests/scan-offer-rows.test.mjs — the two lines the scanner writes for an offer:
// the pipeline.md checkbox row and the scan-history.tsv row. Text from a job board
// must not add a row, a column or a spreadsheet formula to either. URL safety:
// tests/pipeline-url-safety.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SCAN_HISTORY_COLUMNS, parseScanHistoryLine } from '../lib/scan-history-columns.mjs';
import { formatPipelineOffer, formatScanHistoryRow } from '../scan.mjs';

const HOSTILE = {
  url: 'https://jobs.example.com/123|evil\nhttps://evil.example/later',
  source: 'local-parser',
  title: 'Senior Engineer | Growth\n- [ ] https://evil.example/job | EvilCorp | Injected',
  company: '=ACME\\Corp\t| R&D',
  location: '@Remote\nEU',
  requisitionId: '=R1\tDROP\nx',
  language: '@en\n-GB',
};

test('board text cannot add a row or a column to pipeline.md', () => {
  assert.equal(formatPipelineOffer(HOSTILE), [
    '- [ ] https://jobs.example.com/123%7Cevil',
    '=ACME\\\\Corp / R&D',
    'Senior Engineer / Growth - \\[ \\] https://evil.example/job / EvilCorp / Injected',
    '@Remote EU',
  ].join(' | '));
});

test('board text cannot add a row, a column or a formula to scan-history.tsv', () => {
  const row = formatScanHistoryRow(HOSTILE, '2026-06-18');
  assert.doesNotMatch(row, /[\r\n]/);
  const cells = row.split('\t');
  assert.equal(cells.length, SCAN_HISTORY_COLUMNS.length);

  // A cell that starts like a formula is stored behind a quote...
  const stored = Object.fromEntries(SCAN_HISTORY_COLUMNS.map((name, i) => [name, cells[i]]));
  assert.equal(stored.company, "'=ACME\\Corp | R&D");
  assert.equal(stored.location, "'@Remote EU");
  assert.equal(stored.requisition_id, "'=R1 DROP x");
  assert.equal(stored.language, "'@en -GB");

  // ...and the reader gives the text back without it.
  const read = parseScanHistoryLine(row);
  assert.equal(read.company, '=ACME\\Corp | R&D');
  assert.equal(read.location, '@Remote EU');
  assert.equal(read.requisition_id, '=R1 DROP x');
  assert.equal(read.language, '@en -GB');
  assert.equal(read.url, 'https://jobs.example.com/123|evil');
  assert.match(read.title, /- \[ \] https:\/\/evil\.example\/job/);
  for (const column of ['posted_at', 'trust_score', 'trust_flags', 'listing_key']) assert.equal(read[column], '', column);
});

const OFFER = {
  url: 'https://jobs.example.com/77', source: 'lever-api', title: 'SRE', company: 'Acme', location: 'Remote (US)', description: '',
};
const ROW = '- [ ] https://jobs.example.com/77 | Acme | SRE | Remote (US)';
const POSTED = Date.parse('2026-06-18T00:00:00Z');
const history = (extra) => parseScanHistoryLine(formatScanHistoryRow({ ...OFFER, ...extra }, '2026-07-09'));

test('a posting date goes into both rows, and a missing or invalid one into neither', () => {
  assert.equal(formatPipelineOffer({ ...OFFER, postedAt: POSTED }), `${ROW} | posted: 2026-06-18`);
  assert.equal(history({ postedAt: POSTED }).posted_at, '2026-06-18');
  for (const postedAt of [undefined, -1, Number.NaN]) {
    assert.equal(formatPipelineOffer({ ...OFFER, postedAt }), ROW, String(postedAt));
    assert.equal(history({ postedAt }).posted_at, '', String(postedAt));
  }
});

test('a trust score is written only when the scanner flagged the posting (#1743)', () => {
  const flagged = { trustScore: 60, trustFlags: ['missing_apply_url', 'suspicious_domain'] };
  assert.equal(formatPipelineOffer({ ...OFFER, ...flagged }), `${ROW} | trust: 60 missing_apply_url,suspicious_domain`);
  assert.equal(formatPipelineOffer({ ...OFFER, trustScore: 80, trustFlags: [] }), `${ROW} | trust: 80`);
  assert.equal(history(flagged).trust_score, '60');
  assert.equal(history(flagged).trust_flags, 'missing_apply_url,suspicious_domain');

  for (const clean of [{ trustScore: 100, trustFlags: [] }, {}]) {
    assert.equal(formatPipelineOffer({ ...OFFER, ...clean }), ROW);
    assert.equal(history(clean).trust_score, '');
    assert.equal(history(clean).trust_flags, '');
  }
});

test('a scan-history row keeps the company as written and adds its normalized name', () => {
  const read = history({ company: 'Acme, Inc.' });
  assert.equal(read.company, 'Acme, Inc.');
  assert.equal(read.normalized_company, 'acme');
});

test('posted, trust and note follow the location in that order', () => {
  assert.equal(
    formatPipelineOffer({ ...OFFER, note: 'pick', trustScore: 70, trustFlags: ['invalid_url'], postedAt: POSTED }),
    `${ROW} | posted: 2026-06-18 | trust: 70 invalid_url | note: pick`,
  );
});
