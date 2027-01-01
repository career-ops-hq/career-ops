import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../providers/peopleadmin.mjs';
const CAREERS = 'https://exampleuniversity.peopleadmin.com/postings/search';
const expected = { url: 'https://exampleuniversity.peopleadmin.com/postings/all_jobs.atom' };
test('foreign api does not hide a valid careers_url', () => {
  assert.deepEqual(provider.detect({ api: 'https://api.example.com/jobs', careers_url: CAREERS }), expected);
});
test('malformed api does not hide a valid careers_url', () => {
  assert.deepEqual(provider.detect({ api: 'not a url', careers_url: CAREERS }), expected);
});
test('valid tenant api wins and invalid input returns null', () => {
  assert.deepEqual(provider.detect({ api: 'https://other.peopleadmin.ca/postings', careers_url: CAREERS }), { url: 'https://other.peopleadmin.ca/postings/all_jobs.atom' });
  assert.equal(provider.detect({ api: 'https://api.example.com/jobs' }), null);
  assert.equal(provider.detect({}), null);
});
