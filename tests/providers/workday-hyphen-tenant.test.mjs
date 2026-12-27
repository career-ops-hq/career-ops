import { test } from 'node:test';
import assert from 'node:assert/strict';
import workday, { cxsTenantFromHost } from '../../providers/workday.mjs';
import { resolveAtsApi } from '../../liveness-api.mjs';

// Workday's CXS API names a tenant with an underscore where its careers host has a
// hyphen (osv-chegg.wd5.myworkdayjobs.com -> /wday/cxs/osv_chegg/...). The hyphenated
// id answers HTTP 422, which left these boards unreachable in every scan.

test('cxsTenantFromHost swaps hyphens for underscores and leaves other ids alone', () => {
  assert.equal(cxsTenantFromHost('osv-chegg'), 'osv_chegg');
  assert.equal(cxsTenantFromHost('a-b-c'), 'a_b_c');
  assert.equal(cxsTenantFromHost('nvidia'), 'nvidia');
  assert.equal(cxsTenantFromHost('already_under'), 'already_under');
});

test('a hyphenated careers URL resolves to the underscore CXS tenant', () => {
  const det = workday.detect({ name: 'Chegg', careers_url: 'https://osv-chegg.wd5.myworkdayjobs.com/chegg' });
  assert.equal(det?.url, 'https://osv-chegg.wd5.myworkdayjobs.com/wday/cxs/osv_chegg/chegg/jobs');
});

test('a plain tenant keeps its CXS path unchanged', () => {
  const det = workday.detect({ name: 'Acme', careers_url: 'https://acme.wd3.myworkdayjobs.com/External' });
  assert.equal(det?.url, 'https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/External/jobs');
});

test('an explicit CXS api URL is used as written', () => {
  const api = 'https://osv-chegg.wd5.myworkdayjobs.com/wday/cxs/osv-chegg/chegg/jobs';
  const det = workday.detect({ name: 'Chegg', api });
  assert.equal(det?.url, api);
});

test('liveness resolves a hyphenated posting to the underscore CXS tenant', () => {
  const posting = 'https://osv-chegg.wd5.myworkdayjobs.com/en-US/chegg/job/Remote/Engineer_R123';
  const resolved = resolveAtsApi(posting);
  assert.equal(resolved?.ats, 'workday');
  assert.equal(resolved.apiUrl, 'https://osv-chegg.wd5.myworkdayjobs.com/wday/cxs/osv_chegg/chegg/job/Remote/Engineer_R123');
});
