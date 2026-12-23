import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveAtsApi } from '../liveness-api.mjs';

const cxs = 'https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/External/job/Berlin/QA-Engineer_R0419758-1';
const base = 'https://acme.wd3.myworkdayjobs.com/en-US/External/job/Berlin/QA-Engineer_R0419758-1';

test('a Workday apply link checks the posting endpoint, not an apply resource', () => {
  for (const tail of ['/apply', '/apply/', '/APPLY', '/apply/useMyLastApplication', '/apply/autofillWithResume']) {
    assert.equal(resolveAtsApi(base + tail)?.apiUrl, cxs, tail);
  }
  assert.equal(resolveAtsApi(base)?.apiUrl, cxs);
});

test('a job path that only contains the word apply is left alone', () => {
  const u = 'https://acme.wd3.myworkdayjobs.com/External/job/Berlin/Apply-Now-Lead_R1';
  assert.equal(resolveAtsApi(u)?.apiUrl, 'https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/External/job/Berlin/Apply-Now-Lead_R1');
});

test('myworkdaysite apply links resolve the same way', () => {
  const u = 'https://wd5.myworkdaysite.com/en-US/recruiting/acme/External/job/Berlin/QA_R1/apply';
  assert.equal(resolveAtsApi(u)?.apiUrl, 'https://wd5.myworkdaysite.com/wday/cxs/acme/External/job/Berlin/QA_R1');
});
