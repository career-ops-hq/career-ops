// tests/fingerprint-jd-text.test.mjs — which job descriptions get a fingerprint,
// which pairs of them count as one job, and the scan-history column that stores
// it (#1597). Scoring and thresholds: tests/fingerprint-core.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CROSSLIST_THRESHOLD, FINGERPRINT_MIN_TEXT, findCrossListings, fingerprintText, normalizeJdText, similarity,
} from '../fingerprint-core.mjs';
import { parseScanHistoryLine } from '../lib/scan-history-columns.mjs';
import { formatScanHistoryRow } from '../scan.mjs';

const jd = (line) => Array.from({ length: 40 }, (_, i) => line(i)).join('. ');
const DIRECT = jd((i) => `requirement ${i}: build and operate distributed ingestion pipelines with strong ownership of reliability and observability`);
// The same body as an agency posts it: a new intro, HTML, one word changed.
const AGENCY = `<p>Our client, a market leader, is hiring!</p>${DIRECT.replace('requirement 3', 'requirement three')}`;
const OTHER = jd((i) => `duty ${i}: design compensation frameworks and partner with regional HR leadership on annual review cycles`);

test('a real description gets 16 hex characters, the same ones each time', () => {
  assert.match(fingerprintText(DIRECT), /^[0-9a-f]{16}$/);
  assert.equal(fingerprintText(DIRECT), fingerprintText(DIRECT));
});

test('a text too short to tell apart gets no fingerprint', () => {
  assert.equal(fingerprintText('too short to mean anything'), '');
  const words = 'ab '.repeat(FINGERPRINT_MIN_TEXT); // three characters a word
  const exactly = (n) => words.slice(0, n - 1) + 'a';
  assert.equal(fingerprintText(exactly(FINGERPRINT_MIN_TEXT - 1)), '');
  assert.notEqual(fingerprintText(exactly(FINGERPRINT_MIN_TEXT)), '');
});

test('a long text of fewer than three words gets no fingerprint', () => {
  // Without spaces, Japanese is one long word. Hashing no words at all would
  // give every such text the same all-zero fingerprint.
  const japanese = '当社は分散システムの構築と運用を担うシニアデータエンジニアを募集しています信頼性と可観測性に強いオーナーシップを持ちインジェストパイプラインを設計実装運用できる方を歓迎します'.repeat(3);
  assert.equal(fingerprintText(japanese), '');
  assert.equal(fingerprintText('x'.repeat(FINGERPRINT_MIN_TEXT + 50)), '');
  assert.equal(fingerprintText(`${'x'.repeat(FINGERPRINT_MIN_TEXT)} engineer`), '');
});

test('an agency re-post scores over the threshold, another job well under it', () => {
  const direct = fingerprintText(DIRECT);
  assert.ok(similarity(direct, fingerprintText(AGENCY)) >= CROSSLIST_THRESHOLD);
  assert.ok(similarity(direct, fingerprintText(OTHER)) < 0.85);
});

test('normalizeJdText drops tags, entities, URLs and punctuation', () => {
  assert.equal(
    normalizeJdText('<b>Senior&nbsp;Engineer</b> https://x.co — (m/f/d)!'),
    'senior engineer m f d',
  );
});

test('findCrossListings reports a recent posting of the same text by another company', () => {
  const direct = fingerprintText(DIRECT);
  const offer = { url: 'https://agency.example/j/1', company: 'Hays', title: 'Data Engineer', fingerprint: direct };
  const row = (company, dateStr, fingerprint) => ({
    url: `https://${company.toLowerCase()}.example/j`, dateStr, company, title: 'Data Engineer', fingerprint,
  });
  const history = [
    row('Acme', '2026-06-20', fingerprintText(AGENCY)),
    row('Hays', '2026-06-25', direct), // the same company: a re-post
    row('Globex', '2025-01-01', direct), // outside the window
    row('Initech', '2026-06-25', ''), // no fingerprint
    row('Umbrella', '2026-06-25', fingerprintText(OTHER)), // another job
  ];
  const companies = (offers) =>
    findCrossListings(offers, history, { today: '2026-07-06' }).map((match) => match.row.company);
  assert.deepEqual(companies([offer]), ['Acme']);
  assert.deepEqual(companies([{ ...offer, fingerprint: '' }]), []);
});

test('a scan-history row stores the fingerprint of the description, or an empty column', () => {
  const offer = { url: 'https://x.example/j/1', source: 'lever', title: 'Data Engineer', company: 'Acme', location: 'Remote' };
  const stored = (extra) => parseScanHistoryLine(formatScanHistoryRow({ ...offer, ...extra }, '2026-07-06'));

  const described = stored({ description: DIRECT });
  assert.equal(described.fingerprint, fingerprintText(DIRECT));
  assert.equal(described.normalized_company, 'acme');
  assert.equal(described.listing_key, '');

  const bare = stored({});
  assert.equal(bare.fingerprint, '');
  assert.equal(bare.normalized_company, 'acme');
  assert.equal(bare.listing_key, '');
});
