// tests/providers/trust-validator-guards.test.mjs — regression tests for
// embedded-credential URLs, trailing-dot domain list matching, and non-object/non-string
// input resilience in providers/_trust-validator.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTrustValidator,
  matchesDomainList,
  validateUrl,
} from '../../providers/_trust-validator.mjs';

test('validateUrl rejects URLs with embedded credentials or non-string input', () => {
  assert.deepEqual(validateUrl('https://trusted.example.com@phishing.invalid/apply'), { valid: false, flag: 'invalid_url' });
  assert.deepEqual(validateUrl('https://user:pass@example.com/jobs'), { valid: false, flag: 'invalid_url' });
  assert.deepEqual(validateUrl('https://user@example.com/jobs'), { valid: false, flag: 'invalid_url' });
  assert.deepEqual(validateUrl(null), { valid: false, flag: 'invalid_url' });
  assert.deepEqual(validateUrl({}), { valid: false, flag: 'invalid_url' });
  assert.deepEqual(validateUrl('https://boards.greenhouse.io/acme/jobs/1'), { valid: true });
});

test('matchesDomainList and buildTrustValidator normalize trailing dots and case', () => {
  assert.equal(matchesDomainList('bit.ly.', ['bit.ly']), true);
  assert.equal(matchesDomainList('ABC.BIT.LY.', [' Bit.Ly. ']), true);
  assert.equal(matchesDomainList('jobs.greenhouse.io.', ['greenhouse.io']), true);
  assert.equal(matchesDomainList('evil.com', [null, undefined, 42]), false);

  const v = buildTrustValidator({
    enabled: true,
    suspicious_domains: ['bit.ly.', null],
    ats_allowlist: ['greenhouse.io.', 123],
  });

  const dotShort = v({ url: 'https://bit.ly./acme', company: 'Acme' });
  assert.ok(dotShort.flags.includes('suspicious_domain'));
  assert.equal(dotShort.score, 60);

  const dotAts = v({ url: 'https://boards.greenhouse.io./acme/jobs/1', company: 'Acme Corp' });
  assert.equal(dotAts.flags.includes('company_domain_mismatch'), false);
  assert.equal(dotAts.score, 100);

  const phishCreds = v({ url: 'https://acme.com@evil.example/apply', company: 'Acme' });
  assert.deepEqual(phishCreds.flags, ['invalid_url']);
  assert.equal(phishCreds.score, 50);
});

test('buildTrustValidator handles null/non-object job or config without throwing', () => {
  const v = buildTrustValidator({ enabled: true });
  const r = v(null);
  assert.deepEqual(r.flags, ['missing_apply_url']);
  assert.equal(r.score, 60);

  const primitiveCfg = buildTrustValidator('enabled');
  assert.equal(primitiveCfg({ url: 'not-a-url' }).score, 100);
});
