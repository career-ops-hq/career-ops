// tests/liveness-no-longer-prose.test.mjs — "no longer" in a live posting's own copy
// is not a closure notice.
//
// HARD_EXPIRED_PATTERNS runs before the apply-control check, so /this role no longer/
// read "This role no longer requires on-call rotation" as expired, and scan --verify
// wrote the live posting to scan-history as skipped_expired.
//
// Run:  node --test tests/liveness-no-longer-prose.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLiveness } from '../liveness-core.mjs';

const URL = 'https://careers.example.com/job/123';
const jd = 'You will build data pipelines and own their on-call rotation. '.repeat(6);
const classify = (text) =>
  classifyLiveness({ status: 200, requestedUrl: URL, finalUrl: URL, bodyText: `${jd}\n${text}`, applyControls: ['Apply now'] });

test('live copy that says "no longer" about the work is not expired', () => {
  for (const text of [
    'This role no longer requires on-call rotation after the first year.',
    'This position no longer reports to the CTO; you will join the platform org.',
    'This job no longer needs a security clearance.',
    'Our job seekers are no longer open to discrimination at any stage.',
    'The job is no longer open to relocation only; remote candidates are welcome.',
    'This role is no longer open to relocation candidates only.',
    'This role is no longer open to candidates outside Canada.',
    'The job is no longer open to applicants based in the EU; apply from the UK page.',
    'This position is no longer offered remotely.',
    'This role is no longer offered at this location.',
    'This role is no longer accepting applications via LinkedIn Easy Apply.',
    'This role is no longer taking on ad hoc on-call duties after year one.',
    'This role is no longer offered in Berlin, but is open in Munich.',
    'Acme is no longer accepting applications from staffing agencies or unsolicited recruiters.',
    'Please note we are no longer accepting applications via LinkedIn Easy Apply, use the button below.',
    'This role is no longer accepting relocation requests; the team is fully remote.',
    'This position is no longer accepting expense reports on paper.',
    'This role is no longer accepting applications from staffing agencies; apply directly.',
    'This role is no longer available in London; it remains available in Manchester.',
    'This posting is no longer available in your region.',
    'This role is no longer taking applications from staffing agencies.',
    'This role is no longer taking applications from recruitment agencies; apply directly.',
    'This posting is no longer available to external candidates.',
    'This posting is no longer available in this country.',
    'This job is no longer available in your location.',
    'This role is no longer taking applications via email; apply online.',
    'This role is no longer advertised on LinkedIn; apply on our website.',
    'This role is no longer available remotely; onsite applications are open.',
    'This job is no longer available remotely; onsite applications are open.',
    'This role is no longer available in this country.',
    'This opening is closed to external candidates.',
  ]) {
    assert.equal(classify(text).result, 'active', text);
  }
});

test('closure banners still read as expired', () => {
  for (const text of [
    'This position is no longer available.',
    'This role is no longer open.',
    'This job is no longer active.',
    'This position no longer exists.',
    'This role is no longer accepting applications.',
    'This position is no longer accepting new candidates.',
    'This position is no longer accepting job applications.',
    'This role is no longer available at this time.',
    'This role is no longer available\nIn this role, you will build data pipelines.',
    'This role is no longer taking applications.',
    'This role is no longer taking applications through any channel.',
    'This role is no longer accepting applications via any channel.',
    'This role is no longer advertised.',
    'The job is no longer open.',
    'The job you applied to was no longer open.',
    'This role is no longer open to applicants.',
    'The job is no longer open to new applications.',
    'This position is no longer open to candidates.',
    'This position is no longer offered.',
    'This role is no longer taking applications.',
    'We are no longer accepting applications from anyone.',
    'This role is no longer accepting applications from everyone.',
    'This role is no longer accepting applications.',
    'This job is no longer taking new candidates.',
    'We are no longer accepting applications from candidates.',
    'No longer accepting applications.',
    'This role is no longer offered\nShare this job',
    'This role is no longer offered\nOn this page\nTo apply, sign in',
    'The job posting for Senior Backend Engineer, Platform Infrastructure (Remote, EMEA) is no longer open.',
  ]) {
    assert.equal(classify(text).result, 'expired', text);
  }
});
