import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeHubJob } from '../../providers/thehub.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const row = (extra = {}) => ({
  title: 'Backend Engineer',
  id: 'abc123',
  company: { name: 'Acme' },
  location: { address: 'London, UK' },
  ...extra,
});

test('The Hub isRemote flag reaches workplaceType independently of the location text', () => {
  const jobs = [
    normalizeHubJob(row({ isRemote: true }), 'The Hub'),
    normalizeHubJob(row({ isRemote: false }), 'The Hub'),
    normalizeHubJob(row({}), 'The Hub'),
  ];
  const allow = ['remote'];
  const filter = buildWorkplaceFilter({ allow });
  const strict = buildWorkplaceFilter({ allow, include_unknown: false });
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', undefined, undefined]);
  assert.deepEqual(jobs.map((j) => filter(j.workplaceType)), [true, true, true]);
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, false, false]);
  assert.deepEqual(jobs.map((j) => j.location), ['London, UK, Remote', 'London, UK', 'London, UK']);
});

test('unlabelled The Hub rows leave workplaceType unset', () => {
  for (const extra of [{}, { isRemote: false }, { isRemote: null }, { isRemote: 'true' }, { isRemote: 1 }]) {
    assert.equal(Object.hasOwn(normalizeHubJob(row(extra), 'The Hub'), 'workplaceType'), false);
  }
});
