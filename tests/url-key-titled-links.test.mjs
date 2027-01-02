// tests/url-key-titled-links.test.mjs: Paylocity, JazzHR, Zoho Recruit and ApplicantPro serve
// one posting under a link with its id alone and one with the title (or ".html") after it.
//
// Run:  node --test tests/url-key-titled-links.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { canonicalJobKey, postingUrlRelation } from '../url-key.mjs';

const PAYLOCITY = 'https://recruiting.paylocity.com/Recruiting/Jobs/Details/4735416';
const JAZZHR = 'https://acme.applytojob.com/apply/vRhRfUfG9S';
const ZOHO = 'https://acme.zohorecruit.com/jobs/Careers/694607000004029001';
const APPLICANTPRO = 'https://acme.applicantpro.com/jobs/4292157';

test('the title after the id does not make another posting', () => {
  for (const [short, long] of [
    [PAYLOCITY, `${PAYLOCITY}/Acme-Inc/Caregiver`],
    [PAYLOCITY, `${PAYLOCITY}/`],
    [JAZZHR, `${JAZZHR}/Chief-Financial-Officer`],
    [JAZZHR, `${JAZZHR}/Chief-Financial-Officer?source=LinkedIn`],
    [ZOHO, `${ZOHO}/Head-of-Operations`],
    ['https://acme.zohorecruit.com.au/jobs/Careers/1', 'https://acme.zohorecruit.com.au/jobs/Careers/1/Nurse'],
    [APPLICANTPRO, `${APPLICANTPRO}.html`],
    [APPLICANTPRO, 'https://www.applicantpro.com/openings/acme/jobs/4292157'],
  ]) {
    assert.equal(postingUrlRelation(short, long), 'same', long);
    assert.equal(canonicalJobKey(short), canonicalJobKey(long), long);
  }
});

test('another id, tenant, region or page stays another posting', () => {
  for (const [a, b] of [
    [PAYLOCITY, 'https://recruiting.paylocity.com/Recruiting/Jobs/Details/4735417/Acme-Inc/Caregiver'],
    [JAZZHR, 'https://acme.applytojob.com/apply/aaaaaaaaaa/Chief-Financial-Officer'],
    [JAZZHR, 'https://other.applytojob.com/apply/vRhRfUfG9S/Chief-Financial-Officer'],
    [JAZZHR, 'https://acme.applytojob.com/apply/VrHrFuFg9s'],
    [ZOHO, 'https://acme.zohorecruit.com/jobs/Careers/694607000004029002/Head-of-Operations'],
    [ZOHO, 'https://acme.zohorecruit.eu/jobs/Careers/694607000004029001'],
    [ZOHO, 'https://acme.zohorecruit.com/jobs/Emplois/694607000004029001'],
    [APPLICANTPRO, 'https://acme.applicantpro.com/jobs/4292158.html'],
    [APPLICANTPRO, 'https://other.applicantpro.com/jobs/4292157.html'],
  ]) {
    assert.equal(postingUrlRelation(a, b), 'distinct', b);
  }
});

test('a page that is not a posting keeps its own key', () => {
  for (const url of [
    'https://recruiting.paylocity.com/recruiting/jobs/all/0f8fad5b-d9cb-469f-a165-70867728950e/acme',
    'https://acme.applytojob.com/apply',
    'https://acme.applytojob.com/apply/jobs/details/vrhrfufg9s',
    'https://acme.zohorecruit.com/jobs/careers',
    'https://acme.applicantpro.com/jobs',
  ]) {
    assert.equal(canonicalJobKey(url), url);
  }
});
