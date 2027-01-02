// HiringRoom's /portal/jobs JSON-LD parser compared `@type` to the exact
// string 'JobPosting'. schema.org permits an array of types and IRI/CURIE
// forms, and the shared isJobPosting() helper already accepts them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHiringRoomJobs } from '../../providers/hiringroom.mjs';

const ORIGIN = 'https://acme.hiringroom.com';

function pageWith(items) {
  const ld = { '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: items };
  return `<script type="application/ld+json">${JSON.stringify(ld)}</script>`;
}

test('a JobPosting whose @type is an array is kept', () => {
  const html = pageWith([
    {
      '@type': 'ListItem',
      position: 1,
      item: {
        '@type': ['JobPosting', 'Thing'],
        title: 'Array Typed Role',
        url: 'https://acme.hiringroom.com/jobs/get_vacancy/aaa111',
      },
    },
  ]);
  const jobs = parseHiringRoomJobs(html, ORIGIN, 'Acme');
  assert.deepEqual(jobs.map((j) => j.title), ['Array Typed Role']);
});

test('a JobPosting with an IRI @type is kept while non-postings are skipped', () => {
  const html = pageWith([
    {
      '@type': 'ListItem',
      position: 1,
      item: {
        '@type': 'http://schema.org/JobPosting',
        title: 'IRI Typed Role',
        url: 'https://acme.hiringroom.com/jobs/get_vacancy/bbb222',
      },
    },
    {
      '@type': 'ListItem',
      position: 2,
      item: {
        '@type': 'Organization',
        title: 'Not a vacancy',
        url: 'https://acme.hiringroom.com/jobs/get_vacancy/ccc333',
      },
    },
  ]);
  const jobs = parseHiringRoomJobs(html, ORIGIN, 'Acme');
  assert.deepEqual(jobs.map((j) => j.title), ['IRI Typed Role']);
});
