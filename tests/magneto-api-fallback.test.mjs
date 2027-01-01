import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/magneto.mjs';

const BASE = 'https://www.magneto365.com/co/trabajos/buscar/tecnologia';

// `api` and `careers_url` are validated independently: one unusable field must
// not hide a valid magneto365 careers_url on the same entry.
test('detect falls back to a valid careers_url when api is not a magneto365.com host', () => {
  assert.deepEqual(
    provider.detect({ api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: BASE }),
    { url: BASE },
  );
});

test('detect falls back to a valid careers_url when api is malformed', () => {
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: BASE }), { url: BASE });
});

test('a valid magneto api still wins over careers_url', () => {
  const other = 'https://www.magneto365.com/co/trabajos/buscar/diseno';
  assert.deepEqual(provider.detect({ api: other, careers_url: BASE }), { url: other });
});

test('fetch reads careers_url when api belongs to another provider', async () => {
  const urls = [];
  const ctx = {
    sleep: async () => {},
    fetchText: async (url, opts) => { urls.push({ url, opts }); return '<html><body></body></html>'; },
  };
  const jobs = await provider.fetch(
    { name: 'Magneto365', api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: BASE },
    ctx,
  );
  assert.deepEqual(jobs, []);
  assert.equal(urls[0].url, `${BASE}?paginator[page]=1`);
});

test('no valid candidate still returns null and fetch throws the first validation error', async () => {
  assert.equal(provider.detect({ api: 'https://acme.example/careers', careers_url: 'https://evil.example/co/trabajos' }), null);
  assert.equal(provider.detect({ api: 'https://acme.example/careers' }), null);
  await assert.rejects(
    provider.fetch({ name: 'X', careers_url: 'https://evil.example/co/trabajos' }, { fetchText: async () => '' }),
    /not a magneto365.com host/,
  );
});
