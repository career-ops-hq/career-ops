// lib/jd-page-fetch.mjs — jobPostingNodes() accepted only the literal
// "JobPosting" @type and one-level @graph, so the closure (validThrough),
// ambiguity and job-identity checks missed postings typed with the schema.org
// IRI/CURIE or nested @graph.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jdFromPageHtml, inspectPage, pageClosureEvidence } from '../lib/jd-page-fetch.mjs';

const sentence = 'You will design, build and operate production services that process customer data safely. ';
const BODY = sentence.repeat(12); // ~170 words, above the 80-word floor
const NOW = Date.parse('2026-11-06T12:00:00Z');

const posting = (over = {}) => ({
  '@context': 'https://schema.org',
  '@type': 'JobPosting',
  title: 'Staff Engineer',
  description: `<p>${BODY}</p>`,
  hiringOrganization: { name: 'Acme' },
  ...over,
});

function page(node, extra = []) {
  const blocks = [node, ...extra]
    .map((o) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`)
    .join('\n');
  return `<html><head>${blocks}</head><body><main>Staff Engineer Remote Apply now</main></body></html>`;
}

test('validThrough closure is detected for a schema.org IRI-typed JobPosting', () => {
  const out = jdFromPageHtml(page(posting({ '@type': 'https://schema.org/JobPosting', validThrough: '2026-10-01T00:00:00Z' })), NOW);
  assert.equal(out?.closed, true);
  assert.match(out.evidence, /validThrough 2026-10-01/);
  assert.equal(out.text, '');
});

test('validThrough closure is detected for a schema:JobPosting CURIE type', () => {
  const out = jdFromPageHtml(page(posting({ '@type': 'schema:JobPosting', validThrough: '2026-10-01T00:00:00Z' })), NOW);
  assert.equal(out?.closed, true);
});

test('a JobPosting in an @graph inside a top-level array is still seen', () => {
  const node = posting({ '@type': 'schema:JobPosting', validThrough: '2026-10-01T00:00:00Z' });
  const html = `<html><head><script type="application/ld+json">${JSON.stringify([{ '@graph': [node] }])}</script></head><body></body></html>`;
  assert.equal(jdFromPageHtml(html, NOW)?.closed, true);
});

test('two IRI-typed JobPostings make the page ambiguous (a listing), not a miss', () => {
  const other = posting({ '@type': 'schema:JobPosting', title: 'Other Job', description: `<p>${BODY} Different.</p>` });
  const res = inspectPage(page(posting({ '@type': 'https://schema.org/JobPosting' }), [other]), NOW, 'https://careers.example.com/job/1');
  assert.equal(res.ambiguous, true);
  assert.equal(res.found, null);
});

test('a JobPosting whose own URL names another job is rejected when its @type is an IRI', () => {
  const html = page(posting({ '@type': 'https://schema.org/JobPosting', url: 'https://careers.example.com/job/2' }));
  const res = inspectPage(html, NOW, 'https://careers.example.com/job/1');
  assert.equal(res.ambiguous, true);
  assert.equal(res.found, null);
});

test('an @type spelling with surrounding whitespace still matches', () => {
  assert.equal(jdFromPageHtml(page(posting({ '@type': ' JobPosting ', validThrough: '2026-10-01T00:00:00Z' })), NOW)?.closed, true);
});

test('literal JobPosting control still reports the posting closed', () => {
  assert.equal(jdFromPageHtml(page(posting({ validThrough: '2026-10-01T00:00:00Z' })), NOW)?.closed, true);
});

test('a JobPosting inside 3,000 nested arrays still returns closure evidence without overflowing', () => {
  const depth = 3000;
  const body = JSON.stringify(posting({ validThrough: '2026-10-01T00:00:00Z' }));
  const html = `<html><head><script type="application/ld+json">${'['.repeat(depth)}${body}${']'.repeat(depth)}</script></head><body></body></html>`;
  const out = jdFromPageHtml(html, NOW);
  assert.equal(out?.closed, true);
  assert.match(out.evidence, /validThrough 2026-10-01/);
  const res = inspectPage(html, NOW);
  assert.equal(res.ambiguous, false);
  assert.equal(res.found?.closed, true);
  assert.match(pageClosureEvidence(html, 'https://careers.example.com/job/1') ?? '', /validThrough 2026-10-01/);
});

test('a JobPosting whose hiringOrganization nests 3,000 parentOrganization objects inside an @graph does not throw', () => {
  const depth = 3000;
  const nested = `${'{"parentOrganization":'.repeat(depth)}{"name":"Acme"}${'}'.repeat(depth)}`;
  const node = `{"@context":"https://schema.org","@type":"JobPosting","title":"Staff Engineer","description":${JSON.stringify(`<p>${BODY}</p>`)},`
    + `"hiringOrganization":${nested},"validThrough":"2026-10-01T00:00:00Z"}`;
  const html = `<html><head><script type="application/ld+json">{"@graph":${node}}</script></head><body><main>Staff Engineer Remote Apply now</main></body></html>`;
  let out;
  assert.doesNotThrow(() => { out = jdFromPageHtml(html, NOW); });
  assert.equal(out?.closed, true);
  assert.match(out.evidence, /validThrough 2026-10-01/);
  const res = inspectPage(html, NOW);
  assert.equal(res.ambiguous, false);
  assert.equal(res.found?.closed, true);
  assert.doesNotThrow(() => pageClosureEvidence(html, 'https://careers.example.com/job/1'));
  assert.match(pageClosureEvidence(html, 'https://careers.example.com/job/1') ?? '', /validThrough 2026-10-01/);
});

test('two postings differing only below the canonicalization depth cap are ambiguous, not deduplicated', () => {
  const deepOrg = (name) => {
    let org = { name };
    for (let i = 0; i < 40; i += 1) org = { parentOrganization: org };
    return org;
  };
  const expired = posting({ hiringOrganization: deepOrg('Old Co'), validThrough: '2020-01-01T00:00:00Z' });
  const live = posting({ hiringOrganization: deepOrg('New Co'), validThrough: '2099-01-01T00:00:00Z' });
  const html = page(expired, [live]);
  const res = inspectPage(html, NOW, 'https://careers.example.com/job/1');
  assert.equal(res.ambiguous, true);
  assert.equal(res.found, null);
  assert.equal(jdFromPageHtml(html, NOW), null);
  assert.equal(pageClosureEvidence(html, 'https://careers.example.com/job/1'), null);
});

test('a single posting with deeply nested fields keeps its closure evidence', () => {
  const deepOrg = (name) => {
    let org = { name };
    for (let i = 0; i < 40; i += 1) org = { parentOrganization: org };
    return org;
  };
  const html = page(posting({ hiringOrganization: deepOrg('Old Co'), validThrough: '2020-01-01T00:00:00Z' }));
  const res = inspectPage(html, NOW, 'https://careers.example.com/job/1');
  assert.equal(res.ambiguous, false);
  assert.equal(res.found?.closed, true);
  assert.match(pageClosureEvidence(html, 'https://careers.example.com/job/1') ?? '', /validThrough 2020-01-01/);
});
