import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import provider from '../providers/avature.mjs';
import { loadProviders, resolveProvider } from '../providers/_registry.mjs';
const GOOD = 'https://acme.avature.net/careers/SearchJobs';
const EMPTY = '<div class="list-controls list-controls--top"></div>';
const capture = async (entry) => {
  const seen = [];
  const jobs = await provider.fetch(entry, { sleep: async () => {}, fetchText: async (url) => { seen.push(url); return EMPTY; } });
  return { jobs, seen };
};
let loaded;
const allProviders = async () => (loaded ??= await loadProviders(fileURLToPath(new URL('../providers', import.meta.url))));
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
test('a foreign api is not fetched: the URL detect accepted wins', async () => {
  const entry = { name: 'X', api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: GOOD };
  assert.deepEqual(provider.detect(entry), { url: GOOD });
  assert.deepEqual((await capture(entry)).seen, [`${GOOD}?jobOffset=0`]);
});
test('registry -> fetch requests the auto-detected Avature URL, not the foreign api', async () => {
  const entry = { name: 'X', api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: GOOD };
  const hit = resolveProvider(entry, await allProviders());
  assert.equal(hit?.provider?.id, 'avature');
  const seen = [];
  await hit.provider.fetch(entry, { sleep: async () => {}, fetchText: async (url) => { seen.push(url); return EMPTY; } });
  assert.deepEqual(seen, [`${GOOD}?jobOffset=0`]);
});
test('explicit provider: avature keeps a branded-host api override', async () => {
  const branded = 'https://jobs.acme.example.com/careers/SearchJobs';
  const entry = { name: 'X', provider: 'avature', api: branded, careers_url: GOOD };
  assert.equal(resolveProvider(entry, await allProviders())?.provider?.id, 'avature');
  assert.deepEqual((await capture(entry)).seen, [`${branded}?jobOffset=0`]);
});
