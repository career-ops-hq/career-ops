import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/internshala.mjs';

const LISTING = 'https://internshala.com/jobs_ajax/page-1';
const FOREIGN = 'https://boards-api.greenhouse.io/v1/boards/acme/jobs';

test('detect falls back to a valid internshala api when careers_url is another provider', () => {
  assert.deepEqual(provider.detect({ api: 'https://internshala.com/jobs', careers_url: FOREIGN }), { url: LISTING });
});

test('detect falls back to a valid internshala api when careers_url is malformed or the internships board', () => {
  assert.deepEqual(provider.detect({ api: 'https://internshala.com/jobs', careers_url: 'not a url' }), { url: LISTING });
  assert.deepEqual(
    provider.detect({ api: 'https://internshala.com/jobs', careers_url: 'https://internshala.com/internships' }),
    { url: LISTING },
  );
});

test('a valid internshala careers_url still wins, and api-only entries still detect', () => {
  assert.deepEqual(
    provider.detect({ api: 'https://internshala.com/jobs_ajax/page-2', careers_url: 'https://internshala.com/jobs' }),
    { url: LISTING },
  );
  assert.deepEqual(provider.detect({ api: 'https://internshala.com/jobs' }), { url: LISTING });
});

test('an entry with no valid internshala candidate is not detected', () => {
  assert.equal(provider.detect({ api: 'https://example.com/jobs', careers_url: FOREIGN }), null);
  assert.equal(provider.detect({}), null);
});
