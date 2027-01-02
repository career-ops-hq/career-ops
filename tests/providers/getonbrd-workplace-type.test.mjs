// tests/providers/getonbrd-workplace-type.test.mjs — workplaceType from remote_modality.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeGetonbrdJob } from '../../providers/getonbrd.mjs';

const base = (attrs = {}) => ({
  attributes: { title: 'Role', remote: false, countries: ['Chile'], ...attrs },
  links: { public_url: 'https://www.getonbrd.com/jobs/role' },
});

test('remote_modality hybrid maps to workplaceType hybrid', () => {
  const job = normalizeGetonbrdJob(base({ remote: false, remote_modality: 'hybrid' }));
  assert.equal(job.workplaceType, 'hybrid');
  assert.equal(job.location, 'Chile');
});

test('remote_modality fully_remote, remote_local and remote map to remote', () => {
  assert.equal(normalizeGetonbrdJob(base({ remote: true, remote_modality: 'fully_remote' })).workplaceType, 'remote');
  assert.equal(normalizeGetonbrdJob(base({ remote: true, remote_modality: 'remote_local' })).workplaceType, 'remote');
  assert.equal(normalizeGetonbrdJob(base({ remote: true, remote_modality: 'remote' })).workplaceType, 'remote');
});

test('remote_modality no_remote maps to onsite', () => {
  assert.equal(normalizeGetonbrdJob(base({ remote: false, remote_modality: 'no_remote' })).workplaceType, 'onsite');
});

test('remote true without remote_modality falls back to remote; unlabelled rows stay unset', () => {
  assert.equal(normalizeGetonbrdJob(base({ remote: true })).workplaceType, 'remote');
  const plain = normalizeGetonbrdJob(base({ remote: false }));
  assert.equal('workplaceType' in plain, false);
  assert.equal(normalizeGetonbrdJob(base({ remote: false, remote_modality: 'something_else' })).workplaceType, undefined);
});
