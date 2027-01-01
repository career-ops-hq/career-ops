import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBreezyResponse } from '../../providers/breezy.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const position = (name, slug, location) => ({
  name,
  url: `https://acme.breezy.hr/p/${slug}`,
  location,
});

test('Breezy work model reaches workplaceType independently of the location text', () => {
  const jobs = parseBreezyResponse([
    position('Data Product Owner', 'a1-data', { name: 'Bordeaux, FR', is_remote: true, remote_details: { value: 'hybrid', label: 'Hybrid (Some remote, some in person)' } }),
    position('Games Producer', 'a2-games', { name: 'Bordeaux, FR', is_remote: true, remote_details: { value: 'remote-location', label: 'Fully remote, within chosen location(s)' } }),
    position('Backend Engineer', 'a3-backend', { city: 'Lagos', country: { name: 'NG' }, is_remote: true }),
    position('Field Manager', 'a4-field', { name: 'Niger, Sokoto, NG', is_remote: false }),
  ], 'Acme');
  assert.deepEqual(jobs.map(j => j.workplaceType), ['hybrid', 'remote', 'remote', undefined]);
  assert.deepEqual(jobs.map(j => j.location), [
    'Bordeaux, FR, Hybrid',
    'Bordeaux, FR, Remote',
    'Lagos, NG, Remote',
    'Niger, Sokoto, NG',
  ]);
  const remoteOnly = buildWorkplaceFilter({ allow: ['remote'] });
  const strict = buildWorkplaceFilter({ allow: ['remote', 'hybrid'], include_unknown: false });
  assert.deepEqual(jobs.map(j => remoteOnly(j.workplaceType)), [false, true, true, true]);
  assert.deepEqual(jobs.map(j => strict(j.workplaceType)), [true, true, true, false]);
});

test('Breezy leaves workplaceType unset when the position states no work model', () => {
  for (const loc of [{ name: 'Lisbon, PT' }, {}, null]) {
    const job = parseBreezyResponse([position('Analyst', 'b1-analyst', loc)], 'Acme')[0];
    assert.equal(Object.hasOwn(job, 'workplaceType'), false);
  }
});
