// tests/location-filter-work-from-home-title.test.mjs: "Work From Home" and "WFH" in a title
// mark the role remote, as "Home Office" does.
//
// Run:  node --test tests/location-filter-work-from-home-title.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildLocationFilter, titleSignalsRemote } from '../scan.mjs';

test('"Work From Home" and "WFH" admit a role listed under an office city', () => {
  const allowed = buildLocationFilter({ allow: ['Remote'] });
  for (const title of [
    'Customer Support Agent (Work From Home)',
    'Customer Support Agent - Work-from-Home',
    'Customer Support Agent | Working from home',
    'Virtual Assistant - WFH',
    'WFH - Virtual Assistant',
    'Customer Support Agent (Home Office)',
    'Customer Support Agent (Remote)',
  ]) {
    assert.equal(allowed('New York, NY', 'https://jobs.lever.co/acme/1', title), true, title);
  }
  assert.equal(allowed('New York, NY', 'https://jobs.lever.co/acme/1', 'Customer Support Agent'), false);
});

test('a title that denies or limits it is not remote', () => {
  for (const title of [
    'Customer Support Agent - No WFH',
    'Customer Support Agent (Not Work From Home)',
    'Customer Support Agent (WFH not available)',
    'Customer Support Agent (Hybrid, 2 days WFH)',
    'Customer Support Agent (2 days WFH)',
    'Customer Support Agent (WFH 2 days a week)',
    'Customer Support Agent (WFH: 2-3 days)',
    'Customer Support Agent - 1 day work from home',
    'Customer Support Agent (Occasional WFH)',
    'Customer Support Agent - Partial Work From Home',
    'Work From Home Equipment Technician',
    'Swfh Analyst',
  ]) {
    assert.equal(titleSignalsRemote(title), false, title);
  }
});

test('a number that counts something else leaves the role remote', () => {
  assert.equal(titleSignalsRemote('Customer Support Agent, 5 days a week (WFH)'), true);
  assert.equal(titleSignalsRemote('Level 2 Support (WFH)'), true);
});
