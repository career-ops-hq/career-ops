import assert from 'node:assert/strict';
import { pass, fail } from '../helpers.mjs';
import flatchr, { parseFlatchrResponse } from '../../providers/flatchr.mjs';

console.log('\nProvider — flatchr');

const entry = { name: 'Acme', careers_url: 'https://careers.flatchr.io/company/acme' };
const docUrl = 'https://careers.flatchr.io/company/acme.json';

const vacancy = (over = {}) => ({
  id: 'AbC123xyz',
  slug: 'abc123xyz-test-engineer',
  reference: 'REF-1',
  title: 'Test &amp; QA Engineer',
  description: '<p>Build things &amp; test them.</p>',
  mission: '<ul><li>Mission</li></ul>',
  profile: '<p>Profile</p>',
  language: 'fr_FR',
  created_at: '2026-10-29T16:19:02.267Z',
  address: { locality: 'Toulouse', administrative_area_level_1: 'Occitanie', country: 'France' },
  ...over,
});
const doc = (...vs) => ({ items: vs.map((v) => ({ id: 'row', published: true, vacancy: v })) });

async function check(label, run) {
  try {
    await run();
    pass(label);
  } catch (error) {
    fail(`${label} — ${error.message}`);
  }
}

function stubCtx(body) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      if (typeof body === 'function') return body(url, opts);
      return body;
    },
  };
}

await check('id is flatchr', () => assert.equal(flatchr.id, 'flatchr'));

await check('detect claims careers.flatchr.io company URLs (with or without language and .json)', () => {
  for (const careers_url of [
    'https://careers.flatchr.io/company/acme',
    'https://careers.flatchr.io/company/acme/',
    'https://careers.flatchr.io/fr/company/acme/vacancy/x/',
    'https://careers.flatchr.io/company/acme.json',
  ]) assert.deepEqual(flatchr.detect({ name: 'A', careers_url }), { url: docUrl }, careers_url);
  assert.deepEqual(flatchr.detect({ name: 'A', api: docUrl }), { url: docUrl });
});

await check('detect rejects other hosts, non-https, no slug, malformed and non-string URLs', () => {
  for (const careers_url of [
    'http://careers.flatchr.io/company/acme',
    'https://careers.flatchr.io.evil.example/company/acme',
    'https://evil.example/company/acme',
    'https://careers.flatchr.io/',
    'https://careers.flatchr.io/company/',
    'https://u:p@careers.flatchr.io/company/acme',
    'nope',
    '',
    null,
    7,
  ]) assert.equal(flatchr.detect({ name: 'A', careers_url }), null, String(careers_url));
  assert.equal(flatchr.detect({}), null);
  assert.equal(flatchr.detect(null), null);
});

await check('fetch normalizes a vacancy and passes redirect:error', async () => {
  const ctx = stubCtx(doc(vacancy()));
  const jobs = await flatchr.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, docUrl);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 1);
  const [j] = jobs;
  assert.equal(j.title, 'Test & QA Engineer');
  assert.equal(j.url, 'https://careers.flatchr.io/company/acme/vacancy/abc123xyz-test-engineer/');
  assert.equal(j.company, 'Acme');
  assert.equal(j.location, 'Toulouse, Occitanie, France');
  assert.deepEqual(j.locations, ['Toulouse, Occitanie, France']);
  assert.equal(j.description, 'Build things & test them. Mission Profile');
  assert.equal(j.postedAt, Date.parse('2026-10-29T16:19:02.267Z'));
  assert.equal(j.requisitionId, 'REF-1');
  assert.equal(j.language, 'fr-FR');
});

await check('listingIdentity is the exact triple; missing or padded ids omit it', () => {
  const rows = parseFlatchrResponse(doc(vacancy(), vacancy({ id: ' pad ', slug: 's2' }), vacancy({ id: undefined, slug: 's3' })), 'acme', 'Acme');
  assert.deepEqual(rows[0].listingIdentity, { ats_provider: 'flatchr', board_slug: 'acme', posting_id: 'AbC123xyz' });
  assert.equal('listingIdentity' in rows[1], false);
  assert.equal('listingIdentity' in rows[2], false);
});

await check('malformed rows are skipped, unpublished rows dropped, bad dates leave postedAt off', () => {
  const rows = parseFlatchrResponse({
    items: [null, 'x', { vacancy: vacancy({ title: '' }) }, { published: false, vacancy: vacancy({ slug: 'hidden' }) }, { vacancy: vacancy({ created_at: 'nope', slug: 'ok' }) }],
  }, 'acme', 'Acme');
  assert.equal(rows.length, 1);
  assert.equal('postedAt' in rows[0], false);
});

await check('an empty items[] is [] but any other envelope throws naming what it got', async () => {
  assert.deepEqual(await flatchr.fetch(entry, stubCtx({ items: [] })), []);
  for (const body of [{}, { items: null }, { items: {} }, { results: [] }, '', 'x', null, 5]) {
    await assert.rejects(() => flatchr.fetch(entry, stubCtx(body)), /flatchr: unexpected response/);
  }
  await assert.rejects(() => flatchr.fetch(entry, stubCtx({ jobs: [] })), /got: \[jobs\]/);
});

await check('an untrusted host throws before any request', async () => {
  const ctx = stubCtx(doc());
  await assert.rejects(() => flatchr.fetch({ name: 'X', careers_url: 'https://evil.example/company/acme' }, ctx), /flatchr: cannot derive/);
  assert.equal(ctx.calls.length, 0);
});

await check('probe: ctx.maxPages issues one request and a rejection propagates unwrapped', async () => {
  const ctx = stubCtx(doc(vacancy()));
  ctx.maxPages = 1;
  await flatchr.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  const boom = Object.assign(new Error('budget'), { status: 400 });
  const bad = stubCtx(() => { throw boom; });
  bad.maxPages = 1;
  await assert.rejects(() => flatchr.fetch(entry, bad), (e) => e === boom);
});
