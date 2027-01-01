import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRecruiteeResponse } from '../../providers/recruitee.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

function parse(flags) {
  const offer = { title: 'Analyst', careers_url: 'https://acme.recruitee.com/o/analyst', city: 'Paris', ...flags };
  return parseRecruiteeResponse({ offers: [offer] }, 'Acme')[0];
}

test('Recruitee workplace flags reach workplace_filter independently of the location text', () => {
  const jobs = [parse({ hybrid: true }), parse({ on_site: true }), parse({ remote: true })];
  const allow = ['remote', 'hybrid'];
  const filter = buildWorkplaceFilter({ allow });
  const strict = buildWorkplaceFilter({ allow, include_unknown: false });
  assert.deepEqual(jobs.map(j => j.workplaceType), ['hybrid', 'onsite', 'remote']);
  assert.deepEqual(jobs.map(j => filter(j.workplaceType)), [true, false, true]);
  assert.deepEqual(jobs.map(j => strict(j.workplaceType)), [true, false, true]);
  assert.deepEqual(jobs.map(j => j.location), ['Paris', 'Paris', 'Paris, Remote']);
});

test('no single Recruitee workplace type is implied by missing or mixed flags', () => {
  for (const flags of [
    {}, { remote: false, hybrid: false, on_site: false }, { remote: 'false' },
    { remote: true, hybrid: true }, { hybrid: true, on_site: true }, { remote: true, on_site: true },
    { remote: true, hybrid: true, on_site: true },
  ]) {
    assert.equal(Object.hasOwn(parse(flags), 'workplaceType'), false);
  }
});
