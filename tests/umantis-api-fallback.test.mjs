import test from 'node:test';
import assert from 'node:assert/strict';
import umantis from '../providers/umantis.mjs';

const HOST = 'recruitingapp-1234.de.umantis.com';
const CAREERS = `https://${HOST}/Jobs/1?lang=ger`;
const ALL = `https://${HOST}/Jobs/All`;
const GREENHOUSE = 'https://boards-api.greenhouse.io/v1/boards/acme/jobs';

// `api` and `careers_url` are validated independently: one unusable field must
// not hide a valid Umantis careers_url on the same entry.
test('detect falls back to a valid careers_url when api is not an Umantis tenant', () => {
  assert.deepEqual(umantis.detect({ api: GREENHOUSE, careers_url: CAREERS }), { url: ALL });
});

test('detect falls back to a valid careers_url when api is malformed', () => {
  assert.deepEqual(umantis.detect({ api: 'not a url', careers_url: CAREERS }), { url: ALL });
});

test('a valid Umantis api still resolves the tenant', () => {
  assert.deepEqual(umantis.detect({ api: `https://${HOST}/`, careers_url: CAREERS }), { url: ALL });
  assert.deepEqual(
    umantis.detect({ api: 'https://recruitingapp-77.umantis.com/' }),
    { url: 'https://recruitingapp-77.umantis.com/Jobs/All' },
  );
});

test('two different Umantis tenants on one entry still return null', () => {
  assert.equal(umantis.detect({ api: 'https://recruitingapp-9.de.umantis.com/', careers_url: CAREERS }), null);
});

test('fetch uses the careers_url host when api is unusable (explicit provider)', async () => {
  const asked = [];
  const ctx = { fetchText: async (url) => { asked.push(url); return '<table-navigation></table-navigation>'; } };
  const jobs = await umantis.fetch(
    { name: 'ExampleCo', provider: 'umantis', api: 'not a url', careers_url: 'https://jobs.exampleco.com/careers' },
    ctx,
  );
  assert.deepEqual(jobs, []);
  assert.equal(asked[0], 'https://jobs.exampleco.com/Jobs/All');
});
