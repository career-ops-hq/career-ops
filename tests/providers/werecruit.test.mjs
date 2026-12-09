import assert from 'node:assert/strict';
import { pass, fail } from '../helpers.mjs';
import werecruit, { extractAllOffers, parseWeRecruitOffers } from '../../providers/werecruit.mjs';

console.log('\nProvider — werecruit');

const entry = { name: 'Acme', careers_url: 'https://careers.werecruit.io/en/acme' };
const pageUrl = 'https://careers.werecruit.io/en/acme';

const offer = (slug, over = {}) => ({
  Title: { 'en-gb': `Role ${slug}`, 'fr-fr': `Poste ${slug}` },
  Slug: slug,
  Address_City: 'Rennes',
  Address_Region: 'Bretagne',
  Address_State: 'FR',
  Time: 'FULL',
  PublicationStartDate: '2026-12-08T09:22:52.8204315+00:00',
  DefaultLanguage: 'en-gb',
  Url: `https://careers.werecruit.io/en/acme/offers/role-${slug}`,
  TitleTranslated: `Role ${slug} F/M & more`,
  Id: `00000000-0000-0000-0000-0000000${slug}`,
  ...over,
});
const html = (rows, before = '') => `<html><body>${before}<script type="text/javascript">\n  window.allOffers = ${JSON.stringify(rows)};\n  window.other = [1];</script></body></html>`;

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
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return typeof body === 'function' ? body(url, opts) : body;
    },
  };
}

await check('id is werecruit', () => assert.equal(werecruit.id, 'werecruit'));

await check('detect claims careers.werecruit.io tenant URLs and rebuilds the page URL', () => {
  for (const careers_url of [
    'https://careers.werecruit.io/en/acme',
    'https://careers.werecruit.io/fr/acme/offers/x-123456',
    'https://careers.werecruit.io/en-gb/acme/',
    'https://careers.werecruit.io/acme',
  ]) assert.deepEqual(werecruit.detect({ name: 'A', careers_url }), { url: pageUrl }, careers_url);
});

await check('detect rejects other hosts, non-https, no tenant, malformed and non-string URLs', () => {
  for (const careers_url of [
    'http://careers.werecruit.io/en/acme',
    'https://careers.werecruit.io.evil.example/en/acme',
    'https://evil.example/en/acme',
    'https://careers.werecruit.io/',
    'https://careers.werecruit.io/en',
    'https://u:p@careers.werecruit.io/en/acme',
    'nope',
    '',
    null,
    9,
  ]) assert.equal(werecruit.detect({ name: 'A', careers_url }), null, String(careers_url));
  assert.equal(werecruit.detect(null), null);
});

await check('fetch reads the embedded list, passes redirect:error', async () => {
  const ctx = stubCtx(html([offer('aaaaaa'), offer('bbbbbb', { Url: 'https://careers.werecruit.io/en/acme/offers/role-b' })]));
  const jobs = await werecruit.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, pageUrl);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 2);
  const [j] = jobs;
  assert.equal(j.title, 'Role aaaaaa F/M & more', 'TitleTranslated is plain text in the JSON');
  assert.equal(j.company, 'Acme');
  assert.equal(j.location, 'Rennes, Bretagne, FR');
  assert.equal(j.postedAt, Date.parse('2026-12-08T09:22:52.8204315+00:00'));
  assert.equal(j.employmentType, 'full_time');
  assert.equal(j.language, 'en-gb');
  assert.deepEqual(j.listingIdentity, { ats_provider: 'werecruit', board_slug: 'acme', posting_id: '00000000-0000-0000-0000-0000000aaaaaa' });
});

await check('the title falls back to the default-language title; spontaneous applications and foreign links are dropped', () => {
  const rows = parseWeRecruitOffers([
    offer('c1', { TitleTranslated: undefined }),
    offer('spontaneous-application-c2', { Url: 'https://careers.werecruit.io/en/acme/offers/spontaneous-application-c2' }),
    offer('c3', { Url: 'https://evil.example/offers/x' }),
    offer('c4', { Url: 'http://careers.werecruit.io/en/acme/offers/x' }),
    offer('c5', { Title: {}, TitleTranslated: '' }),
    null,
    offer('c6', { PublicationStartDate: 'bad', Id: undefined }),
  ], 'acme', 'Acme');
  assert.deepEqual(rows.map((r) => r.title), ['Role c1', 'Role c6 F/M & more']);
  assert.equal('postedAt' in rows[1], false);
  assert.equal('listingIdentity' in rows[1], false);
});

await check('a string-aware scan survives brackets inside strings', () => {
  const rows = extractAllOffers(html([offer('d1', { TitleTranslated: 'Dev ] [ "quoted" }' })]));
  assert.equal(rows[0].TitleTranslated, 'Dev ] [ "quoted" }');
});

await check('window.allOffers = [] is an empty board; a missing or broken list throws', async () => {
  assert.deepEqual(await werecruit.fetch(entry, stubCtx(html([]))), []);
  for (const body of ['', '<html>nothing here</html>', '<script>window.allOffers = [{"a":</script>', '<script>window.allOffers = [{"a":1}</script>']) {
    await assert.rejects(() => werecruit.fetch(entry, stubCtx(body)), /werecruit: /);
  }
});

await check('an untrusted host throws before any request', async () => {
  const ctx = stubCtx(html([]));
  await assert.rejects(() => werecruit.fetch({ name: 'X', careers_url: 'https://evil.example/en/acme' }, ctx), /werecruit: cannot derive/);
  assert.equal(ctx.calls.length, 0);
});

await check('probe: ctx.maxPages issues one request and a rejection propagates unwrapped', async () => {
  const ctx = stubCtx(html([offer('e1')]));
  ctx.maxPages = 1;
  await werecruit.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  const boom = Object.assign(new Error('budget'), { status: 400 });
  const bad = stubCtx(() => { throw boom; });
  bad.maxPages = 1;
  await assert.rejects(() => werecruit.fetch(entry, bad), (e) => e === boom);
});
