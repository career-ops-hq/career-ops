import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromLdJson } from '../lib/jd-parse.mjs';

const page = (type) => `<html><head><script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@type': type,
  title: 'Platform Engineer',
  description: '<p>Build and run the platform.</p>',
  hiringOrganization: { name: 'Acme' },
})}</script></head><body></body></html>`;

test('fromLdJson reads a JobPosting whose @type is a schema.org IRI or CURIE', () => {
  for (const type of ['https://schema.org/JobPosting', 'http://schema.org/JobPosting', 'schema:JobPosting']) {
    const jd = fromLdJson(page(type));
    assert.ok(jd, `expected a JD for @type ${type}`);
    assert.equal(jd.method, 'ld+json');
    assert.match(jd.text, /Platform Engineer/);
  }
});

test('fromLdJson trims @type entries and reads them inside an array', () => {
  for (const type of [['JobPosting'], ['schema:JobPosting'], ' JobPosting ']) {
    const jd = fromLdJson(page(type));
    assert.ok(jd, `expected a JD for @type ${JSON.stringify(type)}`);
    assert.match(jd.text, /Build and run the platform\./);
  }
});

test('fromLdJson still ignores a node that is not a JobPosting', () => {
  assert.equal(fromLdJson(page('Organization')), null);
  assert.equal(fromLdJson(page('WebPage')), null);
});
