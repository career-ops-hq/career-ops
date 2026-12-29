// tests/gmail-asset-urls.test.mjs: the gmail plugin drops page assets.
//
// Job alert emails embed a company logo per job. Those URLs are https, name no
// tracker and sit on the board's own domain, so they reached the pipeline as
// untitled postings. tests/plugins/gmail-url-filter.test.mjs covers trackers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCleanUrl } from '../plugins/gmail/_helpers.mjs';

const kept = (urls) => urls.filter(isCleanUrl);

test('logos, web fonts and static hosts are dropped', () => {
  assert.deepEqual(kept([
    'https://80000hours.org/wp-content/uploads/2023/11/acme-160x160.jpeg',
    'https://example.com/logo.svg?v=2', // a cache-buster after the extension
    'https://example.com/hero.PNG',
    'https://example.com/wp-content/uploads/acme',
    'https://example.com/wp-includes/js/x',
    'https://cdn.example.com/anything', // no extension from here on
    'https://images.example.com/x',
    'https://fonts.googleapis.com/css2?family=Inter',
    'https://fonts.gstatic.com/s/inter',
  ]), []);
});

test('postings that resemble an asset are kept', () => {
  const postings = [
    'https://boards.greenhouse.io/acme/jobs/4384681009?gh_src=js',
    'https://jobs.ashbyhq.com/acme/abc-123',
    'https://jobs.lever.co/acme/b71cd010-d3cf-446c-80fa',
    'https://careers.example.com/static-site-engineer',
    'https://jobs.lever.co/acme/node.js-engineer',
    'https://example.com/jobs/senior-media-buyer',
  ];
  assert.deepEqual(kept(postings), postings);
});

test('http links, trackers and malformed text are dropped', () => {
  assert.deepEqual(kept(['http://example.com/jobs/1', 'https://example.com/click/track', 'not a url']), []);
});
