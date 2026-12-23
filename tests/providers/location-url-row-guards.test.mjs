import test from 'node:test';
import assert from 'node:assert/strict';

import oraclecloud, { buildJobUrl, parseOracleResponse, resolveSite } from '../../providers/oraclecloud.mjs';
import smartrecruiters, { parseSmartRecruitersResponse } from '../../providers/smartrecruiters.mjs';
import personio, { parsePersonioHtml } from '../../providers/personio.mjs';
import hibob, { parseHibobJobAds } from '../../providers/hibob.mjs';
import hirehive, { buildLocation, parseHireHiveJob } from '../../providers/hirehive.mjs';

test('oraclecloud: guards null/credentials/ports, blank Id fallback, unsafe ExternalURL, and NaN TotalJobsCount', async () => {
  assert.equal(resolveSite(null), null);
  assert.equal(resolveSite({ careers_url: 'https://user:pw@jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs' }), null);
  assert.equal(resolveSite({ careers_url: 'https://jpmc.fa.oraclecloud.com:8443/hcmUI/CandidateExperience/en/sites/CX_1/jobs' }), null);

  const site = resolveSite({
    api: '   ',
    careers_url: '  https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1002/jobs  ',
    siteNumber: ' CX_1002 ',
    locationId: ' 123 ',
  });
  assert.equal(site?.host, 'jpmc.fa.oraclecloud.com');
  assert.equal(site?.siteNumber, 'CX_1002');
  assert.equal(site?.locationId, '123');
  assert.equal(buildJobUrl(site, 'bad\uD800id'), '');

  const parsed = parseOracleResponse({
    items: [{
      requisitionList: [
        { Id: '   ', RequisitionNumber: 'REQ-42', Title: 'Role 1', workLocation: [{ TownOrCity: ' Austin ', Country: ' US ' }] },
        { Id: '100', Title: 'Unsafe Ext', ExternalURL: 'javascript:alert(1)' },
        { Id: '', RequisitionNumber: '', Title: 'Dropped No Id', ExternalURL: 'N/A' },
        { Id: 'bad\uD800', Title: 'Dropped Surrogate' },
      ],
    }],
  }, site, 'JPMC');

  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].url, 'https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1002/job/REQ-42');
  assert.equal(parsed[0].location, 'Austin, US');
  assert.equal(parsed[1].url, 'https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1002/job/100');

  let calls = 0;
  const fetched = await oraclecloud.fetch(
    { name: 'JPMC', careers_url: 'https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1002/jobs', max_pages: 2 },
    {
      sleep: async () => {},
      fetchJson: async () => {
        calls++;
        return {
          items: [{
            TotalJobsCount: Number.NaN,
            requisitionList: calls === 1 ? [{ Id: '1', Title: 'Role 1', PrimaryLocation: 'NY' }] : [],
          }],
        };
      },
    },
  );
  assert.equal(calls, 1);
  assert.equal(fetched.length, 1);
});

test('smartrecruiters: handles null entry/items, credentials/port URLs, and invalid ref paths cleanly', () => {
  assert.equal(smartrecruiters.detect(null), null);
  assert.equal(smartrecruiters.detect({ careers_url: 'https://user:pw@careers.smartrecruiters.com/acme' }), null);
  assert.equal(smartrecruiters.detect({ careers_url: 'https://careers.smartrecruiters.com:8443/acme' }), null);
  assert.deepEqual(
    smartrecruiters.detect({ api: '   ', careers_url: '  https://careers.smartrecruiters.com/acme  ' }),
    { url: 'https://api.smartrecruiters.com/v1/companies/acme/postings?limit=100&offset=0&status=PUBLIC' },
  );

  const parsed = parseSmartRecruitersResponse({
    content: [
      null,
      'bad',
      {
        id: '123',
        name: '  Backend Engineer  ',
        ref: 'https://api.smartrecruiters.com/v1/companies/acme/postings/123/extra',
        location: { city: ' Berlin ', country: ' Germany ' },
      },
    ],
  }, 'Acme', 'acme');

  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].location, 'Berlin, Germany');
  assert.equal(parsed[0].url, 'https://jobs.smartrecruiters.com/acme/123-backend-engineer');
});

test('personio: handles null entry, credentials/ports, and single-quoted job cards in HTML fallback', () => {
  assert.equal(personio.detect(null), null);
  assert.equal(personio.detect({ careers_url: 'https://user:pw@acme.jobs.personio.de/' }), null);
  assert.equal(personio.detect({ careers_url: 'https://acme.jobs.personio.de:8443/' }), null);

  const jobs = parsePersonioHtml(
    `<a class='job-box' href='/job/42?language=en'><h3>Staff Engineer</h3><span class='meta jobMetaText'>Munich</span></a>`,
    'Acme',
    'acme.jobs.personio.de',
  );
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://acme.jobs.personio.de/job/42');
  assert.equal(jobs[0].location, 'Munich');
});

test('hibob & hirehive: whole-word country matching prevents Indianapolis/Romania substring skips, and hirehive strips/rejects credentialed hosted_url', () => {
  const ads = parseHibobJobAds({
    jobAdDetails: [
      { id: '1', title: 'Engineer', site: 'Indianapolis', country: 'India', workspaceTypeId: 'onsite' },
      { id: '2', title: 'Remote Eng', site: 'Remotecontrol Street', country: 'Canada', workspaceTypeId: 'remote' },
      { id: '3', title: 'Berlin Eng', site: 'Berlin, Germany', country: 'Germany', workspaceTypeId: 'onsite' },
    ],
  }, 'https://acme.careers.hibob.com', 'Acme');
  assert.equal(ads[0].location, 'Indianapolis, India');
  assert.equal(ads[1].location, 'Remotecontrol Street, Canada, Remote');
  assert.equal(ads[2].location, 'Berlin, Germany');

  assert.equal(buildLocation({ location: 'Indianapolis', country: { name: 'India' } }), 'Indianapolis, India');
  assert.equal(buildLocation({ location: 'Romania Office', country: { name: 'Oman' } }), 'Romania Office, Oman');
  assert.equal(buildLocation({ location: 'Berlin, Germany', country: { name: 'Germany' } }), 'Berlin, Germany');

  assert.equal(parseHireHiveJob({
    title: 'Bad Host Creds',
    hosted_url: 'https://user:pw@acme.hirehive.com/job/1/eng',
  }, 'Acme'), null);
  assert.ok(hibob.id === 'hibob' && hirehive.id === 'hirehive');
});
