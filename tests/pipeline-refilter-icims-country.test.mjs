// The scan reads an iCIMS posting's country from the detail page, but a pending
// row keeps only "Berlin, DE", where DE may also be Delaware. A list card can give
// that same text with no country. The refilter cannot tell them apart, so with the
// filter unchanged it must keep a row that either of them would have passed.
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
const scanKeeps = (tiers, job) => buildLocationFilter(tiers)(job.location, job.url, job.title, job);

const BERLIN = { addressLocality: 'Berlin', addressCountry: 'DE' };

for (const [entry, kept] of [['DE', true], ['de', true], ['Germany', true], ['Berlin, DE', true], ['FR', false]]) {
  test(`the scan and the refilter agree on an iCIMS page in Berlin under allow: [${entry}]`, async () => {
    const job = await scanned(BERLIN);
    assert.equal(job.location, 'Berlin, DE');
    assert.equal(scanKeeps({ allow: [entry] }, job), kept);
    assert.equal(refilterFor({ allow: [entry] })(row(job)), kept ? null : 'location_filter');
  });
}

for (const tier of ['block', 'block_hard']) {
  test(`${tier}: [Germany] drops the page in Berlin, but not a saved row that may be in Delaware`, async () => {
    const tiers = { [tier]: ['Germany'] };
    assert.equal(scanKeeps(tiers, await scanned(BERLIN)), false);
    const card = { url: URL_ICIMS, title: 'Analyst', company: 'Example Company', location: 'Wilmington, DE' };
    assert.equal(scanKeeps(tiers, card), true);
    assert.equal(refilterFor(tiers)(row(card)), null);
  });
}

test('block: [China] does not reach a page in Hong Kong', async () => {
  const job = await scanned({ addressLocality: 'Central', addressCountry: 'HK' });
  assert.equal(scanKeeps({ block: ['China'] }, job), true);
  assert.equal(refilterFor({ block: ['China'] })(row(job)), null);
});

test('an iCIMS row with a cached JD is read through its posting url', async () => {
  const job = await scanned(BERLIN);
  const resolveLocalRef = (ref) => (ref === 'local:jds/example.md' ? URL_ICIMS : null);
  const refilter = refilterFor({ allow: ['Germany'] }, { resolveLocalRef });
  assert.equal(refilter(row(job, 'local:jds/example.md')), null);
  assert.equal(refilter(row(job, 'local:jds/missing.md')), 'location_filter');
});

test('a row from another host gets no country from its text', async () => {
  const job = await scanned(BERLIN);
  assert.equal(refilterFor({ allow: ['Germany'] })(row(job, 'https://jobs.example.test/1')), 'location_filter');
});
