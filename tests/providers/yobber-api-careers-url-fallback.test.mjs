// tests/providers/yobber-api-careers-url-fallback.test.mjs — api/careers_url fallback in resolveSlug.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import yobber, { resolveSlug } from '../../providers/yobber.mjs';

const ORIGIN = 'https://nya.yobber.se';
const CAREERS = `${ORIGIN}/acme-ab-1/jobs`;

test('resolveSlug falls through to careers_url when api is malformed or not a Yobber board', () => {
  for (const api of ['not a url', 'https://evil.example/acme-ab-1/jobs', 'http://nya.yobber.se/acme-ab-1/jobs', `${ORIGIN}/jobs`, `${ORIGIN}/employer/jobs`, '']) {
    assert.equal(resolveSlug({ api, careers_url: CAREERS }), 'acme-ab-1', api);
    assert.deepEqual(yobber.detect({ name: 'Acme', api, careers_url: CAREERS }), { url: CAREERS }, api);
  }
});

test('a valid api still wins and entries with no usable candidate stay null', () => {
  assert.equal(resolveSlug({ api: `${ORIGIN}/other-co/jobs`, careers_url: CAREERS }), 'other-co');
  assert.equal(resolveSlug({ api: 'https://evil.example', careers_url: 'not a url' }), null);
  assert.equal(yobber.detect({ name: 'Acme', api: `${ORIGIN}/jobs`, careers_url: `${ORIGIN}/jobs` }), null);
});

test('fetch() uses the careers_url board when api is not a Yobber host', async () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role: 'anon' })}.c2lnbmF0dXJl`;
  const supabase = 'https://abcdefghijklmnopqrst.supabase.co';
  const index = '<html><script type="module" src="/assets/main-x.js"></script></html>';
  const bundle = `var a="${supabase}",k="${jwt}";`;
  const seen = [];
  const ctx = {
    sleep: async () => {},
    async fetchText(url) {
      seen.push(url);
      return url === `${ORIGIN}/` ? index : bundle;
    },
    async fetchJson(url) {
      seen.push(url);
      if (url.includes('/companies_public')) return [{ id: '11111111-2222-4333-8444-555555555555', name: 'Acme', slug: 'acme-ab-1' }];
      return [];
    },
  };
  const jobs = await yobber.fetch({ name: 'Acme', api: 'https://evil.example/jobs', careers_url: CAREERS }, ctx);
  assert.deepEqual(jobs, []);
  assert.ok(seen.some((u) => u.includes('/companies_public') && u.includes('slug=eq.acme-ab-1')), JSON.stringify(seen));
});
