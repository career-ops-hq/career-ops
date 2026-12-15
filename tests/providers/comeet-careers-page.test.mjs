// tests/providers/comeet-careers-page.test.mjs — Comeet reads the careers-api
// token from the public careers page, so `careers_url:` alone is enough.
import test from 'node:test';
import assert from 'node:assert/strict';
import comeet, { parseComeetCareersPage, extractComeetToken } from '../../providers/comeet.mjs';

const PAGE = 'https://www.comeet.com/jobs/acme/AB.123';
const TOKEN = '0123456789ABCDEF0123456789';
const API = `https://www.comeet.co/careers-api/2.0/company/AB.123/positions?token=${TOKEN}`;

// The careers page assigns the tenant record to a global on one line; the
// widget script further down reads COMPANY_DATA.token from it.
function pageHtml(record) {
  return [
    '<html><head><script>',
    '       var COMPANY_DATA;',
    `       COMPANY_DATA = ${JSON.stringify(record)};`,
    '       COMPANY_POSITIONS_DATA = [];',
    '       if (COMPANY_DATA) { var widgetParams = { "token": COMPANY_DATA.token }; }',
    '</script></head><body></body></html>',
  ].join('\n');
}
const GOOD_HTML = pageHtml({ name: 'Acme', company_uid: 'AB.123', token: TOKEN, slug: 'acme' });
const POSITIONS = [{ name: 'DevOps Engineer', url_comeet_hosted_page: `${PAGE}/devops-engineer/CD.456`, location: { name: 'Tel Aviv' } }];

function makeCtx({ html = GOOD_HTML, json = POSITIONS, idCache } = {}) {
  const calls = { text: [], json: [] };
  const ctx = {
    fetchText: async (url, opts) => { calls.text.push({ url, opts }); if (html instanceof Error) throw html; return html; },
    fetchJson: async (url, opts) => { calls.json.push({ url, opts }); return json; },
    ...(idCache ? { idCache } : {}),
  };
  return { ctx, calls };
}

function memCache(initial = {}) {
  const store = new Map(Object.entries(initial));
  return { get: (k) => store.get(k), set: (k, v) => store.set(k, v), delete: (k) => store.delete(k), store };
}

test('parseComeetCareersPage reads the tenant from a careers page or a posting under it', () => {
  assert.deepEqual(parseComeetCareersPage(PAGE), { slug: 'acme', uid: 'AB.123' });
  assert.deepEqual(parseComeetCareersPage(`${PAGE}/`), { slug: 'acme', uid: 'AB.123' });
  assert.deepEqual(parseComeetCareersPage(`${PAGE}/devops-engineer/CD.456?ref=x#top`), { slug: 'acme', uid: 'AB.123' });
  assert.deepEqual(parseComeetCareersPage('https://comeet.com/jobs/acme/AB.123'), { slug: 'acme', uid: 'AB.123' });
  // Comeet's documented posting links sit on www.comeet.co and 301 to .com.
  assert.deepEqual(parseComeetCareersPage('https://www.comeet.co/jobs/acme/AB.123/devops-engineer/CD.456'), { slug: 'acme', uid: 'AB.123' });
});

test('parseComeetCareersPage returns null for anything that is not a Comeet careers page', () => {
  for (const raw of [
    'http://www.comeet.com/jobs/acme/AB.123',
    'https://www.comeet.com.evil.example/jobs/acme/AB.123',
    'https://evil.example/www.comeet.com/jobs/acme/AB.123',
    'https://www.comeet.com/jobs/acme',
    'https://www.comeet.com/jobs/acme/not-a-uid',
    'https://www.comeet.com/careers/acme/AB.123',
    'https://www.comeet.com/jobs/ac%2Fme/AB.123',
    'https://user:pw@www.comeet.com/jobs/acme/AB.123',
    'https://www.comeet.com:8443/jobs/acme/AB.123',
    // The careers-api host is not a careers page: only its /jobs/ path is.
    'https://www.comeet.co/careers-api/2.0/company/AB.123/positions?token=ABCDEFGH',
    'https://www.comeet.co.evil.example/jobs/acme/AB.123',
    'https://comeet.co/jobs/acme/AB.123',
    'not a url', '', null, undefined, 42,
  ]) {
    assert.equal(parseComeetCareersPage(raw), null, String(raw));
  }
});

test('detect() claims a careers page and reports it without a token', () => {
  assert.deepEqual(comeet.detect({ name: 'Acme', careers_url: PAGE }), { url: PAGE });
  assert.deepEqual(comeet.detect({ name: 'Acme', careers_url: `${PAGE}/devops-engineer/CD.456` }), { url: PAGE });
  assert.equal(comeet.detect({ name: 'Acme', careers_url: 'https://www.comeet.com/jobs/acme' }), null);
  assert.equal(comeet.detect({ name: 'Acme', careers_url: 'https://example.com/careers' }), null);
});

test('detect() still prefers an explicit api: URL over the careers page', () => {
  const hit = comeet.detect({ name: 'Acme', careers_url: PAGE, api: API });
  assert.equal(hit?.url, 'https://www.comeet.co/careers-api/2.0/company/AB.123/positions?token=REDACTED');
});

test('fetch() reads the token from the careers page, then calls the careers API', async () => {
  const { ctx, calls } = makeCtx();
  const jobs = await comeet.fetch({ name: 'Acme', careers_url: `${PAGE}/devops-engineer/CD.456` }, ctx);
  // The page request inspects a redirect (to name it) and never follows one;
  // the API request refuses redirects outright.
  assert.deepEqual(calls.text, [{ url: PAGE, opts: { redirect: 'manual' } }]);
  assert.deepEqual(calls.json, [{ url: API, opts: { redirect: 'error' } }]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'DevOps Engineer');
  assert.equal(jobs[0].company, 'Acme');
});

test('fetch() with an api: URL never loads the careers page', async () => {
  const { ctx, calls } = makeCtx();
  await comeet.fetch({ name: 'Acme', careers_url: PAGE, api: API }, ctx);
  assert.equal(calls.text.length, 0);
  assert.deepEqual(calls.json, [{ url: API, opts: { redirect: 'error' } }]);
});

test('fetch() keeps a cached token and skips the page', async () => {
  const idCache = memCache({ 'acme/AB.123': { id: TOKEN, checkedAt: new Date().toISOString() } });
  const { ctx, calls } = makeCtx({ idCache });
  await comeet.fetch({ name: 'Acme', careers_url: PAGE }, ctx);
  assert.equal(calls.text.length, 0);
  assert.deepEqual(calls.json, [{ url: API, opts: { redirect: 'error' } }]);
});

test('fetch() caches the token it read from the page', async () => {
  const idCache = memCache();
  const { ctx } = makeCtx({ idCache });
  await comeet.fetch({ name: 'Acme', careers_url: PAGE }, ctx);
  assert.equal(idCache.store.get('acme/AB.123')?.id, TOKEN);
});

test('fetch() throws before the API call when the page carries no usable token', async () => {
  for (const [label, html] of [
    ['no COMPANY_DATA', '<html><body>Comeet</body></html>'],
    ['COMPANY_DATA is not JSON', '       COMPANY_DATA = {broken;\n'],
    ['another tenant', pageHtml({ name: 'Other', company_uid: 'EF.789', token: TOKEN })],
    ['no token', pageHtml({ name: 'Acme', company_uid: 'AB.123' })],
    ['token with unexpected characters', pageHtml({ name: 'Acme', company_uid: 'AB.123', token: 'abc&x=1' })],
  ]) {
    const { ctx, calls } = makeCtx({ html });
    await assert.rejects(comeet.fetch({ name: 'Acme', careers_url: PAGE }, ctx), /^Error: comeet: /, label);
    assert.equal(calls.json.length, 0, `${label}: the careers API must not be called`);
  }
});

test('a failed page load propagates and leaves the careers API alone', async () => {
  const { ctx, calls } = makeCtx({ html: Object.assign(new Error('HTTP 404'), { status: 404 }) });
  await assert.rejects(comeet.fetch({ name: 'Acme', careers_url: PAGE }, ctx), /HTTP 404/);
  assert.equal(calls.json.length, 0);
});

test('an unknown careers page (302 to the Comeet home page) is named, not followed, and drops a cached token', async () => {
  const redirect = Object.assign(new Error('HTTP 302'), { status: 302, location: 'https://www.comeet.com/' });
  const idCache = memCache({ 'acme/AB.123': { id: TOKEN, checkedAt: '2020-01-01T00:00:00.000Z' } });
  const { ctx, calls } = makeCtx({ html: redirect, idCache });
  await assert.rejects(
    comeet.fetch({ name: 'Acme', careers_url: PAGE }, ctx),
    /^Error: comeet: careers page https:\/\/www\.comeet\.com\/jobs\/acme\/AB\.123 redirects to https:\/\/www\.comeet\.com\/; check the slug and uid/,
  );
  assert.equal(calls.text.length, 1);
  assert.equal(calls.json.length, 0);
  assert.equal(idCache.store.has('acme/AB.123'), false);
});

test('fetch() without api: or a careers page names what to set', async () => {
  const { ctx, calls } = makeCtx();
  await assert.rejects(comeet.fetch({ name: 'Acme', careers_url: 'https://example.com/careers' }, ctx), /careers_url/);
  assert.equal(calls.text.length + calls.json.length, 0);
});

test('extractComeetToken never puts the token into an error message', () => {
  const html = pageHtml({ name: 'Other', company_uid: 'EF.789', token: TOKEN });
  assert.throws(() => extractComeetToken(html, 'AB.123'), (err) => !String(err.message).includes(TOKEN));
});
