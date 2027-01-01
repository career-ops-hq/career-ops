import test from 'node:test';
import assert from 'node:assert/strict';
import workable from '../providers/workable.mjs';

const widgetUrl = (slug) => `https://apply.workable.com/api/v1/widget/accounts/${slug}?details=true`;

// `api` and `careers_url` are validated independently: one unusable field must
// not hide a valid Workable careers_url on the same entry.
test('detect falls back to a valid careers_url when api is not a Workable host', () => {
  assert.deepEqual(
    workable.detect({ api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: 'https://apply.workable.com/acme-widgets' }),
    { url: widgetUrl('acme-widgets') },
  );
});

test('detect falls back to a valid careers_url when api is malformed', () => {
  assert.deepEqual(
    workable.detect({ api: 'not a url', careers_url: 'https://apply.workable.com/acme-widgets/jobs' }),
    { url: widgetUrl('acme-widgets') },
  );
});

test('detect falls back to a valid careers_url when api is a Workable share link', () => {
  assert.deepEqual(
    workable.detect({ api: 'https://apply.workable.com/j/801183DB79', careers_url: 'https://apply.workable.com/acme-widgets' }),
    { url: widgetUrl('acme-widgets') },
  );
});

test('a valid Workable api still wins over careers_url', () => {
  assert.deepEqual(
    workable.detect({ api: 'https://apply.workable.com/api/v1/widget/accounts/new-slug?details=true', careers_url: 'https://apply.workable.com/old-slug' }),
    { url: widgetUrl('new-slug') },
  );
});

test('no valid candidate still returns null', () => {
  assert.equal(workable.detect({ api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: 'https://acme.example/careers' }), null);
  assert.equal(workable.detect({ api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs' }), null);
  assert.equal(workable.detect({ careers_url: 'https://apply.workable.com/j/801183DB79' }), null);
});
