// tests/providers/rheinmetall-api-careers-url-fallback.test.mjs
// A malformed or foreign `api` must not hide a valid `careers_url`.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const rmModule = await import(new URL('../../providers/rheinmetall.mjs', import.meta.url).href);
const rheinmetall = rmModule.default;
const { resolveListUrl } = rmModule;

const LIST = 'https://www.rheinmetall.com/en/career/vacancies';

test('resolveListUrl falls through to careers_url when api is foreign, malformed or a bad scheme', () => {
  for (const api of [
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
    'not a url',
    'ftp://www.rheinmetall.com/en/career/vacancies',
    'https://evil.com/x.rheinmetall.com/en/career/vacancies',
    7,
  ]) {
    assert.equal(resolveListUrl({ api, careers_url: LIST }), LIST, `api=${JSON.stringify(api)}`);
  }
});

test('resolveListUrl still prefers a valid api and returns null when neither candidate is usable', () => {
  assert.equal(
    resolveListUrl({ api: 'https://www.rheinmetall.com/de/career/vacancies', careers_url: LIST }),
    'https://www.rheinmetall.com/de/career/vacancies',
  );
  assert.equal(resolveListUrl({ api: 'https://evil.com/x', careers_url: 'https://evil.com/y' }), null);
  assert.equal(resolveListUrl({ api: 'ftp://x', careers_url: 'ftp://www.rheinmetall.com/en/career/vacancies' }), null);
});

test('detect falls back to careers_url when api is unusable', () => {
  assert.deepEqual(rheinmetall.detect({ api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: LIST }), { url: LIST });
  assert.equal(rheinmetall.detect({ api: 'https://evil.com/x', careers_url: 'https://evil.com/y' }), null);
});

test('fetch reads the list at careers_url when api is unusable', async () => {
  const card = (id, title) =>
    '<div class="flex gap-0.5 group">' +
    `<a href="/en/job/slug_${id}/${id}">x</a>` +
    `<div><a href="/en/job/slug_${id}/${id}"><div class="text-sm font-bold md:text-xl mb-2">${title}</div></a>` +
    '<div class="flex flex-wrap mr-6"> Rheinmetall AG | Kassel </div></div></div>';
  const seen = [];
  const ctx = {
    sleep: async () => {},
    fetchText: async (url) => {
      seen.push(url);
      return seen.length === 1 ? `<html>${card(1, 'Engineer')}</html>` : '<html></html>';
    },
  };
  const jobs = await rheinmetall.fetch({ name: 'Rheinmetall', api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: LIST }, ctx);
  assert.equal(seen[0], `${LIST}?page=1`);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Engineer');
});
