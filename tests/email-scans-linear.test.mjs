// tests/email-scans-linear.test.mjs
// The email patterns in the privacy guard, the ATS audit and the URL check must scan a long
// run of address characters in linear time, so a large attachment or an encoded blob cannot
// stall them.
//
// Run:  node --test tests/email-scans-linear.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { PrivacyGuard } from '../lib/privacy-guard.mjs';
import { auditAts } from '../verify-ats.mjs';
import { extractUrls } from '../verify-all.mjs';

const guard = () => new PrivacyGuard({ values: [], autoDetect: { email: true } });

test('a long run of address characters with no @ is inspected quickly', () => {
  const text = 'a'.repeat(60000);
  const start = process.hrtime.bigint();
  const findings = guard().inspect(text);
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.deepEqual(findings, []);
  assert.ok(ms < 500, `inspect took ${ms.toFixed(0)} ms`);
});

test('a long dotted run before an @ domain is inspected quickly', () => {
  const text = `${'a.'.repeat(30000)}!`;
  const start = process.hrtime.bigint();
  guard().inspect(text);
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.ok(ms < 500, `inspect took ${ms.toFixed(0)} ms`);
});

test('addresses are still found, including after a long run', () => {
  const g = guard();
  assert.equal(g.inspect('write to jane.doe+x@example.co.uk today').length, 1);
  assert.equal(g.inspect(`${'b'.repeat(5000)} jane@example.com`).length, 1);
  assert.equal(g.inspect('no address here, user@host only').length, 0);
});

const timed = (fn) => {
  const start = process.hrtime.bigint();
  const value = fn();
  return { value, ms: Number(process.hrtime.bigint() - start) / 1e6 };
};

test('the ATS audit reads a long unbroken token quickly and still finds an address', () => {
  const page = (body) => `<html><body><h1>Jane Doe</h1><p>${body}</p></body></html>`;
  const long = timed(() => auditAts(page('a'.repeat(60000))));
  assert.ok(long.ms < 1000, `auditAts took ${long.ms.toFixed(0)} ms`);
  const withEmail = auditAts(page(`${'b'.repeat(5000)} jane.doe@example.com`));
  const without = auditAts(page('b'.repeat(5000)));
  assert.notDeepEqual(withEmail.checks ?? withEmail, without.checks ?? without);
});

test('URL extraction reads a long unbroken token quickly and still drops an address', () => {
  const long = timed(() => extractUrls('a'.repeat(60000)));
  assert.ok(long.ms < 500, `extractUrls took ${long.ms.toFixed(0)} ms`);
  assert.deepEqual(extractUrls('mail jane.doe@github.com or see www.example.org/cv'), ['https://www.example.org/cv']);
});
