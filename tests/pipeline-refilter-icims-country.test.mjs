// The scan admits an iCIMS posting by the ISO country code on its page, but a
// pending row stores only the country's name. A list card can give that same text
// with no code. The refilter cannot tell them apart, so with the filter unchanged
// it must keep a row that either of them would have passed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPendingRefilter } from '../lib/pipeline-refilter.mjs';
import { buildLocationFilter } from '../scan.mjs';
import icims from '../providers/icims.mjs';

const URL_ICIMS = 'https://careers-example.icims.com/jobs/1/analyst/job';
const page = (address) => `<script type="application/ld+json">${JSON.stringify({
  '@type': 'JobPosting', jobLocation: [{ address }],
})}</script>`;

async function scanned(address) {
  const job = { url: URL_ICIMS, title: 'Analyst', company: 'Example Company', location: '' };
  await icims.enrichDate(job, { fetchText: async () => page(address) });
  return job;
}
const row = (job, url = job.url) => ({ url, company: job.company, role: job.title, location: job.location });
const refilterFor = (location_filter, options) => buildPendingRefilter({ location_filter }, new Map(), options);

const BERLIN = { addressLocality: 'Berlin', addressCountry: 'DE' };

for (const [name, tiers, kept] of [
  ['allow: [DE]', { allow: ['DE'] }, true],
  ['allow: [Germany]', { allow: ['Germany'] }, true],
  ['allow: [FR]', { allow: ['FR'] }, false],
  ['block: [Germany]', { block: ['Germany'] }, false],
]) {
  test(`the refilter agrees with the scan on an iCIMS row in Berlin under ${name}`, async () => {
    const job = await scanned(BERLIN);
    assert.equal(job.location, 'Berlin, Germany');
    assert.equal(buildLocationFilter(tiers)(job.location, job.url, job.title, job), kept);
    assert.equal(refilterFor(tiers)(row(job)), kept ? null : 'location_filter');
  });
}

for (const tier of ['block', 'block_hard']) {
  test(`a list card that names the country stays admitted under ${tier}: [DE]`, () => {
    const job = { url: URL_ICIMS, title: 'Analyst', company: 'Example Company', location: 'Berlin, Germany' };
    assert.equal(buildLocationFilter({ [tier]: ['DE'] })(job.location, job.url, job.title, job), true);
    assert.equal(refilterFor({ [tier]: ['DE'] })(row(job)), null);
  });
}

test('a city that shares a country name stays admitted under block: [LB]', async () => {
  const job = await scanned({ addressLocality: 'Lebanon', addressCountry: 'UNAVAILABLE' });
  assert.deepEqual(job.locationCountryCodes, []);
  assert.equal(buildLocationFilter({ block: ['LB'] })(job.location, job.url, job.title, job), true);
  assert.equal(refilterFor({ block: ['LB'] })(row(job)), null);
});

test('an iCIMS row with a cached JD is read through its posting url', async () => {
  const job = await scanned(BERLIN);
  const resolveLocalRef = (ref) => (ref === 'local:jds/example.md' ? URL_ICIMS : null);
  const refilter = refilterFor({ allow: ['DE'] }, { resolveLocalRef });
  assert.equal(refilter(row(job, 'local:jds/example.md')), null);
  assert.equal(refilter(row(job, 'local:jds/missing.md')), 'location_filter');
});

test('a row from another host gets no country code from its text', async () => {
  const job = await scanned(BERLIN);
  assert.equal(refilterFor({ allow: ['DE'] })(row(job, 'https://jobs.example.test/1')), 'location_filter');
});
