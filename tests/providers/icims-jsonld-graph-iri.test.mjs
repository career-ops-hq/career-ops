// iCIMS detail pages can wrap the JobPosting in a nested @graph or emit an
// IRI/CURIE @type. enrichDate only flattened one level and recognised the
// literal 'JobPosting', so those pages lost their date (a sibling dated node
// won the fallback) and any location inside the nested graph.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/icims.mjs';

const ORIGIN = 'https://careers-acme.icims.com';
const URL = `${ORIGIN}/jobs/1234/role/job`;

function detail(data) {
  return { fetchText: async () => `<html><script type="application/ld+json">${JSON.stringify(data)}</script></html>` };
}

test('prefers a JobPosting with an IRI @type over a dated sibling node', async () => {
  const job = { title: 'Role', url: URL, company: 'Acme', location: '' };
  await provider.enrichDate(job, detail([
    { '@type': 'WebPage', datePosted: '2026-01-01' },
    { '@type': 'https://schema.org/JobPosting', datePosted: '2026-07-19' },
  ]));
  assert.equal(job.postedAt, Date.parse('2026-07-19'));
});

test('reads datePosted and location from a nested @graph document', async () => {
  const job = { title: 'Role', url: URL, company: 'Acme', location: '' };
  await provider.enrichDate(job, detail({
    '@context': 'https://schema.org',
    '@graph': [
      { '@graph': [
        { '@type': 'JobPosting', datePosted: '2026-07-18', jobLocation: { address: { addressCountry: 'US', addressLocality: 'Austin', addressRegion: 'TX' } } },
      ] },
    ],
  }));
  assert.equal(job.postedAt, Date.parse('2026-07-18'));
  assert.equal(job.location, 'Austin, TX, United States');
});

test('reads a JobPosting from a graph document inside a top-level array', async () => {
  const job = { title: 'Role', url: URL, company: 'Acme', location: '' };
  await provider.enrichDate(job, detail([
    { '@context': 'https://schema.org', '@graph': [{ '@type': 'schema:JobPosting', datePosted: '2026-07-17' }] },
  ]));
  assert.equal(job.postedAt, Date.parse('2026-07-17'));
});

test('still falls back to an untyped dated node when no JobPosting is present', async () => {
  const job = { title: 'Role', url: URL, company: 'Acme', location: '' };
  await provider.enrichDate(job, detail({ datePosted: '2026-07-16' }));
  assert.equal(job.postedAt, Date.parse('2026-07-16'));
});

test('prefers a graph member date over its untyped graph wrapper', async () => {
  const job = { title: 'Role', url: URL, company: 'Acme', location: '' };
  await provider.enrichDate(job, detail({
    datePosted: '2026-01-01',
    validThrough: '2026-02-01',
    '@graph': [{ datePosted: '2026-07-16', validThrough: '2026-08-08' }],
  }));
  assert.equal(job.postedAt, Date.parse('2026-07-16'));
  assert.equal(job.closesAt, '2026-08-08');
});

test('does not let a dated graph wrapper hide an undated JobPosting member close date', async () => {
  const job = { title: 'Role', url: URL, company: 'Acme', location: '' };
  await provider.enrichDate(job, detail({
    datePosted: '2026-01-01',
    '@graph': [{ '@type': 'JobPosting', validThrough: '2027-02-01' }],
  }));
  assert.equal(job.postedAt, undefined);
  assert.equal(job.closesAt, '2027-02-01');
});
