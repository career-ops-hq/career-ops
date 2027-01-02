// A JSON-LD datePosted naming a day at midnight in a zone east of UTC is
// that day, not the UTC day before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postedAtFromJsonLd } from '../../providers/_jsonld-posted.mjs';

const ld = (o) => `<html><script type="application/ld+json">${JSON.stringify(o)}</script></html>`;
const job = (datePosted) => ld({ '@type': 'JobPosting', datePosted });

test('postedAtFromJsonLd: a midnight in a +01:00 zone stays its posting day', () => {
  assert.equal(postedAtFromJsonLd(job('2026-12-01T00:00:00+01:00')), Date.parse('2026-12-01T00:00:00Z'));
});

test('postedAtFromJsonLd: midnights in other eastern zones stay their posting day', () => {
  for (const text of ['2026-12-01T00:00:00+05:30', '2026-12-01T00:00:00+0100', '2026-12-01T00:00:00+09:00']) {
    assert.equal(postedAtFromJsonLd(job(text)), Date.parse('2026-12-01T00:00:00Z'), text);
  }
});

test('postedAtFromJsonLd: clock times, date-only days and junk behave as before', () => {
  assert.equal(postedAtFromJsonLd(job('2026-12-01T09:30:00+01:00')), Date.parse('2026-12-01T08:30:00Z'));
  assert.equal(postedAtFromJsonLd(job('2026-12-01')), Date.parse('2026-12-01'));
  assert.equal(postedAtFromJsonLd(job('2026-12-01T00:00:00-05:00')), Date.parse('2026-12-01T05:00:00Z'));
  assert.equal(postedAtFromJsonLd(job('soon')), undefined);
  assert.equal(postedAtFromJsonLd(ld({ '@type': 'JobPosting', dateModified: '2026-12-01' })), undefined);
});
