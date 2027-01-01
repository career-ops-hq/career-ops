import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTechInAsiaJob } from '../../providers/techinasia.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const row = (extra = {}) => ({ id: 'r1', title: 'Backend Engineer', city: { name: 'Bandung' }, ...extra });

test('Tech in Asia is_remote reaches workplaceType independently of the location text', () => {
  const jobs = [
    normalizeTechInAsiaJob(row({ is_remote: 1 }), 'Tech in Asia'),
    normalizeTechInAsiaJob(row({ is_remote: true }), 'Tech in Asia'),
    normalizeTechInAsiaJob(row({ is_remote: 0 }), 'Tech in Asia'),
    normalizeTechInAsiaJob(row({}), 'Tech in Asia'),
  ];
  const allow = ['remote'];
  const filter = buildWorkplaceFilter({ allow });
  const strict = buildWorkplaceFilter({ allow, include_unknown: false });
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['remote', 'remote', undefined, undefined]);
  assert.deepEqual(jobs.map((j) => filter(j.workplaceType)), [true, true, true, true]);
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [true, true, false, false]);
  assert.deepEqual(jobs.map((j) => j.location), ['Bandung, Remote', 'Bandung, Remote', 'Bandung', 'Bandung']);
});

test('rows not marked remote leave workplaceType unset', () => {
  for (const extra of [{}, { is_remote: 0 }, { is_remote: null }, { is_remote: '1' }, { is_remote: false }]) {
    assert.equal(Object.hasOwn(normalizeTechInAsiaJob(row(extra), 'Tech in Asia'), 'workplaceType'), false);
  }
});
