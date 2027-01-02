// Detail pages can emit the JobPosting with a schema.org IRI/CURIE @type or
// nested @graph (Yoast-style JSON-LD). parseJazzHRDetail only matched the
// literal 'JobPosting' after one flattening pass, so enrichment kept the list
// row without its description, date or location. The shared flattenJsonLd and
// isJobPosting helpers cover those shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJazzHRDetail } from '../../providers/jazzhr.mjs';

const BASE = 'https://exampleco.applytojob.com/apply';

function pageWith(data) {
  return `<html><head><script type="application/ld+json">${JSON.stringify(data)}</script></head><body></body></html>`;
}

function newJob() {
  return { title: 'Role', url: `${BASE}/A1/Role`, company: 'Example Co', location: '' };
}

test('enriches from an IRI @type JobPosting', () => {
  const html = pageWith({
    '@context': 'https://schema.org',
    '@type': 'https://schema.org/JobPosting',
    title: 'Role',
    description: '<p>IRI role.</p>',
    datePosted: '2026-12-20',
    jobLocation: { address: { addressLocality: 'Berlin' } },
  });
  const job = parseJazzHRDetail(html, newJob());
  assert.equal(job.description, 'IRI role.');
  assert.equal(job.location, 'Berlin');
  assert.equal(job.postedAt, Date.parse('2026-12-20'));
});

test('enriches from a schema:JobPosting CURIE @type', () => {
  const html = pageWith({ '@type': 'schema:JobPosting', title: 'Role', description: '<p>Curie role.</p>' });
  assert.equal(parseJazzHRDetail(html, newJob()).description, 'Curie role.');
});

test('finds a JobPosting nested under @graph in an array document', () => {
  const html = pageWith([
    { '@type': 'Organization', name: 'Example Co' },
    { '@graph': [{ '@graph': [{ '@type': 'JobPosting', title: 'Role', description: '<p>Nested graph.</p>' }] }] },
  ]);
  assert.equal(parseJazzHRDetail(html, newJob()).description, 'Nested graph.');
});

test('keeps the list row unchanged when no node is a JobPosting', () => {
  const html = pageWith({ '@graph': [{ '@type': 'Organization', name: 'Example Co' }] });
  const job = parseJazzHRDetail(html, newJob());
  assert.equal(job.description, undefined);
  assert.equal(job.postedAt, undefined);
});
