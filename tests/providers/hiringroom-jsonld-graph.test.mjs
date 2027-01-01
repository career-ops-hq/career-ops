// The /portal/jobs listing JSON-LD can wrap its ItemList in `@graph` (common
// SEO plugin output) or in a top-level array. parseJsonLdJobs only read a
// top-level `data.itemListElement`, so those pages scanned as empty; the
// shared flattenJsonLd helper finds the ItemList at either depth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHiringRoomJobs } from '../../providers/hiringroom.mjs';

const ORIGIN = 'https://acme.hiringroom.com';
const ID = 'a'.repeat(24);
const ID2 = 'b'.repeat(24);

function posting(id, title) {
  return {
    '@type': 'JobPosting',
    title,
    url: `http://acme.hiringroom.com/jobs/get_vacancy/${id}`,
    datePosted: '2026-12-20',
    jobLocation: { '@type': 'Place', address: { addressLocality: 'La Plata', addressRegion: 'Buenos Aires', addressCountry: 'Argentina' } },
  };
}

function pageWith(data) {
  return `<html><head><script type="application/ld+json">${JSON.stringify(data)}</script></head><body></body></html>`;
}

test('reads an ItemList wrapped in @graph', () => {
  const html = pageWith({
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebSite', name: 'Acme' },
      { '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', position: 1, item: posting(ID, 'Data Engineer') }] },
    ],
  });
  const jobs = parseHiringRoomJobs(html, ORIGIN, 'Acme');
  assert.deepEqual(jobs.map((j) => j.title), ['Data Engineer']);
  assert.equal(jobs[0].url, `${ORIGIN}/jobs/get_vacancy/${ID}`);
  assert.equal(jobs[0].location, 'La Plata, Buenos Aires, Argentina');
});

test('reads an ItemList inside a top-level JSON-LD array', () => {
  const html = pageWith([
    { '@context': 'https://schema.org', '@type': 'Organization', name: 'Acme' },
    { '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', position: 1, item: posting(ID2, 'Platform Engineer') }] },
  ]);
  const jobs = parseHiringRoomJobs(html, ORIGIN, 'Acme');
  assert.deepEqual(jobs.map((j) => j.title), ['Platform Engineer']);
  assert.equal(jobs[0].url, `${ORIGIN}/jobs/get_vacancy/${ID2}`);
});

test('reads every ItemList in the same document', () => {
  const html = pageWith({
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', item: posting(ID, 'Role A') }] },
      { '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', item: posting(ID2, 'Role B') }] },
    ],
  });
  const jobs = parseHiringRoomJobs(html, ORIGIN, 'Acme');
  assert.deepEqual(jobs.map((j) => j.title), ['Role A', 'Role B']);
});
