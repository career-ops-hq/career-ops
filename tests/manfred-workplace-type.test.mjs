import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeManfredOffer } from '../providers/manfred.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const base = {
  id: 8417,
  position: 'Backend Engineer',
  slug: 'backend-engineer',
  status: 'ACTIVE',
  company: { name: 'Wuolah' },
  locations: ['Madrid, Spain'],
};
const parse = (extra) => normalizeManfredOffer({ ...base, ...extra }, 'Fallback');

test('Manfred remotePercentage reaches workplace_filter', () => {
  const jobs = [
    parse({ remotePercentage: 100 }),
    parse({ remotePercentage: 60 }),
    parse({ remotePercentage: 0 }),
    parse({ remotePercentage: null }),
    parse({ remotePercentage: 'oops' }),
    parse({}),
  ];
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'hybrid', 'onsite', undefined, undefined, undefined]);
  assert.deepEqual(jobs.map((j) => j.location), ['Madrid, Spain', 'Madrid, Spain', 'Madrid, Spain', 'Madrid, Spain', 'Madrid, Spain', 'Madrid, Spain']);
  const allow = ['remote', 'hybrid'];
  const strict = buildWorkplaceFilter({ allow, include_unknown: false });
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, true, false, false, false, false]);
  const lenient = buildWorkplaceFilter({ allow: ['remote'] });
  assert.deepEqual(jobs.map((j) => lenient(j.workplaceType)), [true, false, false, true, true, true]);
});

test('Manfred placeless offers derive both the location and the workplace type', () => {
  const remote = parse({ locations: [], remotePercentage: 100 });
  const hybrid = parse({ locations: [], remotePercentage: 40 });
  const onsite = parse({ locations: [], remotePercentage: 0 });
  assert.deepEqual([remote.workplaceType, hybrid.workplaceType, onsite.workplaceType], ['remote', 'hybrid', 'onsite']);
  assert.deepEqual([remote.location, hybrid.location, onsite.location], ['Remote', 'Hybrid', '']);
});

test('Manfred remotePercentage stays unknown for non-numeric values instead of coercing or throwing', () => {
  const rejected = [' ', '\t', false, true, [], [100], {}, { toString: null }, { toString: null, valueOf: null }];
  for (const remotePercentage of rejected) {
    const job = parse({ remotePercentage });
    assert.equal(job.workplaceType, undefined, `workplaceType for ${JSON.stringify(remotePercentage)}`);
    assert.equal(job.location, 'Madrid, Spain');
    const placeless = parse({ locations: [], remotePercentage });
    assert.equal(placeless.workplaceType, undefined, `placeless workplaceType for ${JSON.stringify(remotePercentage)}`);
    assert.equal(placeless.location, '');
  }
  assert.deepEqual(
    [' 60 ', 60, 100, 0].map((remotePercentage) => parse({ remotePercentage }).workplaceType),
    ['hybrid', 'hybrid', 'remote', 'onsite'],
  );
});
