// tests/url-key-personio.test.mjs: a Personio tenant serves one board, with the
// same posting ids, on {tenant}.jobs.personio.de and {tenant}.jobs.personio.com.
// postingUrlRelation reads the two hosts as one posting, and still keeps two
// languages, and two tenants with the same id, apart. The key itself is checked
// for the CLI and the web copy in canonical-job-key.test.mjs.
import { pass, fail } from './helpers.mjs';
import assert from 'node:assert/strict';
import { postingUrlRelation } from '../url-key.mjs';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name}: ${e.message}`); } };

const de = 'https://aerowest.jobs.personio.de/job/1234567';
const com = 'https://aerowest.jobs.personio.com/job/1234567';

ok('one posting on the .de and the .com host, same language', () => {
  assert.equal(postingUrlRelation(`${de}?language=de`, `${com}?language=de`), 'same');
  assert.equal(postingUrlRelation(de, com), 'same');
});
ok('two languages across the hosts stay two versions', () => {
  assert.equal(postingUrlRelation(`${de}?language=de`, `${com}?language=en`), 'distinct');
  assert.equal(postingUrlRelation(`${com}?language=en`, de), 'one-sided-language');
});
ok('the same id on another tenant is another posting', () => {
  assert.equal(postingUrlRelation(de, 'https://other.jobs.personio.com/job/1234567'), 'distinct');
});
