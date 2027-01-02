// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, candidateportal set pagesToFetch = Math.min(max, 0.5)
// and its 1-based page loop ran zero times: no vacancy request, empty board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import candidateportal from '../../providers/candidateportal.mjs';

const API = 'https://api.uhigher.com/api/v1';
const LANDING = `${API}/companies/context/company_landing_page/acme`;

const vacancy = (i) => ({
  company: { id: 7, name: 'Acme Retail', companyDomain: 'acme', language: 'en' },
  jobCategory: { name: { en: 'Sales' }, id: 3 },
  applicationDate: '31.12.2026',
  jobLocation: { id: 9, name: { en: 'Mölndal' } },
  guid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  id: 100 + i,
  jobTitle: `Sales assistant ${i}`,
  jobDescription: 'Plain text',
  jobDescriptionTemplate: '<p>Sell &amp; advise</p>',
});

test('candidateportal fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    async fetchJson(url, opts) {
      calls.push({ url, opts });
      if (url === LANDING) return { data: [{ id: 7, guid: 'x', name: 'Acme Retail' }] };
      return { data: [vacancy(1)], total: 1 };
    },
  };
  const jobs = await candidateportal.fetch({ name: 'Acme', careers_url: 'https://acme.uhigher.com/en/jobs' }, ctx);
  const vacancyCalls = calls.filter((c) => c.url !== LANDING);
  assert.equal(vacancyCalls.length, 1);
  assert.equal(vacancyCalls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Sales assistant 1');
});
