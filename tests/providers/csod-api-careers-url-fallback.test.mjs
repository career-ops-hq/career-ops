// tests/providers/csod-api-careers-url-fallback.test.mjs
// A malformed or foreign `api` must not hide a valid `careers_url`.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const csodModule = await import(new URL('../../providers/csod.mjs', import.meta.url).href);
const csod = csodModule.default;
const { resolveConfig } = csodModule;

const CAREERS = 'https://career-ohb.csod.com/ux/ats/careersite/4/home?c=career-ohb';

test('resolveConfig falls through to careers_url when api is foreign, malformed or http', () => {
  for (const api of [
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
    'not a url',
    'http://career-ohb.csod.com/ux/ats/careersite/4/home?c=career-ohb',
    'https://career-ohb.csod.com/other/path',
    42,
  ]) {
    const cfg = resolveConfig({ api, careers_url: CAREERS });
    assert.ok(cfg, `expected a config for api=${JSON.stringify(api)}`);
    assert.equal(cfg.siteId, 4);
    assert.equal(cfg.origin, 'https://career-ohb.csod.com');
    assert.equal(cfg.homeUrl, CAREERS);
    assert.equal(cfg.searchApi, 'https://career-ohb.csod.com/services/x/career-site/v1/search');
  }
});

test('resolveConfig still prefers a valid api over careers_url and rejects when neither is usable', () => {
  const cfg = resolveConfig({ api: 'https://career-other.csod.com/ux/ats/careersite/7/home?c=career-other', careers_url: CAREERS });
  assert.equal(cfg.siteId, 7);
  assert.equal(resolveConfig({ api: 'https://careers.example.com/x', careers_url: 'https://careers.example.com/y' }), null);
  assert.equal(resolveConfig({ api: 'not a url', careers_url: 'http://career-ohb.csod.com/ux/ats/careersite/4/home?c=career-ohb' }), null);
});

test('detect returns the careers_url when api is unusable, and validates the candidate it picks', () => {
  assert.deepEqual(csod.detect({ api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: CAREERS }), { url: CAREERS });
  assert.deepEqual(csod.detect({ api: 'not a url', careers_url: CAREERS }), { url: CAREERS });
  assert.deepEqual(
    csod.detect({ api: 'https://career-other.csod.com/ux/ats/careersite/7/home?c=career-other', careers_url: CAREERS }),
    { url: 'https://career-other.csod.com/ux/ats/careersite/7/home?c=career-other' },
  );
  assert.equal(csod.detect({ api: 'https://evil.com/x.csod.com/ux/ats/careersite/4/home', careers_url: 'https://careers.example.com/x' }), null);
});

test('fetch reads the careersite named by careers_url when api is unusable', async () => {
  let homeUrl = '';
  const ctx = {
    sleep: async () => {},
    fetchText: async (url) => { homeUrl = url; return '{"token":"tok.abc"}'; },
    fetchJson: async () => ({ data: { totalCount: 1, requisitions: [{ requisitionId: 1, displayJobTitle: 'Analyst', postingEffectiveDate: '7/3/2026', locations: [] }] } }),
  };
  const jobs = await csod.fetch({ name: 'OHB', api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: CAREERS }, ctx);
  assert.equal(homeUrl, CAREERS);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://career-ohb.csod.com/ux/ats/careersite/4/home/requisition/1?c=career-ohb');
});
