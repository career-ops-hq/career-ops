import test from 'node:test';
import assert from 'node:assert/strict';
import concludis from '../providers/concludis.mjs';

const HOST = 'careers.exampleco.example.com';
const PATH = '/prj/lst/0123456789abcdef0123456789abcdef/List.htm';
const BOARD = `https://${HOST}${PATH}`;
const row = (id, title) => `<div onclick="cJobboard.openJob('https://${HOST}/prj/shw/h${id}_0/${id}/Job_${id}.htm');" class="line_0"><span class="headerlink stellenlink">${title}</span></div>`;
const page = (...rows) => `<html><script>cJobboard.init();</script><body>${rows.join('')}</body></html>`;

// `api` and `careers_url` are validated independently: one unusable field must
// not hide a valid concludis careers_url on the same entry.
test('fetch reads careers_url when api belongs to another provider', async () => {
  const urls = [];
  const ctx = { sleep: async () => {}, fetchText: async (url) => { urls.push(url); return page(row(1, 'One')); } };
  const jobs = await concludis.fetch(
    { name: 'ExampleCo', api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs', careers_url: BOARD },
    ctx,
  );
  assert.equal(jobs.length, 1);
  assert.equal(urls[0], BOARD);
});

test('fetch reads careers_url when api is malformed or has no board path', async () => {
  const ctx = { sleep: async () => {}, fetchText: async () => page(row(2, 'Two')) };
  assert.equal((await concludis.fetch({ name: 'X', api: 'not a url', careers_url: BOARD }, ctx)).length, 1);
  assert.equal((await concludis.fetch({ name: 'X', api: `https://${HOST}/`, careers_url: BOARD }, ctx)).length, 1);
});

test('a valid concludis api still wins over careers_url', async () => {
  const urls = [];
  const other = `https://${HOST}/prj/lst/fedcba9876543210fedcba9876543210/List.htm`;
  const ctx = { sleep: async () => {}, fetchText: async (url) => { urls.push(url); return page(row(1, 'One')); } };
  await concludis.fetch({ name: 'X', api: other, careers_url: BOARD }, ctx);
  assert.equal(urls[0], other);
});

test('no valid candidate still throws the validation error', async () => {
  const ctx = { fetchText: async () => '', sleep: async () => {} };
  await assert.rejects(concludis.fetch({ name: 'X', careers_url: 'not a url' }, ctx), /invalid careers_url/);
  await assert.rejects(concludis.fetch({ name: 'X' }, ctx), /invalid careers_url/);
  await assert.rejects(concludis.fetch({ name: 'X', api: `http://${HOST}${PATH}`, careers_url: `https://${HOST}/` }, ctx), /HTTPS/);
});
