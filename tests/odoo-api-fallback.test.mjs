import test from 'node:test';
import assert from 'node:assert/strict';
import odoo from '../providers/odoo.mjs';

const CAREERS = 'https://exampleco.odoo.com/jobs';
const GREENHOUSE = 'https://boards-api.greenhouse.io/v1/boards/acme/jobs';

// `api` and `careers_url` are validated independently: one unusable field must
// not hide a valid Odoo careers_url on the same entry.
test('detect falls back to a valid careers_url when api is not an Odoo tenant', () => {
  assert.deepEqual(odoo.detect({ api: GREENHOUSE, careers_url: CAREERS }), { url: CAREERS });
});

test('detect falls back to a valid careers_url when api is malformed', () => {
  assert.deepEqual(odoo.detect({ api: 'not a url', careers_url: CAREERS }), { url: CAREERS });
});

test('a valid Odoo api still resolves the tenant', () => {
  assert.deepEqual(odoo.detect({ api: 'https://exampleco.odoo.com/', careers_url: CAREERS }), { url: CAREERS });
  assert.deepEqual(
    odoo.detect({ api: 'https://otherco.odoo.com/' }),
    { url: 'https://otherco.odoo.com/jobs' },
  );
});

test('two different Odoo tenants on one entry still return null', () => {
  assert.equal(odoo.detect({ api: 'https://a.odoo.com/', careers_url: 'https://b.odoo.com/' }), null);
});

test('fetch uses the careers_url host when api is unusable (explicit provider)', async () => {
  const asked = [];
  const ctx = { fetchText: async (url) => { asked.push(url); return '<div class="o_website_hr_recruitment"></div>'; } };
  const jobs = await odoo.fetch(
    { name: 'ExampleCo', provider: 'odoo', api: 'not a url', careers_url: 'https://jobs.exampleco.com/careers' },
    ctx,
  );
  assert.deepEqual(jobs, []);
  assert.equal(asked[0], 'https://jobs.exampleco.com/jobs');
});
