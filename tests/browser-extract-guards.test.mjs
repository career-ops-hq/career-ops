// Regression coverage for browser-extract.mjs normalizers and CLI flag parsing:
// - normalizeListing honors max <= 0 without pushing an off-by-one item
// - parseArgs ignores blank/whitespace --max values instead of coercing to 0
// - normalizeJd skips whitespace-only DOM titles and decodes entities in jsonLdTitle fallback
// - normalizeHireHiveJob validates publishedDate bounds and ms-vs-sec units without RangeError
// - normalizeAshbyJob falls back to descriptionHtml when descriptionPlain is empty
// - compactText avoids splitting UTF-16 surrogate pairs at the truncation boundary
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compactText,
  normalizeAshbyJob,
  normalizeHibobJob,
  normalizeHireHiveJob,
  normalizeJd,
  normalizeListing,
  parseArgs,
} from '../browser-extract.mjs';

test('normalizeListing returns empty jobs when max is 0 or negative', () => {
  const anchors = [{ href: 'https://example.com/jobs/1', label: 'Senior Backend Engineer' }];
  assert.deepEqual(normalizeListing(anchors, 'https://example.com/careers', 0), {
    url: 'https://example.com/careers',
    jobs: [],
  });
  assert.deepEqual(normalizeListing(anchors, 'https://example.com/careers', -5), {
    url: 'https://example.com/careers',
    jobs: [],
  });
});

test('parseArgs treats blank numeric flags as unset rather than 0', () => {
  assert.equal(parseArgs(['https://example.com/careers', '--max', '']).max, 200);
  assert.equal(parseArgs(['https://example.com/careers', '--max', '   ']).max, 200);
  assert.equal(parseArgs(['https://example.com/careers', '--max=']).max, 200);
  assert.equal(parseArgs(['https://example.com/careers', '--max', '0']).max, 0);
});

test('normalizeJd falls back past whitespace DOM titles and decodes JSON-LD title entities', () => {
  const jd = normalizeJd({
    title: '   \n\t  ',
    jsonLdTitle: 'Staff Engineer &amp; Architect',
    jsonLdDescription: '<p>Design core distributed systems across regions.</p>',
  }, 'https://example.com/jobs/1');
  assert.equal(jd.title, 'Staff Engineer & Architect');
});

test('normalizeJd keeps literal angle-bracket text in a JSON-LD title fallback and decodes nested entities', () => {
  const title = (jsonLdTitle) => normalizeJd({ title: '', jsonLdTitle, jsonLdDescription: '<p>Body text here.</p>' }, 'https://example.com/jobs/2').title;
  assert.equal(title('Engineer <C++>'), 'Engineer <C++>');
  assert.equal(title('Engineer &lt;C++&gt; &amp; Tools'), 'Engineer <C++> & Tools');
  assert.equal(title('R&amp;amp;D Lead'), 'R&D Lead');
  assert.equal(title(undefined), '');
  assert.equal(title('  Staff\n  Engineer  '), 'Staff Engineer');
});

test('compactText backs off high surrogates so truncation never emits lone surrogates', () => {
  const truncated = compactText('abc😀def', 4);
  assert.equal(truncated, 'abc…');
  assert.equal(compactText('hello', 0), '');
});

test('normalizeHireHiveJob guards publishedDate bounds and supports ms timestamps safely', () => {
  const postingUrl = 'https://my.hirehive.io/acme/jobs/123/engineer';
  assert.doesNotThrow(() => normalizeHireHiveJob({
    id: '123',
    title: 'Engineer',
    description: { text: 'Build systems.' },
    publishedDate: 1e20,
  }, '123', postingUrl));

  const zeroEpoch = normalizeHireHiveJob({
    id: '123',
    title: 'Engineer',
    description: { text: 'Build systems.' },
    publishedDate: 0,
  }, '123', postingUrl);
  assert.ok(!zeroEpoch.text.includes('1970-01-01'));

  const msEpoch = normalizeHireHiveJob({
    id: '123',
    title: 'Engineer',
    description: { text: 'Build systems.' },
    publishedDate: Date.UTC(2026, 5, 15),
  }, '123', postingUrl);
  assert.ok(msEpoch.text.includes('Posted: 2026-06-15'));
});

test('normalizeAshbyJob falls back to descriptionHtml and normalizeHibobJob ignores non-finite salary bounds', () => {
  const ashbyJob = normalizeAshbyJob({
    jobs: [{
      id: 'job-1',
      title: 'Platform Engineer',
      descriptionPlain: '   ',
      descriptionHtml: '<p>Build resilient pipelines &amp; APIs.</p>',
    }],
  }, 'job-1', 'https://jobs.ashbyhq.com/acme/job-1');
  assert.equal(ashbyJob?.text, 'Build resilient pipelines & APIs.');

  const hibobJob = normalizeHibobJob({
    data: {
      jobAd: {
        title: 'Security Engineer',
        jobDescription: {
          '/jobDescription/description': { value: '<p>Protect cloud infra.</p>' },
          '/jobDescription/payTransparencyMinSalary': { value: 120000 },
          '/jobDescription/payTransparencyMaxSalary': { value: Infinity },
          '/jobDescription/payTransparencySalaryCurrency': { value: 'USD' },
        },
      },
    },
  }, 'https://acme.careers.hibob.com/jobs/1');
  assert.ok(hibobJob?.text.includes('Salary: 120,000 USD'));
  assert.ok(!hibobJob?.text.includes('∞'));
});
