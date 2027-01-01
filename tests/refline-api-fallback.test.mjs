import test from 'node:test';
import assert from 'node:assert/strict';
import refline, { resolveBoard, searchUrl } from '../providers/refline.mjs';

const BOARD = 'https://apply.refline.ch/273855/search.html';
const WSL_URL = searchUrl('https://apply.refline.ch', '273855');

// `api` and `careers_url` are validated independently: one unusable field must
// not hide a valid Refline careers_url on the same entry.
test('detect falls back to a valid careers_url when api is not a Refline host', () => {
  assert.deepEqual(
    refline.detect({ api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: BOARD }),
    { url: WSL_URL },
  );
});

test('detect falls back to a valid careers_url when api is malformed', () => {
  assert.deepEqual(refline.detect({ api: 'not a url', careers_url: BOARD }), { url: WSL_URL });
});

test('a valid Refline api still wins over careers_url', () => {
  assert.deepEqual(resolveBoard({ api: 'https://apply.refline.ch/673276/search.html', careers_url: BOARD }), {
    origin: 'https://apply.refline.ch',
    tenant: '673276',
  });
});

test('a Refline api without a tenant id falls back to a careers_url that has one', () => {
  assert.deepEqual(resolveBoard({ api: 'https://apply.refline.ch/', careers_url: BOARD }), {
    origin: 'https://apply.refline.ch',
    tenant: '273855',
  });
});

test('no valid candidate still returns null', () => {
  assert.equal(refline.detect({ api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: 'https://acme.example/careers' }), null);
  assert.equal(refline.detect({ api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs' }), null);
  assert.equal(resolveBoard({ api: 'not a url', careers_url: 'https://apply.refline.ch/abc/search.html' }), null);
});
