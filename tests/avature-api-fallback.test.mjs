import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/avature.mjs';
const GOOD = 'https://acme.avature.net/careers/SearchJobs';
const EMPTY = '<div class="list-controls list-controls--top"></div>';
const capture = async (entry) => {
  const seen = [];
  const jobs = await provider.fetch(entry, { sleep: async () => {}, fetchText: async (url) => { seen.push(url); return EMPTY; } });
  return { jobs, seen };
};
test('foreign api does not hide a valid careers_url from detect', () => {
  const entry = { name: 'X', api: 'https://api.example.com/jobs', careers_url: GOOD };
  assert.deepEqual(provider.detect(entry), { url: GOOD });
});
test('malformed or non-string api does not hide a valid careers_url', async () => {
  const bad = { name: 'X', api: 'not a url', careers_url: GOOD };
  assert.deepEqual(provider.detect(bad), { url: GOOD });
  assert.deepEqual((await capture(bad)).seen, [`${GOOD}?jobOffset=0`]);
  const nonString = { name: 'X', api: ['x'], careers_url: GOOD };
  assert.deepEqual(provider.detect(nonString), { url: GOOD });
  assert.deepEqual((await capture(nonString)).seen, [`${GOOD}?jobOffset=0`]);
});
test('valid api still wins and invalid input returns null', () => {
  const other = 'https://other.avature.net/careers/SearchJobs';
  assert.deepEqual(provider.detect({ api: other, careers_url: GOOD }), { url: other });
  assert.equal(provider.detect({ api: 'https://api.example.com/jobs' }), null);
  assert.equal(provider.detect({ careers_url: 'not a url' }), null);
  assert.equal(provider.detect({}), null);
});
