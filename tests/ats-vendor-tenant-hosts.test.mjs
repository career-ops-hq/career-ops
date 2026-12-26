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
  ['https://acme.peopleforce.io/careers/v/123-qa-engineer?source=dou', 'peopleforce'],
  ['https://acme.career.velorahr.com/jobs/1', 'velorahr'],
  ['https://www.applitrack.com/acme/onlineapp/default.aspx', 'applitrack'],
  ['https://acme.avature.net/careers/JobDetail?jobId=1', 'avature'],
  ['https://app.careerpuck.com/job-board/acme', 'careerpuck'],
  ['https://careers-content.clearcompany.com/jobs/1', 'clearcompany'],
  ['https://jobs.deel.com/acme', 'deel'],
  ['https://app.dover.com/jobs/acme', 'dover'],
  ['https://careers.kula.ai/acme', 'kula'],
  ['https://acme.notion.site/Careers-0123456789abcdef0123456789abcdef', 'notion'],
  // providers/notion.mjs only scans a single workspace label: the bare domain
  // and deeper subdomains stay plain hosts, not the vendor.
  ['https://notion.site/Careers-0123456789abcdef0123456789abcdef', 'notion.site'],
  ['https://careers.acme.notion.site/x', 'careers.acme.notion.site'],
  ['https://acme.softgarden.io/job/123', 'softgarden'],
  ['https://acme.notion.site.evil.example/x', 'acme.notion.site.evil.example'],
  ['https://notion.so/acme', 'notion.so'],
  ['https://careers.kula.ai.evil.example/acme', 'careers.kula.ai.evil.example'],
  // Lookalikes and non-tenant hosts of the same vendors stay unclassified.
  ['https://acme.eightfold.ai.evil.example/careers', 'acme.eightfold.ai.evil.example'],
  ['https://acme.darwinbox.org/careers', 'acme.darwinbox.org'],
  ['https://api.inhire.app/jobs', 'api.inhire.app'],
  ['https://app.peopleforce.io/api/careers/v1/vacancies', 'app.peopleforce.io'],
  ['https://acme.peopleforce.io.evil.example/careers', 'acme.peopleforce.io.evil.example'],
  ['https://www.intervieweb.it/', 'www.intervieweb.it'],
  ['https://inrecruiting.intervieweb.it/', 'inrecruiting.intervieweb.it'],
  ['https://evil.example/https://acme.darwinbox.in/x', 'evil.example'],
];

for (const [url, expected] of cases) {
  test(`atsVendorOf(${url})`, () => assert.equal(atsVendorOf(url), expected));
}
