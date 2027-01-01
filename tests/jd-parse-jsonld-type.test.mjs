import test from 'node:test';
import assert from 'node:assert/strict';
import { fromLdJson } from '../lib/jd-parse.mjs';

const page = (posting) => `<script type="application/ld+json">${JSON.stringify(posting)}</script>`;
const posting = (type) => ({
  '@context': 'https://schema.org',
  '@type': type,
  title: 'Data Scientist',
  hiringOrganization: { name: 'Acme' },
  description: '<p>Build models on real data.</p>',
  jobLocation: { address: { addressLocality: 'Austin', addressRegion: 'TX' } },
});

for (const type of ['https://schema.org/JobPosting', 'http://schema.org/JobPosting', 'schema:JobPosting', ['https://schema.org/JobPosting']]) {
  test(`fromLdJson reads a JobPosting typed as ${JSON.stringify(type)}`, () => {
    const result = fromLdJson(page(posting(type)));
    assert.ok(result, 'expected the JobPosting to be found');
    assert.equal(result.method, 'ld+json');
    assert.match(result.text, /# Data Scientist/);
    assert.match(result.text, /Build models on real data\./);
    assert.match(result.text, /\*\*Location:\*\* Austin, TX/);
  });
}

test('fromLdJson still reads the literal JobPosting type', () => {
  const result = fromLdJson(page(posting('JobPosting')));
  assert.ok(result);
  assert.match(result.text, /# Data Scientist/);
});
