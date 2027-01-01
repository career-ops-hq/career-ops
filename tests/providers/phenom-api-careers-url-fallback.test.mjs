// tests/providers/phenom-api-careers-url-fallback.test.mjs
// A malformed or non-http(s) `api` must not hide a valid `careers_url`.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const phModule = await import(new URL('../../providers/phenom.mjs', import.meta.url).href);
const phenom = phModule.default;
const { resolveConfig } = phModule;

const CAREERS = 'https://careers.exampleco.com';

test('resolveConfig falls through to careers_url when api is malformed or not http(s)', () => {
  for (const api of [
    'not a url',
    'ftp://careers.exampleco.com',
    'https://user:pass@careers.exampleco.com',
    42,
  ]) {
    const cfg = resolveConfig({ api, careers_url: CAREERS });
    assert.ok(cfg, `expected a config for api=${JSON.stringify(api)}`);
    assert.equal(cfg.origin, CAREERS);
    assert.equal(cfg.widgetsApi, `${CAREERS}/widgets`);
  }
});

test('resolveConfig still prefers a valid api and applies the phenom block', () => {
  const cfg = resolveConfig({
    api: 'https://careers.api-example.com',
    careers_url: CAREERS,
    phenom: { lang: 'de_de', country: 'Germany', urlPrefix: 'de/de' },
  });
  assert.equal(cfg.origin, 'https://careers.api-example.com');
  assert.equal(cfg.widgetsApi, 'https://careers.api-example.com/widgets');
  assert.equal(cfg.lang, 'de_de');
  assert.equal(cfg.urlPrefix, 'de/de');
  assert.equal(resolveConfig({ api: 'not a url', careers_url: 'ftp://careers.exampleco.com' }), null);
});

test('fetch posts to the origin from careers_url when api is unusable', async () => {
  let calledUrl = '';
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url) => {
      calledUrl = url;
      return { refineSearch: { status: 200, totalHits: 0, data: { jobs: [] } } };
    },
  };
  const jobs = await phenom.fetch({ name: 'ExampleCo', api: 'not a url', careers_url: CAREERS }, ctx);
  assert.equal(calledUrl, `${CAREERS}/widgets`);
  assert.equal(jobs.length, 0);
});
