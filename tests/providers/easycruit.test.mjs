// tests/providers/easycruit.test.mjs — providers/easycruit.mjs (EasyCruit vacancy-list XML export).
//
// Run:  node --test tests/providers/easycruit.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import easycruit, { tenantFromUrl, parseEasycruitList } from '../../providers/easycruit.mjs';

const EXPORT = 'https://acme.easycruit.com/export/xml/vacancy/list.xml';
const entry = { name: 'Acme', careers_url: 'https://acme.easycruit.com/index.html?iso=gb' };

/** One vacancy in the export's shape (unused elements left out). */
function vacancy({ id = '1001', start = '2026-12-01', versions, departments } = {}) {
  const vs = versions ?? [{ lang: 'en', title: 'Production Planner &amp; Coordinator', location: 'Exampletown', country: 'Norway', extent: 'Full-time' }];
  const ds = departments ?? [{ id: '7', name: 'Operations', url: `https://acme.easycruit.com/vacancy/${id}/7` }];
  return `<Vacancy id="${id}" date_start="${start}" date_end="2027-01-31" reference_number="" date_modified="2026-12-01 10:00:00"><Versions>${vs.map((v) => `<Version language="${v.lang}"><Title>${v.title}</Title><TitleHeading/><Location>${v.location}</Location><Region>${v.country ? `<Country id="1" name="${v.country}"><County id="2">X</County></Country>` : ''}</Region><Categories><Item type="position-type" id="5">IT</Item>${v.extent ? `<Item type="extent" id="x">${v.extent}</Item>` : ''}</Categories></Version>`).join('')}</Versions><Departments>${ds.map((d) => `<Department id="${d.id}"><Name>${d.name}</Name><VacancyURL>${d.url}</VacancyURL><ApplicationURL>https://acme.easycruit.com/vacancy/application/${id}/${d.id}</ApplicationURL></Department>`).join('')}</Departments></Vacancy>`;
}

const list = (...vs) => `<?xml version="1.0" encoding="UTF-8"?>\n<VacancyList generated="2026-12-09T03:59:37" xmlns="urn:EasyCruit">${vs.join('')}</VacancyList>`;

/** A ctx whose fetchText answers `body` (or throws it) and records calls. */
function makeCtx(body, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    async fetchText(url, opts) { calls.push({ url, opts }); if (body instanceof Error) throw body; return body; },
    ...extra,
  };
}

test('provider id', () => {
  assert.equal(easycruit.id, 'easycruit');
});

test('detect() claims any link on a <tenant>.easycruit.com host and rebuilds the export URL', () => {
  assert.deepEqual(easycruit.detect(entry), { url: EXPORT });
  assert.deepEqual(easycruit.detect({ name: 'A', careers_url: 'https://ACME.easycruit.com/vacancy/1001/7' }), { url: EXPORT });
  assert.deepEqual(easycruit.detect({ name: 'A', api: 'https://acme.easycruit.com:443/x?y#z' }), { url: EXPORT });
});

test('detect() rejects other hosts, http, spoofing, credentials, the bare vendor host and junk, without throwing', () => {
  const none = [
    { name: 'X', careers_url: 'https://careers.example.com/index.html' },
    { name: 'X', careers_url: 'http://acme.easycruit.com/' },
    { name: 'X', careers_url: 'https://acme.easycruit.com.evil.example/' },
    { name: 'X', careers_url: 'https://evil.example/acme.easycruit.com/' },
    { name: 'X', careers_url: 'https://user:pw@acme.easycruit.com/' },
    { name: 'X', careers_url: 'https://easycruit.com/' },
    { name: 'X', careers_url: 'https://www.easycruit.com/' },
    { name: 'X', careers_url: 'https://a.b.easycruit.com/' },
    { name: 'X', careers_url: 'not a url' },
    { name: 'X', careers_url: null },
    { name: 'X', careers_url: 7 },
    { name: 'X' },
    null,
    undefined,
  ];
  for (const e of none) assert.equal(easycruit.detect(e), null, JSON.stringify(e));
  assert.equal(tenantFromUrl(undefined), null);
  // A DNS label holds up to 63 characters; the employer registry admits that many.
  assert.equal(tenantFromUrl(`https://${'a'.repeat(63)}.easycruit.com/`), 'a'.repeat(63));
  assert.equal(tenantFromUrl(`https://${'a'.repeat(64)}.easycruit.com/`), null);
});

test('fetch() reads the export once with redirect: error and maps the vacancies', async () => {
  const ctx = makeCtx(list(vacancy(), vacancy({ id: '1002', versions: [{ lang: 'nb', title: 'Sveiser', location: 'Oslo', country: '', extent: 'Part-time' }], departments: [{ id: '8', name: 'Verksted', url: 'https://acme.easycruit.com/vacancy/1002/8' }] })));
  const jobs = await easycruit.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, EXPORT);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].title, 'Production Planner & Coordinator', 'entities are decoded');
  assert.equal(jobs[0].url, 'https://acme.easycruit.com/vacancy/1001/7');
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(jobs[0].location, 'Exampletown, Norway');
  assert.equal(jobs[0].department, 'Operations');
  assert.equal(jobs[0].postedAt, Date.UTC(2026, 11, 1));
  assert.equal(jobs[0].language, 'en');
  assert.equal(jobs[0].employmentType, 'full_time');
  assert.equal(jobs[1].location, 'Oslo');
  assert.equal(jobs[1].language, 'nb');
  assert.equal(jobs[1].employmentType, 'part_time');
});

test('the country is not repeated when the place already names it, and an unknown extent leaves employmentType off', () => {
  const [a, b] = parseEasycruitList(list(
    vacancy({ id: '1', versions: [{ lang: 'en', title: 'A', location: 'Oslo, Norway', country: 'Norway', extent: 'Permanent' }] }),
    vacancy({ id: '2', versions: [{ lang: 'en', title: 'B', location: '', country: 'Norway' }] }),
  ), 'acme', 'X');
  assert.equal(a.location, 'Oslo, Norway');
  assert.equal('employmentType' in a, false);
  assert.equal(b.location, 'Norway');
});

test('the first version and the first department are used', () => {
  const [job] = parseEasycruitList(list(vacancy({
    versions: [{ lang: 'nb', title: 'Første', location: 'Oslo' }, { lang: 'en', title: 'Second', location: 'Oslo' }],
    departments: [{ id: '7', name: 'One', url: 'https://acme.easycruit.com/vacancy/1001/7' }, { id: '8', name: 'Two', url: 'https://acme.easycruit.com/vacancy/1001/8' }],
  })), 'acme', 'X');
  assert.equal(job.title, 'Første');
  assert.equal(job.url, 'https://acme.easycruit.com/vacancy/1001/7');
});

test('a posting on another easycruit.com label is kept; other hosts, http and missing parts are dropped; duplicates collapse', () => {
  const jobs = parseEasycruitList(list(
    vacancy({ id: '1', versions: [{ lang: 'en', title: 'Kept on alias', location: 'X' }], departments: [{ id: '7', name: 'D', url: 'https://alias-co.easycruit.com/vacancy/1/7' }] }),
    vacancy({ id: '2', versions: [{ lang: 'en', title: 'Foreign', location: 'X' }], departments: [{ id: '7', name: 'D', url: 'https://evil.example/vacancy/2/7' }] }),
    vacancy({ id: '3', versions: [{ lang: 'en', title: 'Plain http', location: 'X' }], departments: [{ id: '7', name: 'D', url: 'http://acme.easycruit.com/vacancy/3/7' }] }),
    vacancy({ id: '4', versions: [{ lang: 'en', title: 'Spoof', location: 'X' }], departments: [{ id: '7', name: 'D', url: 'https://acme.easycruit.com.evil.example/vacancy/4/7' }] }),
    vacancy({ id: '5', versions: [{ lang: 'en', title: ' ', location: 'X' }] }),
    vacancy({ id: '6', departments: [] }),
    vacancy({ id: '7', versions: [] }),
    vacancy({ id: '8', versions: [{ lang: 'en', title: 'Twice', location: 'X' }], departments: [{ id: '7', name: 'D', url: 'https://acme.easycruit.com/vacancy/8/7' }] }),
    vacancy({ id: '8', versions: [{ lang: 'en', title: 'Twice again', location: 'X' }], departments: [{ id: '7', name: 'D', url: 'https://acme.easycruit.com/vacancy/8/7' }] }),
  ), 'acme', 'X');
  assert.deepEqual(jobs.map((j) => j.title), ['Kept on alias', 'Twice']);
});

test('an empty <VacancyList/> is an empty board; any other body throws, naming what arrived', async () => {
  assert.deepEqual(await easycruit.fetch(entry, makeCtx(list())), []);
  assert.deepEqual(await easycruit.fetch(entry, makeCtx('<?xml version="1.0"?>\n<VacancyList xmlns="urn:EasyCruit"/>')), []);
  await assert.rejects(easycruit.fetch(entry, makeCtx('<html><body>Not found</body></html>')), /expected a <VacancyList> document, got: \[<html><body>Not found<\/body><\/html>\]/);
  await assert.rejects(easycruit.fetch(entry, makeCtx('')), /unexpected response for acme/);
  await assert.rejects(easycruit.fetch(entry, makeCtx({ a: 1 })), /got: \[object\]/);
});

test('the tenant is checked before any request', async () => {
  const ctx = makeCtx(list());
  await assert.rejects(easycruit.fetch({ name: 'A', careers_url: 'https://careers.example.com/' }, ctx), /no <tenant>\.easycruit\.com link/);
  await assert.rejects(easycruit.fetch({ name: 'A' }, ctx), /no <tenant>\.easycruit\.com link/);
  assert.equal(ctx.calls.length, 0);
});

test('listingIdentity: provider / tenant / payload vacancy id; absent when the id is unusable', () => {
  const jobs = parseEasycruitList(list(
    vacancy({ id: '3674489' }),
    vacancy({ id: '0', departments: [{ id: '7', name: 'D', url: 'https://acme.easycruit.com/vacancy/0/7' }] }),
    vacancy({ id: '', departments: [{ id: '7', name: 'D', url: 'https://acme.easycruit.com/vacancy/x/7' }] }),
  ), 'acme', 'X');
  assert.deepEqual(jobs[0].listingIdentity, { ats_provider: 'easycruit', board_slug: 'acme', posting_id: '3674489' });
  for (const j of jobs.slice(1)) assert.equal('listingIdentity' in j, false);
});

test('listingIdentity: the same vacancy at a second URL is already seen (scan.mjs dedup)', async () => {
  const { isOfferSeen, markOfferSeen } = await import('../../scan.mjs');
  const [row] = parseEasycruitList(list(vacancy()), 'acme', 'X');
  const [moved] = parseEasycruitList(list(vacancy({ departments: [{ id: '9', name: 'D', url: 'https://acme.easycruit.com/vacancy/1001/9' }] })), 'acme', 'X');
  assert.notEqual(row.url, moved.url);
  const seen = new Set();
  markOfferSeen(row, seen);
  assert.equal(isOfferSeen(moved, seen), true);
});

test('probe: ctx.maxPages issues one request, and a rejection propagates unwrapped', async () => {
  const ctx = makeCtx(list(vacancy()), { maxPages: 1 });
  await easycruit.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  const boom = Object.assign(new Error('budget reached'), { name: 'ProbePageBudgetReached', status: 599 });
  await assert.rejects(easycruit.fetch(entry, makeCtx(boom, { maxPages: 1 })), (e) => e === boom);
});

test('a padded vacancy id keeps the posting but gets no listingIdentity', () => {
  const xml = list(vacancy({ id: '3674489' })).replace('id="3674489"', 'id=" 3674489 "');
  const [job] = parseEasycruitList(xml, 'acme', 'X');
  assert.equal(job.title.length > 0, true);
  assert.equal('listingIdentity' in job, false);
});

test('repeated vacancy openers without closers are rejected in linear time', () => {
  const t0 = Date.now();
  const xml = `<VacancyList>${'<Vacancy id="123">'.repeat(40000)}</VacancyList>`;
  assert.throws(() => parseEasycruitList(xml, 'acme', 'X'), /malformed export/);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
});

test('a vacancy opened again before its closer is rejected, not silently read as one', () => {
  assert.throws(() => parseEasycruitList('<VacancyList><Vacancy id="1"><Vacancy id="2"></Vacancy></VacancyList>', 'acme', 'X'), /malformed export/);
});

test('a title with a length-changing lower-case (dotted capital I) keeps later offsets aligned', () => {
  const xml = list(vacancy({ id: '1', versions: [{ lang: 'en', title: 'İlan', location: 'Oslo', country: 'Norway' }] }), vacancy({ id: '2' }));
  const jobs = parseEasycruitList(xml, 'acme', 'X');
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].title, 'İlan');
  assert.equal(jobs[0].location.startsWith('Oslo'), true);
});

test('language versions: the default first; ranked ones follow with preferred_languages; all with dedupIncludeLanguage', () => {
  const xml = list(vacancy({ versions: [
    { lang: 'nb', title: 'Produksjonsplanlegger', location: 'Oslo' },
    { lang: 'en', title: 'Production Planner', location: 'Oslo' },
    { lang: 'sv', title: 'Produktionsplanerare', location: 'Oslo' },
  ] }));
  assert.deepEqual(parseEasycruitList(xml, 'acme', 'X').map((j) => j.language), ['nb']);
  const rank = (l) => ({ en: 0 })[l] ?? -1;
  const ranked = parseEasycruitList(xml, 'acme', 'X', { preferredLanguageRank: rank });
  assert.deepEqual(ranked.map((j) => [j.language, j.title]), [['nb', 'Produksjonsplanlegger'], ['en', 'Production Planner']]);
  const all = parseEasycruitList(xml, 'acme', 'X', { allLanguages: true });
  assert.deepEqual(all.map((j) => j.language), ['nb', 'en', 'sv']);
});

test('fetch passes the scan language options to the parser', async () => {
  const xml = list(vacancy({ versions: [{ lang: 'nb', title: 'A', location: 'Oslo' }, { lang: 'en', title: 'B', location: 'Oslo' }] }));
  const jobs = await easycruit.fetch(entry, makeCtx(xml, { preferredLanguageRank: (l) => (l === 'en' ? 0 : -1) }));
  assert.deepEqual(jobs.map((j) => j.language), ['nb', 'en']);
  const all = await easycruit.fetch(entry, makeCtx(xml, { dedupIncludeLanguage: true }));
  assert.equal(all.length, 2);
});
