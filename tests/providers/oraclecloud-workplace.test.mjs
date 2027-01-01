import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOracleResponse } from '../../providers/oraclecloud.mjs';
import { buildWorkplaceFilter } from '../../scan.mjs';

const SITE = { host: 'acme.fa.us6.oraclecloud.com', lang: 'en', siteNumber: 'CX' };

function parse(rows) {
  return parseOracleResponse({ items: [{ requisitionList: rows }] }, SITE, 'Acme');
}

test('ORC WorkplaceTypeCode reaches workplaceType independently of the location text', () => {
  const jobs = parse([
    { Id: '1', Title: 'On-site', PrimaryLocation: 'Austin, TX, United States', WorkplaceTypeCode: 'ORA_ON_SITE' },
    { Id: '2', Title: 'Remote', PrimaryLocation: 'Austin, TX, United States', WorkplaceTypeCode: 'ORA_REMOTE' },
    { Id: '3', Title: 'Hybrid', PrimaryLocation: 'Austin, TX, United States', WorkplaceTypeCode: 'ORA_HYBRID' },
  ]);
  const allow = ['remote'];
  const filter = buildWorkplaceFilter({ allow });
  const strict = buildWorkplaceFilter({ allow, include_unknown: false });
  assert.deepEqual(jobs.map((j) => j.workplaceType), ['onsite', 'remote', 'hybrid']);
  assert.deepEqual(jobs.map((j) => filter(j.workplaceType)), [false, true, false]);
  assert.deepEqual(jobs.map((j) => strict(j.workplaceType)), [false, true, false]);
  assert.deepEqual(jobs.map((j) => j.location), [
    'Austin, TX, United States',
    'Austin, TX, United States \u00b7 Remote',
    'Austin, TX, United States \u00b7 Hybrid',
  ]);
});

test('ORC workplaceType is left unset when WorkplaceTypeCode is missing or unknown', () => {
  const jobs = parse([
    { Id: '1', Title: 'Unstated', PrimaryLocation: 'Austin, TX' },
    { Id: '2', Title: 'Unknown', PrimaryLocation: 'Austin, TX', WorkplaceTypeCode: 'ORA_SOMETHING' },
  ]);
  for (const job of jobs) assert.equal(Object.hasOwn(job, 'workplaceType'), false);
});
