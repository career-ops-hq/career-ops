// tests/jd-location-text-address.test.mjs — a JobPosting whose jobLocation (or
// Place.address) is plain text loses its Location line.
//
// schema.org allows Place.address to be a Text as well as a PostalAddress, and
// jobLocation may be a bare string. jobLocationLines() read streetAddress and
// the other properties off the value, so a string produced no parts at all and
// the composed JD had no Location line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromLdJson } from '../lib/jd-parse.mjs';

const jobPosting = (over = {}) => ({
  '@context': 'https://schema.org',
  '@type': 'JobPosting',
  title: 'Data Scientist',
  description: '<p>Build models.</p>',
  hiringOrganization: { '@type': 'Organization', name: 'Acme' },
  ...over,
});

const fromPage = (posting) =>
  fromLdJson(`<html><head><script type="application/ld+json">${JSON.stringify(posting)}</script></head></html>`);

test('a plain-text Place.address becomes the Location line', () => {
  const result = fromPage(jobPosting({ jobLocation: { '@type': 'Place', address: 'Austin, TX' } }));
  assert.ok(result);
  assert.match(result.text, /^\*\*Location:\*\* Austin, TX$/m);
});

test('a bare-string jobLocation becomes the Location line', () => {
  const result = fromPage(jobPosting({ jobLocation: 'Austin, TX' }));
  assert.ok(result);
  assert.match(result.text, /^\*\*Location:\*\* Austin, TX$/m);
});

test('a plain-text place is trimmed and kept on one line', () => {
  const result = fromPage(jobPosting({ jobLocation: { '@type': 'Place', address: '  Austin,\n  TX  ' } }));
  assert.ok(result);
  assert.match(result.text, /^\*\*Location:\*\* Austin, TX$/m);
});

test('later plain-text places join the Location line like object places do', () => {
  const result = fromPage(jobPosting({
    jobLocation: [
      { '@type': 'Place', address: { addressLocality: 'Chicago', addressRegion: 'IL' } },
      'Austin, TX',
      'R&amp;D Park',
    ],
  }));
  assert.ok(result);
  assert.match(result.text, /^\*\*Location:\*\* Chicago, IL; Austin, TX; R&D Park$/m);
});

test('repeated encoded plain-text places are deduplicated', () => {
  const result = fromPage(jobPosting({ jobLocation: ['R&amp;amp;D Park', 'R&amp;amp;D Park'] }));
  assert.ok(result);
  assert.match(result.text, /^\*\*Location:\*\* R&amp;amp;D Park$/m);
});

test('a blank plain-text address adds no empty place', () => {
  const result = fromPage(jobPosting({ jobLocation: { '@type': 'Place', address: '   ' } }));
  assert.ok(result);
  assert.doesNotMatch(result.text, /Location/);
});
