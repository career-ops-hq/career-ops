// Detail pages can emit the JobPosting with an array @type or inside @graph
// (Yoast-style JSON-LD). parseJobPosting only accepted a top-level object whose
// @type was the exact string 'JobPosting', so those postings kept the
// slug-derived title and an empty location; the shared flattenJsonLd and
// isJobPosting helpers already cover both shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJobPosting } from '../../providers/bwi.mjs';

function pageWith(data) {
  return `<html><head><script type="application/ld+json">${JSON.stringify(data)}</script></head><body></body></html>`;
}

test('finds a JobPosting whose @type is an array', () => {
  const html = pageWith({
    '@context': 'https://schema.org',
    '@type': ['JobPosting', 'Thing'],
    title: 'Security Analyst',
    jobLocation: { address: { addressLocality: 'Köln' } },
  });
  const posting = parseJobPosting(html);
  assert.ok(posting);
  assert.equal(posting.title, 'Security Analyst');
});

test('finds a JobPosting inside @graph', () => {
  const html = pageWith({
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'BreadcrumbList', itemListElement: [] },
      { '@type': 'JobPosting', title: 'SOC Analyst', jobLocation: { address: { addressLocality: 'Köln' } } },
    ],
  });
  const posting = parseJobPosting(html);
  assert.ok(posting);
  assert.equal(posting.title, 'SOC Analyst');
});

test('accepts the IRI @type form', () => {
  const html = pageWith({ '@context': 'https://schema.org', '@type': 'https://schema.org/JobPosting', title: 'IRI Role' });
  assert.equal(parseJobPosting(html)?.title, 'IRI Role');
});

test('still returns null when no node is a JobPosting', () => {
  const html = pageWith({ '@context': 'https://schema.org', '@graph': [{ '@type': 'Organization', name: 'BWI' }] });
  assert.equal(parseJobPosting(html), null);
});
