import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTaleoDetail } from '../../providers/taleo.mjs';

const block = (obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;

test('taleo reads a JobPosting with a schema.org IRI or CURIE @type', () => {
  for (const type of ['https://schema.org/JobPosting', 'schema:JobPosting', 'http://schema.org/JobPosting']) {
    const html = block({
      '@context': 'https://schema.org',
      '@type': type,
      description: '%3Cp%3EBuild%20R%26amp%3BD%20systems.%3C%2Fp%3E',
    });
    assert.equal(parseTaleoDetail(html), 'Build R&D systems.', type);
  }
});

test('taleo finds an IRI-typed JobPosting inside @graph', () => {
  const html = block({
    '@graph': [
      { '@type': 'Organization', name: 'Acme' },
      { '@type': ['https://schema.org/JobPosting', 'Thing'], description: '<p>Run the board.</p>' },
    ],
  });
  assert.equal(parseTaleoDetail(html), 'Run the board.');
});

test('a literal JobPosting and a page without one still behave as before', () => {
  assert.equal(parseTaleoDetail(block({ '@type': 'JobPosting', description: 'Plain role' })), 'Plain role');
  assert.equal(parseTaleoDetail(block({ '@type': 'Organization', name: 'Acme' })), '');
});
