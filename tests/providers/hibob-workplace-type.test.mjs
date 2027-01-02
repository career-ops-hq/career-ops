// tests/providers/hibob-workplace-type.test.mjs — workplaceType from workspaceTypeId.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseHibobJobAds } from '../../providers/hibob.mjs';

const ORIGIN = 'https://acme.careers.hibob.com';
const row = (extra = {}) => ({ id: 'job-1', title: 'Engineer', site: 'Berlin', country: 'Germany', ...extra });
const parse = (...rows) => parseHibobJobAds({ jobAdDetails: rows }, ORIGIN, 'Acme');

test('workspaceTypeId maps remote, hybrid and on_site', () => {
  const jobs = parse(
    row({ id: 'r', workspaceTypeId: 'remote' }),
    row({ id: 'h', workspaceTypeId: 'hybrid' }),
    row({ id: 'o', workspaceTypeId: 'on_site' }),
  );
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'hybrid', 'onsite']);
  assert.equal(jobs[0].location, 'Berlin, Germany, Remote');
});

test('workspaceType display value is used when the id is absent', () => {
  const [job] = parse(row({ workspaceTypeId: '', workspaceType: 'Hybrid' }));
  assert.equal(job.workplaceType, 'hybrid');
});

test('unknown or missing workspace type leaves workplaceType unset', () => {
  for (const r of [row({ workspaceTypeId: '', workspaceType: '' }), row({ workspaceTypeId: 'something_else' })]) {
    const [job] = parse(r);
    assert.equal('workplaceType' in job, false);
  }
});
