// coverage-check proposes a careers_url for a missed posting. It must name the
// board the posting is on: an EU Lever posting belongs to the EU board, and an
// iCIMS portal keeps its own host whatever its subdomain is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atsFromUrl, careersUrlFor } from '../coverage-check.mjs';
import lever from '../providers/lever.mjs';
import icims from '../providers/icims.mjs';

const suggest = (url) => careersUrlFor(atsFromUrl(url));

test('an EU Lever posting gets the EU board', () => {
  assert.equal(suggest('https://jobs.eu.lever.co/acme/0f1e2d3c-1234'), 'https://jobs.eu.lever.co/acme');
  assert.equal(suggest('https://api.eu.lever.co/v0/postings/acme'), 'https://jobs.eu.lever.co/acme');
  assert.equal(lever.detect({ careers_url: suggest('https://jobs.eu.lever.co/acme/0f1e2d3c-1234') }).url,
    'https://api.eu.lever.co/v0/postings/acme');
});

test('a US Lever posting still gets the US board', () => {
  assert.equal(suggest('https://jobs.lever.co/acme/0f1e2d3c-1234'), 'https://jobs.lever.co/acme');
  assert.equal(suggest('https://api.lever.co/v0/postings/acme'), 'https://jobs.lever.co/acme');
});

test('an iCIMS posting keeps its portal host', () => {
  for (const host of ['jobs-acme.icims.com', 'uscareers-acme.icims.com', 'acme.icims.com', 'careers-acme.icims.com']) {
    const got = suggest(`https://${host}/jobs/1234/engineer/job`);
    assert.equal(got, `https://${host}/jobs`);
    assert.equal(new URL(icims.detect({ careers_url: got }).url).hostname, host);
  }
});

test('a board with no host falls back to the canonical iCIMS host', () => {
  assert.equal(careersUrlFor({ ats: 'icims', slug: 'acme' }), 'https://careers-acme.icims.com/jobs');
  assert.equal(careersUrlFor({ ats: 'lever', slug: 'acme' }), 'https://jobs.lever.co/acme');
});

// Lever board ids are case-sensitive: api.lever.co/v0/postings/AIFund answers
// and /aifund is a 404. The proposed careers_url keeps the id as the posting
// URL wrote it; the lowercase slug stays the comparison key.
test('a mixed-case Lever board keeps its case', () => {
  const target = atsFromUrl('https://jobs.lever.co/AIFund/3699a783-917b-478d-9f65-d7cffd99fab2');
  assert.equal(target.slug, 'aifund');
  assert.equal(careersUrlFor(target), 'https://jobs.lever.co/AIFund');
  assert.equal(lever.detect({ careers_url: careersUrlFor(target) }).url, 'https://api.lever.co/v0/postings/AIFund');
  assert.equal(suggest('https://api.lever.co/v0/postings/AIFund'), 'https://jobs.lever.co/AIFund');
  assert.equal(suggest('https://jobs.eu.lever.co/AcmeEU/0f1e2d3c-1234'), 'https://jobs.eu.lever.co/AcmeEU');
});

// jobs.ashbyhq.com/hippocratic%20ai answers only with the space encoded.
test('an Ashby board id with a space stays encoded', () => {
  const target = atsFromUrl('https://jobs.ashbyhq.com/hippocratic%20ai/c8e7cb17-1934-499d-8f0b-7a5976a8ffd2');
  assert.equal(target.slug, 'hippocratic ai');
  assert.equal(careersUrlFor(target), 'https://jobs.ashbyhq.com/hippocratic%20ai');
  assert.equal(suggest('https://api.ashbyhq.com/posting-api/job-board/hippocratic%20ai'), 'https://jobs.ashbyhq.com/hippocratic%20ai');
});
