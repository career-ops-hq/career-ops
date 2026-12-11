// Rows without a usable title or URL are skipped; valid neighbors stay.
// All responses are fictional fixtures; fetchJson never makes a network request.
import assert from 'node:assert/strict';
import { pass, fail } from '../helpers.mjs';
import provider from '../../providers/smartrecruiters.mjs';

const entry = { name: 'Example Labs', careers_url: 'https://careers.smartrecruiters.com/ExampleLabs42' };
const good = { id: '111', name: 'Research Engineer' };
const credentialRef = 'https://user:pw@api.smartrecruiters.com/v1/companies/ExampleLabs42/postings/222';

async function check(label, fn) {
  try { await fn(); pass(label); } catch (e) { fail(`${label}: ${e.message}`); }
}

const fetchRows = (content) => provider.fetch(entry, { fetchJson: async () => ({ content }) });

await check('SmartRecruiters skips a row whose name is not a string', async () => {
  const jobs = await fetchRows([{ id: '123', name: 42 }, good]);
  assert.deepEqual(jobs.map((j) => j.title), ['Research Engineer']);
});

await check('SmartRecruiters skips a row whose name is blank', async () => {
  const jobs = await fetchRows([{ id: '123', name: '   ' }, good]);
  assert.equal(jobs.length, 1);
});

await check('SmartRecruiters skips a named row with no id and a rejected ref', async () => {
  const jobs = await fetchRows([{ name: 'No Id Role', ref: credentialRef }, good]);
  assert.deepEqual(jobs.map((j) => j.title), ['Research Engineer']);
});

await check('SmartRecruiters keeps the id fallback when the ref is rejected', async () => {
  const jobs = await fetchRows([{ id: '222', name: 'Fallback Role', ref: credentialRef }]);
  assert.equal(jobs.length, 1);
  assert.match(jobs[0].url, /^https:\/\/jobs\.smartrecruiters\.com\/ExampleLabs42\/222-fallback-role$/);
});

await check('SmartRecruiters returns the trimmed title', async () => {
  const jobs = await fetchRows([{ id: '9', name: '  Padded Role  ' }]);
  assert.equal(jobs[0].title, 'Padded Role');
});
