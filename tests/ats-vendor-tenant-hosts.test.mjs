import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atsVendorOf } from '../ats-vendor.mjs';

const cases = [
  ['https://secure.collage.co/careers/acme', 'collage'],
  ['https://acme.darwinbox.in/ms/candidatev2/main/careers/allJobs', 'darwinbox'],
  ['https://acme.darwinbox.com/ms/candidate/careers', 'darwinbox'],
  ['https://acme.eightfold.ai/careers?pid=123', 'eightfold'],
  ['https://acme.hiringroom.com/jobs/12345', 'hiringroom'],
  ['https://acme.inhire.app/vagas/abc', 'inhire'],
  ['https://acme.intervieweb.it/acme/it/careers.html', 'inrecruiting'],
  ['https://www.paycomonline.net/v4/ats/web.php/jobs/ViewJobDetails?job=1', 'paycom'],
  ['https://acme.career.velorahr.com/jobs/1', 'velorahr'],
  // Lookalikes and non-tenant hosts of the same vendors stay unclassified.
  ['https://acme.eightfold.ai.evil.example/careers', 'acme.eightfold.ai.evil.example'],
  ['https://acme.darwinbox.org/careers', 'acme.darwinbox.org'],
  ['https://api.inhire.app/jobs', 'api.inhire.app'],
  ['https://www.intervieweb.it/', 'www.intervieweb.it'],
  ['https://inrecruiting.intervieweb.it/', 'inrecruiting.intervieweb.it'],
  ['https://evil.example/https://acme.darwinbox.in/x', 'evil.example'],
];

for (const [url, expected] of cases) {
  test(`atsVendorOf(${url})`, () => assert.equal(atsVendorOf(url), expected));
}
