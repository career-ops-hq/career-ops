import test from 'node:test';
import assert from 'node:assert/strict';
import provider, { resolveEntryListUrl } from '../providers/computrabajo.mjs';

const BASE = 'https://co.computrabajo.com/trabajo-de-sistemas';

// `api` and `careers_url` are validated independently: one unusable field must
// not hide a valid Computrabajo careers_url on the same entry.
test('detect falls back to a valid careers_url when api is not a Computrabajo host', () => {
  assert.deepEqual(
    provider.detect({ api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: BASE }),
    { url: BASE },
  );
});

test('detect falls back to a valid careers_url when api is malformed', () => {
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: BASE }), { url: BASE });
});

test('a valid Computrabajo api still wins over careers_url', () => {
  const other = 'https://mx.computrabajo.com/trabajo-de-ingeniero';
  assert.deepEqual(provider.detect({ api: other, careers_url: BASE }), { url: other });
});

test('resolveEntryListUrl falls back past an unusable api value', () => {
  assert.equal(
    resolveEntryListUrl({ api: 'https://acme.example/careers', careers_url: BASE })?.href,
    BASE,
  );
});

test('no valid candidate still returns null and fetch throws the first validation error', async () => {
  assert.equal(provider.detect({ api: 'https://acme.example/careers', careers_url: 'https://evil.example/x' }), null);
  assert.equal(provider.detect({ api: 'https://acme.example/careers' }), null);
  await assert.rejects(
    provider.fetch({ name: 'X', careers_url: 'https://evil.example/trabajo' }, { fetchText: async () => '' }),
    /not a Computrabajo country host/,
  );
});

test('non-string candidates are ignored, never coerced', async () => {
  assert.equal(provider.detect({ careers_url: ['https://co.computrabajo.com/'] }), null);
  assert.equal(provider.detect({ careers_url: 42 }), null);
  assert.equal(provider.detect({ api: ['https://co.computrabajo.com/'] }), null);
  assert.equal(resolveEntryListUrl({ api: ['https://co.computrabajo.com/'] }), null);
  await assert.rejects(
    provider.fetch({ name: 'X', careers_url: ['https://co.computrabajo.com/'] }, { fetchText: async () => '' }),
    /no URL provided/,
  );
});

test('a non-string api does not block fallback to a valid string careers_url', () => {
  assert.deepEqual(
    provider.detect({ api: ['https://co.computrabajo.com/'], careers_url: BASE }),
    { url: BASE },
  );
});
