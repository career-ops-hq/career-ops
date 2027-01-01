import { test } from 'node:test';
import assert from 'node:assert/strict';
import recman, { resolveOrigin } from '../../providers/recman.mjs';

const CAREERS = 'https://acme.recman.io/jobs';
const WANT = { origin: 'https://acme.recman.io', host: 'acme.recman.io' };

test('resolveOrigin validates each candidate so a bad api does not hide a valid careers_url', () => {
  for (const api of [
    'not a url',
    'http://acme.recman.io',
    'https://evil.example/acme.recman.io/',
    'https://www.recman.io',
    'https://user:pw@acme.recman.io/',
    '   ',
  ]) {
    assert.deepEqual(resolveOrigin({ api, careers_url: CAREERS }), WANT, api);
  }
});

test('detect() and fetch() keep reading the valid careers_url when api is not a Recman board', async () => {
  const entry = { name: 'Acme', api: 'https://evil.example/jobs', careers_url: CAREERS };
  assert.deepEqual(recman.detect(entry), { url: 'https://acme.recman.io/sitemap.xml' });
  const calls = [];
  const ctx = {
    sleep: async () => {},
    fetchText: async (url) => {
      calls.push(url);
      return '<?xml version="1.0"?><urlset></urlset>';
    },
  };
  assert.deepEqual(await recman.fetch(entry, ctx), []);
  assert.equal(calls[0], 'https://acme.recman.io/sitemap.xml');
});

test('a valid api still takes precedence and two invalid candidates give null', () => {
  assert.deepEqual(resolveOrigin({ api: 'https://alpha.recman.no', careers_url: 'https://beta.recman.io' }), {
    origin: 'https://alpha.recman.no',
    host: 'alpha.recman.no',
  });
  assert.equal(resolveOrigin({ api: 'https://evil.example', careers_url: 'https://evil.example' }), null);
});
