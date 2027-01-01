import test from 'node:test';
import assert from 'node:assert/strict';
import empfehlungsbund, { resolveSearchUrl } from '../providers/empfehlungsbund.mjs';

const SEARCH = 'https://en.empfehlungsbund.de/jobs/search?q=java';
const GREENHOUSE = 'https://boards-api.greenhouse.io/v1/boards/acme/jobs';

// `api` and `careers_url` are validated independently: one unusable field must
// not hide a valid Empfehlungsbund careers_url on the same entry.
test('detect and resolveSearchUrl fall back to a valid careers_url when api is not an Empfehlungsbund host', () => {
  const entry = { api: GREENHOUSE, careers_url: SEARCH };
  assert.deepEqual(empfehlungsbund.detect(entry), { url: SEARCH });
  assert.equal(resolveSearchUrl(entry), SEARCH);
});

test('falls back to a valid careers_url when api is malformed', () => {
  const entry = { api: 'not a valid url', careers_url: SEARCH };
  assert.deepEqual(empfehlungsbund.detect(entry), { url: SEARCH });
  assert.equal(resolveSearchUrl(entry), SEARCH);
});

test('a valid api still wins over careers_url', () => {
  const entry = { api: 'https://www.empfehlungsbund.de/jobs/search?q=go', careers_url: SEARCH };
  assert.deepEqual(empfehlungsbund.detect(entry), { url: 'https://www.empfehlungsbund.de/jobs/search?q=go' });
  assert.equal(resolveSearchUrl(entry), 'https://en.empfehlungsbund.de/jobs/search?q=go');
});

test('no valid candidate still returns null', () => {
  assert.equal(empfehlungsbund.detect({ api: 'not a valid url' }), null);
  assert.equal(resolveSearchUrl({ api: GREENHOUSE, careers_url: 'https://acme.example/careers' }), null);
  assert.equal(resolveSearchUrl({ api: 42 }), null);
});
