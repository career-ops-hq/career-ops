import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectPage } from '../lib/jd-page-fetch.mjs';

const WORDS = Array.from({ length: 120 }, (_, i) => `responsibility${i % 7}`).join(' ');
const posting = (type, extra = {}) => ({
  '@context': 'https://schema.org',
  '@type': type,
  title: 'Platform Engineer',
  description: `<p>${WORDS}</p>`,
  hiringOrganization: { name: 'Acme' },
  ...extra,
});
const page = (nodes) => `<html><head><script type="application/ld+json">${JSON.stringify(nodes)}</script></head><body></body></html>`;
const TYPES = ['https://schema.org/JobPosting', 'schema:JobPosting', ' JobPosting '];

test('inspectPage treats an expired IRI/CURIE/padded JobPosting as closed', () => {
  for (const type of TYPES) {
    const { found, ambiguous } = inspectPage(page(posting(type, { validThrough: '2020-01-01' })), Date.parse('2026-01-01T00:00:00Z'), '');
    assert.equal(ambiguous, false, `type ${type}`);
    assert.ok(found, `expected a verdict for @type ${type}`);
    assert.equal(found.closed, true, `expected closed for @type ${type}`);
    assert.equal(found.method, 'ld-json-expired', `type ${type}`);
  }
});

test('inspectPage sees two IRI-typed JobPostings as ambiguous', () => {
  const html = page([
    posting('https://schema.org/JobPosting', { title: 'Platform Engineer' }),
    posting('schema:JobPosting', { title: 'Data Engineer' }),
  ]);
  const { found, ambiguous } = inspectPage(html, Date.parse('2026-01-01T00:00:00Z'), '');
  assert.equal(ambiguous, true);
  assert.equal(found, null);
});

test('inspectPage rejects a padded JobPosting that names another job', () => {
  const html = page(posting(' JobPosting ', { url: 'https://jobs.acme.example/jobs/222' }));
  const { found, ambiguous } = inspectPage(html, Date.parse('2026-01-01T00:00:00Z'), 'https://jobs.acme.example/jobs/111');
  assert.equal(ambiguous, true);
  assert.equal(found, null);
});
