// tests/jobstreet-workplace-type.test.mjs — SEEK v5 `workArrangements`
// names each posting's work model (Remote / Hybrid / On-site), but
// parseJobstreetItem() never read it, so workplace_filter saw every Jobstreet
// posting as unknown. Run: node --test tests/jobstreet-workplace-type.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJobstreetItem } from '../providers/jobstreet.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const ORIGIN = 'https://id.jobstreet.com';
const item = (extra) => ({
  id: '92996157',
  title: 'Facility Engineer',
  advertiser: { description: 'PT YOFC International Indonesia' },
  locations: [{ label: 'Karawang, West Java', countryCode: 'ID' }],
  ...extra,
});
const arrangement = (...texts) => ({
  data: texts.map((text, i) => ({ id: String(i + 1), label: { text } })),
});

test('parseJobstreetItem sets workplaceType from workArrangements.data[].label.text', () => {
  const cases = [
    ['Remote', 'remote'],
    ['Hybrid', 'hybrid'],
    ['On-site', 'onsite'],
  ];
  for (const [label, expected] of cases) {
    const job = parseJobstreetItem(item({ workArrangements: arrangement(label) }), ORIGIN, 'Fallback');
    assert.equal(job.workplaceType, expected, label);
    assert.equal(job.location, 'Karawang, West Java', 'location stays unchanged');
  }
});

test('parseJobstreetItem leaves workplaceType unset when the arrangement is absent, unknown or conflicting', () => {
  const rows = [
    item({}),
    item({ workArrangements: { data: [] } }),
    item({ workArrangements: arrangement('Unspecified') }),
    item({ workArrangements: { data: [{ id: '1' }] } }),
    item({ workArrangements: arrangement('Remote', 'On-site') }),
  ];
  for (const row of rows) {
    const job = parseJobstreetItem(row, ORIGIN, 'Fallback');
    assert.equal('workplaceType' in job, false, JSON.stringify(row.workArrangements));
  }
});

test('workplace_filter now separates remote, hybrid and on-site Jobstreet postings', () => {
  const rows = ['Remote', 'Hybrid', 'On-site', undefined].map((label, i) =>
    parseJobstreetItem(
      item({ id: String(100 + i), ...(label ? { workArrangements: arrangement(label) } : {}) }),
      ORIGIN,
      'Fallback',
    ),
  );
  const keepRemote = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  assert.deepEqual(rows.filter((j) => keepRemote(j.workplaceType)).map((j) => j.title), [rows[0]].map((j) => j.title));
  const keepRemoteHybrid = buildWorkplaceFilter({ allow: ['remote', 'hybrid'], include_unknown: false });
  assert.equal(rows.filter((j) => keepRemoteHybrid(j.workplaceType)).length, 2);
});
