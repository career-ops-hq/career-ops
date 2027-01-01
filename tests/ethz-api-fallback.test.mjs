import test from 'node:test';
import assert from 'node:assert/strict';
import ethz, { isEthzBoard } from '../providers/ethz.mjs';

const BOARD = 'https://jobs.ethz.ch/';
const EXPECTED = { url: 'https://jobs.ethz.ch/?language=en' };
const GREENHOUSE = 'https://boards-api.greenhouse.io/v1/boards/acme/jobs';

// `api` and `careers_url` are validated independently: one unusable field must
// not hide a valid ETH Zurich careers_url on the same entry.
test('detect falls back to a valid careers_url when api is not an ETH Zurich host', () => {
  assert.equal(isEthzBoard({ api: GREENHOUSE, careers_url: BOARD }), true);
  assert.deepEqual(ethz.detect({ api: GREENHOUSE, careers_url: BOARD }), EXPECTED);
});

test('detect falls back to a valid careers_url when api is malformed', () => {
  assert.equal(isEthzBoard({ api: 'not a url', careers_url: BOARD }), true);
  assert.deepEqual(ethz.detect({ api: 'not a url', careers_url: BOARD }), EXPECTED);
});

test('a valid ETH Zurich api still wins over careers_url', () => {
  assert.equal(isEthzBoard({ api: 'https://jobs.ethz.ch/site/index', careers_url: 'https://acme.example/careers' }), true);
  assert.deepEqual(ethz.detect({ api: 'https://jobs.ethz.ch/site/index', careers_url: 'https://acme.example/careers' }), EXPECTED);
});

test('no valid candidate still returns false and null', () => {
  assert.equal(isEthzBoard({ api: 'https://jobs.ethz.ch.evil.example/', careers_url: 'https://acme.example/careers' }), false);
  assert.equal(ethz.detect({ api: GREENHOUSE }), null);
  assert.equal(ethz.detect({}), null);
});
