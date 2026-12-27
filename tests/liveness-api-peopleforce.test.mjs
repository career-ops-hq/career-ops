// tests/liveness-api-peopleforce.test.mjs — the PeopleForce rung of the
// liveness ladder and its JD text fetcher.
//
//   200 with this vacancy's id         -> active
//   404 {"error":"Not found"}          -> expired
//   anything else                      -> null, the browser decides
//
// Run:  node --test tests/liveness-api-peopleforce.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveAtsApi, checkLivenessViaApi, classifyPeopleForceVacancy, isAtsPosting, JD_TEXT_API_ATS } from '../liveness-api.mjs';
import { fetchJdViaKnownApi, normalizePeopleForceJob } from '../browser-extract.mjs';

const POSTING = 'https://acme.peopleforce.io/careers/v/235626';
const API = 'https://acme.peopleforce.io/careers/v/235626.json';

const vacancy = (over = {}) => ({
  id: 235626,
  title: 'QA Engineer',
  department: { id: 10, name: 'Engineering' },
  division: null,
  work_type: { id: 20, name: 'Full-time' },
  location: { id: 30, name: 'Warsaw HQ' },
  vacancy_url: 'https://acme.peopleforce.io/careers/v/235626-qa-engineer?source=dou',
  apply_url: 'https://acme.peopleforce.io/careers/v/235626-qa-engineer/a/new?source=dou',
  created_at: 1788437423000,
  description_html: '<div class="trix-content"><p>Test <strong>APIs</strong> &amp; apps for ExampleCo.</p><ul><li>Playwright</li></ul></div>',
  description_plain: 'Test APIs & apps for ExampleCo.\n\n* Playwright',
  ...over,
});

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function withFetch(mock, run) {
  const previous = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await run(); } finally { globalThis.fetch = previous; }
}

test('every posting URL form resolves to the per-vacancy API on the same tenant', () => {
  for (const url of [
    POSTING,
    `${POSTING}/`,
    'https://acme.peopleforce.io/careers/v/235626-qa-engineer?source=dou',
    'https://ACME.peopleforce.io/careers/v/235626-qa-engineer',
    'https://acme.peopleforce.io/careers/v/235626-qa-engineer/a/new?source=dou',
  ]) {
    const resolved = resolveAtsApi(url);
    assert.equal(resolved?.ats, 'peopleforce', url);
    assert.equal(resolved.apiUrl, API, url);
    assert.deepEqual(resolved.parts, { tenant: 'acme', id: '235626' }, url);
  }
  assert.ok(JD_TEXT_API_ATS.has('peopleforce'));
});

test('board pages, the product host and lookalike hosts do not resolve', () => {
  for (const url of [
    'https://acme.peopleforce.io/careers',
    'https://acme.peopleforce.io/careers.json',
    'https://acme.peopleforce.io/careers/v/0',
    'https://acme.peopleforce.io/careers/v/abc-qa',
    'https://acme.peopleforce.io/careers/v/235626/a/new/extra',
    'https://app.peopleforce.io/careers/v/235626',
    'https://peopleforce.io/careers/v/235626',
    'https://acme.peopleforce.io.evil.test/careers/v/235626',
    'https://evilpeopleforce.io/careers/v/235626',
    'http://acme.peopleforce.io/careers/v/235626',
  ]) {
    assert.equal(isAtsPosting(url), false, url);
  }
});

test('an open vacancy answers active; the request refuses redirects', async () => {
  const calls = [];
  const verdict = await withFetch(async (url, opts) => {
    calls.push([String(url), opts.redirect, opts.headers.accept]);
    return json(vacancy());
  }, () => checkLivenessViaApi(POSTING));
  assert.equal(verdict.result, 'active');
  assert.equal(verdict.code, 'peopleforce_api_ok');
  assert.deepEqual(calls, [[API, 'error', 'application/json']]);
});

test('a closed vacancy answers expired', async () => {
  const verdict = await withFetch(async () => json({ error: 'Not found' }, 404), () => checkLivenessViaApi(POSTING));
  assert.equal(verdict.result, 'expired');
  assert.equal(verdict.code, 'peopleforce_not_found');
});

test('another id, other bodies and other answers stay inconclusive', async () => {
  for (const [body, status] of [
    [vacancy({ id: 999 }), 200],
    [vacancy({ title: '' }), 200],
    [{ error: 'Something else' }, 404],
    [{}, 404],
    [{}, 410],
    [{}, 500],
  ]) {
    const verdict = await withFetch(async () => json(body, status), () => checkLivenessViaApi(POSTING));
    assert.equal(verdict, null, `${status} ${JSON.stringify(body).slice(0, 40)}`);
  }
  const html = await withFetch(async () => new Response('<html>Not found</html>', { status: 404 }), () => checkLivenessViaApi(POSTING));
  assert.equal(html, null);
  // An unknown tenant redirects to /404; redirect:'error' rejects the request.
  const rejected = await withFetch(async () => { throw new TypeError('redirect'); }, () => checkLivenessViaApi(POSTING));
  assert.equal(rejected, null);
});

test('classifyPeopleForceVacancy is pure on its inputs', () => {
  assert.equal(classifyPeopleForceVacancy(null, '235626', 200), null);
  assert.equal(classifyPeopleForceVacancy(vacancy(), '235626', 200).result, 'active');
  assert.equal(classifyPeopleForceVacancy(vacancy({ id: '235626' }), '235626', 200).result, 'active');
  assert.equal(classifyPeopleForceVacancy({ error: 'Not found' }, '235626', 404).result, 'expired');
});

test('normalizePeopleForceJob shapes the JD and rejects another vacancy', () => {
  const jd = normalizePeopleForceJob(vacancy(), '235626', POSTING);
  assert.equal(jd.url, POSTING);
  assert.equal(jd.title, 'QA Engineer');
  assert.match(jd.text, /Location: Warsaw HQ/);
  assert.match(jd.text, /Job type: Full-time/);
  assert.match(jd.text, /Department: Engineering/);
  assert.doesNotMatch(jd.text, /Division:/);
  const withDivision = normalizePeopleForceJob(vacancy({ location: { id: 31, name: 'Remote' }, division: { id: 40, name: 'LATAM' } }), '235626', POSTING);
  assert.match(withDivision.text, /Location: Remote\n.*\nDepartment: Engineering\nDivision: LATAM\n/);
  assert.match(jd.text, /Posted: 2026-/);
  assert.match(jd.text, /Test APIs & apps for ExampleCo\./);
  assert.match(jd.text, /Playwright/);
  const bare = normalizePeopleForceJob(vacancy({ location: null, work_type: null, department: null, created_at: null }), '235626', POSTING);
  assert.doesNotMatch(bare.text, /Location:|Job type:|Department:|Division:|Posted:/);
  assert.equal(normalizePeopleForceJob(vacancy(), '999', POSTING), null);
  assert.equal(normalizePeopleForceJob(vacancy({ description_plain: '' }), '235626', POSTING), null);
  assert.equal(normalizePeopleForceJob(null, '235626', POSTING), null);
});

test('fetchJdViaKnownApi reads the JD through the per-vacancy API', async () => {
  const calls = [];
  const jd = await withFetch(async (url, opts) => {
    calls.push([String(url), opts.redirect]);
    return json(vacancy());
  }, () => fetchJdViaKnownApi(POSTING));
  assert.equal(jd.ats, 'peopleforce');
  assert.equal(jd.title, 'QA Engineer');
  assert.match(jd.text, /Test APIs/);
  assert.deepEqual(calls, [[API, 'error']]);

  const gone = await withFetch(async () => json({ error: 'Not found' }, 404), () => fetchJdViaKnownApi(POSTING));
  assert.equal(gone, null);
});
