import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWttjHit } from '../../providers/wttj.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const hit = (extra = {}) => ({
  name: 'Data Engineer',
  slug: 'data-engineer_abc123',
  organization: { name: 'Acme', slug: 'acme' },
  offices: [{ city: 'Paris', country: 'France' }],
  ...extra,
});

test('WTTJ remote facet reaches workplaceType independently of the location text', () => {
  const jobs = [
    normalizeWttjHit(hit({ remote: 'fulltime' })),
    normalizeWttjHit(hit({ remote: 'partial' })),
    normalizeWttjHit(hit({ remote: 'no' })),
    normalizeWttjHit(hit({})),
  ];
  const allow = ['remote', 'hybrid'];
  const filter = buildWorkplaceFilter({ allow });
  const strict = buildWorkplaceFilter({ allow, include_unknown: false });
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'hybrid', undefined, undefined]);
  assert.deepEqual(jobs.map((j) => filter(j.workplaceType)), [true, true, true, true]);
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, true, false, false]);
  assert.deepEqual(jobs.map((j) => j.location), ['Paris, France, Remote', 'Paris, France', 'Paris, France', 'Paris, France']);
});

test('unlabelled WTTJ hits leave workplaceType unset', () => {
  for (const extra of [{}, { remote: 'no' }, { remote: '' }, { remote: null }, { remote: 1 }]) {
    assert.equal(Object.hasOwn(normalizeWttjHit(hit(extra)), 'workplaceType'), false);
  }
});
