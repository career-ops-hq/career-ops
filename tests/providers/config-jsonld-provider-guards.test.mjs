// Offline regression tests for providers/_json-ld.mjs, _config-utils.mjs,
// eploy.mjs, applicantpro.mjs, and paylocity.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isJobPosting } from '../../providers/_json-ld.mjs';
import { boundedPositiveInt, intInRange } from '../../providers/_config-utils.mjs';
import { parseEployDetail } from '../../providers/eploy.mjs';
import { parseDetail as parseApplicantProDetail } from '../../providers/applicantpro.mjs';
import { resolveBoardUrl } from '../../providers/paylocity.mjs';

test('isJobPosting matches bare, IRI, CURIE, and array @type values', () => {
  assert.equal(isJobPosting({ '@type': 'JobPosting' }), true);
  assert.equal(isJobPosting({ '@type': 'https://schema.org/JobPosting' }), true);
  assert.equal(isJobPosting({ '@type': 'http://schema.org/JobPosting' }), true);
  assert.equal(isJobPosting({ '@type': 'schema:JobPosting' }), true);
  assert.equal(isJobPosting({ '@type': ['Thing', ' https://schema.org/JobPosting '] }), true);
  assert.equal(isJobPosting({ '@type': 'Organization' }), false);
  assert.equal(isJobPosting({ '@type': 'https://schema.org/Person' }), false);
});

test('intInRange and boundedPositiveInt fall back on blank, null, or boolean inputs', () => {
  for (const blank of [undefined, null, '', '   ', true, false]) {
    assert.equal(intInRange(blank, 25, 1, 100), 25, `intInRange(${JSON.stringify(blank)})`);
    assert.equal(boundedPositiveInt(blank, 50, 100), 50, `boundedPositiveInt(${JSON.stringify(blank)})`);
  }
  assert.equal(intInRange(0, 25, 1, 100), 1);
  assert.equal(intInRange(150, 25, 1, 100), 100);
  assert.equal(boundedPositiveInt(0, 50, 100), 50);
  assert.equal(boundedPositiveInt(150, 50, 100), 100);
  assert.equal(boundedPositiveInt(30, 50, 100), 30);
});

test('eploy parseEployDetail handles apostrophes in meta descriptions, entity titles, and IRI JSON-LD', () => {
  const legacyHtml = `<meta name="description" content="Lead Acme's AI platform &amp; teams globally.">`;
  assert.equal(parseEployDetail(legacyHtml).description, "Lead Acme's AI platform & teams globally.");

  const ldHtml = `<script type="application/ld+json">
    {"@type":"https://schema.org/JobPosting","title":"R&amp;D &amp; ML Lead","description":"<p>Build models.</p>"}
  </script>`;
  const parsed = parseEployDetail(ldHtml);
  assert.equal(parsed.title, 'R&D & ML Lead');
  assert.equal(parsed.description, 'Build models.');
});

test('applicantpro parseDetail supports schema.org IRI @type and decodes HTML entities in titles', () => {
  const html = `<script type="application/ld+json">
    {"@context":"https://schema.org","@graph":[{"@type":"https://schema.org/JobPosting","title":"Security &amp; Cloud Engineer","description":"<p>Own cloud security.</p>"}]}
  </script>`;
  const detail = parseApplicantProDetail(html);
  assert.equal(detail.title, 'Security & Cloud Engineer');
  assert.equal(detail.description, 'Own cloud security.');
});

test('paylocity resolveBoardUrl ignores whitespace api strings and rejects embedded credentials', () => {
  const guid = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const expected = `https://recruiting.paylocity.com/Recruiting/Jobs/All/${guid}`;
  assert.equal(
    resolveBoardUrl({ api: '   ', careers_url: expected }),
    expected,
  );
  assert.equal(
    resolveBoardUrl({ careers_url: `https://user:pass@recruiting.paylocity.com/Recruiting/Jobs/All/${guid}` }),
    null,
  );
});
