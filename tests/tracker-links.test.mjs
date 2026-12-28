// Report links in the tracker are relative to the file that holds them (#760).
// The data/ layout and `..` segments are in tracker-links-dot-segments.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { extractTrackerReportNumbers } from '../tracker-parse.mjs';
import { normalizeReportLink } from '../tracker-links.mjs';
import { only, trackerFixture, trackerLink } from './helpers/merge-fixture.mjs';

test('a tracker at the root keeps root-relative links, and a web address with /reports/ in it is no report', () => {
  const [repo, link, site] = ['/repo', '[12](reports/012-acme-2026-01-04.md)', '[site](https://example.com/reports/foo.md)'];
  assert.equal(normalizeReportLink(link, repo, repo), link);
  assert.equal(normalizeReportLink(site, join(repo, 'data'), repo), site);
});

test('merge-tracker --migrate rewrites the links already in the tracker', async (t) => {
  const f = trackerFixture(t, { rows: [[12, '2026-01-04', 'Acme', 'Engineer', '4.2/5', 'Evaluated', '✅', '[12](reports/012-acme.md)', 'ok']] });
  await f.merge({}, { migrate: true });
  assert.deepEqual(only(f.rows(), 'Report'), [[trackerLink(12, '012-acme')]]);
});

test('report numbers are read from links with parentheses, spaces and titles', () => {
  assert.deepEqual([...extractTrackerReportNumbers('[22](../reports/021-acme_(us)-2026-07-15.md "US role")')], [22, 21]);
  assert.deepEqual([...extractTrackerReportNumbers("[23](<../reports/023-acme role-(eu)-2026-07-15.md> 'EU role')")], [23]);
});
