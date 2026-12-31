// tests/workday-site-locale.test.mjs — a myworkdaysite.com careers_url that
// starts with a locale (`/en-US/recruiting/...`) is the same board as the one
// without it (#9544).
//
// A Workday board on myworkdaysite.com copied from the browser address bar
// carries the career site's locale segment: `https://wd5.myworkdaysite.com/en-US/recruiting/guidewire/external`.
// CAREERS_RE for the myworkdayjobs.com host already allowed that optional
// segment, SITE_RE for myworkdaysite.com did not — so detect() returned null,
// resolveProvider() claimed nothing, and fetch() threw "cannot derive CXS
// endpoint". liveness-api.mjs reads postings under the same prefix and
// url-key.mjs folds the locale (#7502), so the provider was the odd one out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import workday from '../providers/workday.mjs';
import { loadProviders, resolveProvider } from '../providers/_registry.mjs';
import { fileURLToPath } from 'node:url';

const ENDPOINT = 'https://wd5.myworkdaysite.com/wday/cxs/guidewire/external/jobs';

test('a myworkdaysite careers_url with a locale resolves to the same CXS endpoint', () => {
  const bare = workday.detect({ name: 'Guidewire', careers_url: 'https://wd5.myworkdaysite.com/recruiting/guidewire/external' });
  assert.deepEqual(bare, { url: ENDPOINT });
  for (const locale of ['en-US', 'fr-CA', 'ja-JP']) {
    const hit = workday.detect({ name: 'Guidewire', careers_url: `https://wd5.myworkdaysite.com/${locale}/recruiting/guidewire/external` });
    assert.deepEqual(hit, bare, locale);
  }
});

test('the locale form keeps resolving with a posting path, a query or a trailing slash', () => {
  for (const tail of ['/job/Remote/Engineer_R1', '?q=1', '/', '']) {
    const hit = workday.detect({ name: 'Guidewire', careers_url: `https://wd5.myworkdaysite.com/en-US/recruiting/guidewire/external${tail}` });
    assert.deepEqual(hit, { url: ENDPOINT }, tail);
  }
});

test('the locale form does not make a non-board URL a Workday board', () => {
  assert.equal(workday.detect({ name: 'X', careers_url: 'https://wd5.myworkdaysite.com/en-US/recruiting' }), null);
  assert.equal(workday.detect({ name: 'X', careers_url: 'https://wd5.myworkdaysite.com/en-US/recruiting/guidewire' }), null);
  assert.equal(workday.detect({ name: 'X', careers_url: 'https://example.com/en-US/recruiting/guidewire/external' }), null);
});

test('the registry claims the locale form', async () => {
  const providers = await loadProviders(fileURLToPath(new URL('../providers', import.meta.url)));
  const entry = { name: 'Guidewire', careers_url: 'https://wd5.myworkdaysite.com/en-US/recruiting/guidewire/external' };
  assert.equal(resolveProvider(entry, providers)?.provider?.id, 'workday');
});

test('a myworkdayjobs board with a locale is unchanged', () => {
  const hit = workday.detect({ name: 'Acme', careers_url: 'https://acme.wd5.myworkdayjobs.com/en-US/External' });
  assert.deepEqual(hit, { url: 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/jobs' });
});
