import { test } from 'node:test';
import assert from 'node:assert/strict';
import prevueaps from '../providers/prevueaps.mjs';

test('detect() reads careers_url when api is not a prevueaps tenant', () => {
  for (const api of [
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
    'not a url',
    'http://examplecoca.prevueaps.ca/jobs/',
    'https://example.com/careers',
  ]) {
    assert.deepEqual(
      prevueaps.detect({ name: 'ExampleCo', api, careers_url: 'https://examplecoca.prevueaps.ca/jobs/' }),
      { url: 'https://examplecoca.prevueaps.ca/jobs/' },
      api,
    );
  }
});

test('a valid tenant api still wins over careers_url', () => {
  assert.deepEqual(
    prevueaps.detect({ name: 'ExampleCo', api: 'https://other.prevueaps.ca/jobs/', careers_url: 'https://examplecoca.prevueaps.ca/jobs/' }),
    { url: 'https://other.prevueaps.ca/jobs/' },
  );
});

test('detect() returns null when neither candidate is a tenant', () => {
  assert.equal(prevueaps.detect({ name: 'X', api: 'https://example.com/jobs', careers_url: 'https://examplecoca.prevueaps.ca.evil.example/' }), null);
  assert.equal(prevueaps.detect({ name: 'X', api: 42, careers_url: '' }), null);
  assert.equal(prevueaps.detect(null), null);
});

test('fetch() reads the careers_url tenant when api is a foreign URL', async () => {
  const urls = [];
  const jobs = await prevueaps.fetch(
    { name: 'ExampleCo', api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: 'https://examplecoca.prevueaps.ca/jobs/' },
    {
      fetchText: async (url, opts) => {
        urls.push(url);
        assert.equal(opts.redirect, 'error');
        return '<script>fetch("/core/jobs/889?getParams=%7B%7D")</script>';
      },
      fetchJson: async (url, opts) => {
        urls.push(url);
        assert.equal(opts.redirect, 'error');
        return { data: { jobs: [{ title: 'Good Job', jobUrl: 'https://examplecoca.prevueaps.ca/jobs/1' }] } };
      },
    },
  );
  assert.equal(urls[0], 'https://examplecoca.prevueaps.ca/jobs/');
  assert.match(urls[1], /^https:\/\/examplecoca\.prevueaps\.ca\/core\/jobs\/889\?/);
  assert.equal(jobs.length, 1);
});
