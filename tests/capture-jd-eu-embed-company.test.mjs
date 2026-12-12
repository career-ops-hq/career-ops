// tests/capture-jd-eu-embed-company.test.mjs — a capture names the employer of
// an EU Greenhouse or Lever posting, and of a Greenhouse embed link, by the
// board the link names.
//
// When the page title names no company, capture-jd reads the employer from the
// URL: on a multi-tenant ATS host, the first path segment. The host list held
// the US hosts only, so job-boards.eu.greenhouse.io, boards.eu.greenhouse.io
// and jobs.eu.lever.co fell through to the host-label rule, and every EU
// posting was captured as the company "Eu" (jds/…_eu_role_….md, an "Eu" row in
// pipeline.md). A Greenhouse embed link, /embed/job_app?for=acme&token=…, was
// captured as the company "Embed".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureName, deriveLabels } from '../capture-jd.mjs';

const ID = '0f1e2d3c-4b5a-6978-8899-aabbccddeeff';

test('an EU Greenhouse or Lever posting is named by its board', () => {
  for (const url of [
    'https://job-boards.eu.greenhouse.io/acmerobotics/jobs/4012345',
    'https://boards.eu.greenhouse.io/acmerobotics/jobs/4012345',
    `https://jobs.eu.lever.co/acmerobotics/${ID}`,
    `https://jobs.eu.lever.co/acmerobotics/${ID}/apply`,
  ]) {
    const { company } = deriveLabels(url, '');
    assert.equal(company, 'Acmerobotics', url);
    assert.match(captureName({ company, role: '', url, date: '2026-12-07' }), /^2026-12-07_acmerobotics_role_[0-9a-f]+\.md$/, url);
  }
  // With no board in the path, an EU host reads as its US host does, never as "Eu".
  for (const [eu, us] of [
    ['https://jobs.eu.lever.co/de-de', 'https://jobs.lever.co/de-de'],
    ['https://job-boards.eu.greenhouse.io/', 'https://job-boards.greenhouse.io/'],
  ]) {
    assert.equal(deriveLabels(eu, '').company, deriveLabels(us, '').company, eu);
  }
});

test('a Greenhouse embed link is named by the board in ?for=', () => {
  for (const url of [
    'https://boards.greenhouse.io/embed/job_app?for=acme-robotics&token=4012345',
    'https://job-boards.greenhouse.io/embed/job_app?token=4012345&for=acme-robotics',
    'https://job-boards.eu.greenhouse.io/embed/job_app?for=acme-robotics&token=4012345',
  ]) {
    assert.equal(deriveLabels(url, '').company, 'Acme Robotics', url);
  }
  // An embed link without a board names no employer.
  assert.equal(deriveLabels('https://boards.greenhouse.io/embed/job_app?token=4012345', '').company, '');
});

test('control: US boards, skipped segments and a page title read as before', () => {
  assert.equal(deriveLabels('https://job-boards.greenhouse.io/acmerobotics/jobs/4012345', '').company, 'Acmerobotics');
  assert.equal(deriveLabels(`https://jobs.lever.co/acmerobotics/${ID}`, '').company, 'Acmerobotics');
  // A locale segment is still no company.
  assert.notEqual(deriveLabels('https://jobs.lever.co/de-de', '').company, 'De De');
  // A company the page title names wins over the URL.
  assert.equal(deriveLabels('https://job-boards.eu.greenhouse.io/acmerobotics/jobs/1', 'Platform Engineer at Acme Robotics GmbH').company, 'Acme Robotics GmbH');
});
