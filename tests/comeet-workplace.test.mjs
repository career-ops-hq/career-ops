import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseComeetResponse } from '../providers/comeet.mjs';
import { buildWorkplaceFilter } from '../scan.mjs';

const position = (name, slug, location) => ({
  name,
  url_active_page: `https://acme.comeet.co/jobs/acme/30.005/${slug}`,
  location,
});

test('Comeet location.is_remote reaches workplaceType independently of the location text', () => {
  const jobs = parseComeetResponse([
    position('Backend Engineer', 'a1-backend', { name: 'Paris', is_remote: true }),
    position('Account Manager', 'a2-account', { name: 'Lyon', is_remote: false }),
    position('Analyst', 'a3-analyst', {}),
  ], 'Acme');
  assert.deepEqual(jobs.map(j => j.workplaceType), ['remote', undefined, undefined]);
  assert.deepEqual(jobs.map(j => j.location), ['Paris, Remote', 'Lyon', '']);
  const remoteOnly = buildWorkplaceFilter({ allow: ['remote'] });
  const strict = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  assert.deepEqual(jobs.map(j => remoteOnly(j.workplaceType)), [true, true, true]);
  assert.deepEqual(jobs.map(j => strict(j.workplaceType)), [true, false, false]);
});

test('Comeet reads workplace_type before location.is_remote', () => {
  const jobs = parseComeetResponse([
    { ...position('Backend Engineer', 'c1-backend', { name: 'Paris' }), workplace_type: 'Remote' },
    { ...position('Product Designer', 'c2-design', { name: 'Lyon' }), workplace_type: 'Hybrid' },
    { ...position('Office Manager', 'c3-office', { name: 'Nice' }), workplace_type: 'On-site' },
    { ...position('Data Engineer', 'c4-data', { name: 'Nantes', is_remote: true }), workplace_type: 'Hybrid' },
  ], 'Acme');
  assert.deepEqual(jobs.map(j => j.workplaceType), ['remote', 'hybrid', 'onsite', 'hybrid']);
  assert.deepEqual(jobs.map(j => j.location), ['Paris', 'Lyon', 'Nice', 'Nantes, Remote']);
  const hybrid = buildWorkplaceFilter({ allow: ['hybrid'] });
  const strictRemote = buildWorkplaceFilter({ allow: ['remote'], include_unknown: false });
  assert.deepEqual(jobs.map(j => hybrid(j.workplaceType)), [false, true, false, true]);
  assert.deepEqual(jobs.map(j => strictRemote(j.workplaceType)), [true, false, false, false]);
});

test('Comeet leaves workplaceType unset when a position has no location object', () => {
  const job = parseComeetResponse([position('Engineer', 'b1-engineer', null)], 'Acme')[0];
  assert.equal(Object.hasOwn(job, 'workplaceType'), false);
});
