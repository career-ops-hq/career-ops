// tests/ats-board-url.test.mjs: the canonical board URL (lib/ats-board-url.mjs)
// is one every provider reads, and the one discover-ats.mjs builds.
//
// The employer registry keys every row on buildBoardUrl(), and discover-ats.mjs
// builds its probe candidates with the same functions. Two things would break
// silently without these checks:
//   - a URL form the provider's own detect() does not accept: the row would be
//     valid in the registry and unreadable by the scanner;
//   - discovery and the registry building different URLs for the same board.
//
// Run:  node --test tests/ats-board-url.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  BOARD_ATS,
  BOARD_URL_BUILDERS,
  OWN_DOMAIN_ATS,
  OPTIONAL_REGION_BOARD_URL_BUILDERS,
  REGIONAL_BOARD_URL_BUILDERS,
  REGIONS,
  SLUG_RE,
  CLEARCOMPANY_SITE_RE,
  LOWERCASE_GUID_RE,
  DNS_LABEL_ATS,
  WORKDAY_HOSTS,
  buildBoardUrl,
  isOwnDomainHost,
  regionsOf,
} from '../lib/ats-board-url.mjs';
import {
  buildBoardUrl as discoverBuildBoardUrl,
  SLUG_RE as discoverSlugRe,
  buildCandidateUrls,
  buildWorkdayCandidates,
} from '../discover-ats.mjs';

import greenhouse from '../providers/greenhouse.mjs';
import ashby from '../providers/ashby.mjs';
import lever from '../providers/lever.mjs';
import workable from '../providers/workable.mjs';
import smartrecruiters from '../providers/smartrecruiters.mjs';
import rippling from '../providers/rippling.mjs';
import joinProvider from '../providers/join.mjs';
import recruitee from '../providers/recruitee.mjs';
import breezy from '../providers/breezy.mjs';
import bamboohr from '../providers/bamboohr.mjs';
import pinpoint from '../providers/pinpoint.mjs';
import workday from '../providers/workday.mjs';
import applicantpro from '../providers/applicantpro.mjs';
import easycruit from '../providers/easycruit.mjs';
import hibob from '../providers/hibob.mjs';
import hirehive from '../providers/hirehive.mjs';
import homerun from '../providers/homerun.mjs';
import jazzhr from '../providers/jazzhr.mjs';
import keka from '../providers/keka.mjs';
import personio from '../providers/personio.mjs';
import prevueaps from '../providers/prevueaps.mjs';
import schoolspring from '../providers/schoolspring.mjs';
import taleez from '../providers/taleez.mjs';
import teamtailor from '../providers/teamtailor.mjs';
import trakstar from '../providers/trakstar.mjs';
import turbohire from '../providers/turbohire.mjs';
import varbi from '../providers/varbi.mjs';
import zohoRecruit from '../providers/zoho-recruit.mjs';
import avature from '../providers/avature.mjs';
import clearcompany from '../providers/clearcompany.mjs';
import jobvite from '../providers/jobvite.mjs';
import eightfold from '../providers/eightfold.mjs';
import adpMyjobs from '../providers/adp-myjobs.mjs';
import successfactorsClassic from '../providers/successfactors-classic.mjs';
import csod from '../providers/csod.mjs';
import paylocity from '../providers/paylocity.mjs';
import pageup from '../providers/pageup.mjs';
import oraclecloud from '../providers/oraclecloud.mjs';
import phenom from '../providers/phenom.mjs';
import successfactors from '../providers/successfactors.mjs';
import peoplesoft from '../providers/peoplesoft.mjs';

const PROVIDERS = {
  greenhouse, ashby, lever, workable, smartrecruiters, rippling, join: joinProvider,
  recruitee, breezy, bamboohr, pinpoint, applicantpro, easycruit, hibob, hirehive, homerun, jazzhr, keka, personio,
  prevueaps, schoolspring, taleez, teamtailor, trakstar, turbohire, varbi, 'zoho-recruit': zohoRecruit, avature, clearcompany, jobvite, eightfold, 'adp-myjobs': adpMyjobs, 'successfactors-classic': successfactorsClassic, oraclecloud, csod, paylocity, pageup, phenom, successfactors, peoplesoft, workday,
};

// The slug vendors discover-ats.mjs probes. The registry admits more: a board
// discovery cannot guess from a name can still be contributed by its URL.
const DISCOVERY_ATS = [
  'greenhouse', 'ashby', 'lever', 'workable', 'smartrecruiters', 'rippling', 'join',
  'recruitee', 'breezy', 'bamboohr', 'pinpoint',
];

// Every ATS, every region, every Workday host form, with the URL each must build.
const FORMS = [
  [{ ats: 'greenhouse', region: 'us', board: 'acme' }, 'https://job-boards.greenhouse.io/acme'],
  [{ ats: 'greenhouse', region: 'eu', board: 'acme' }, 'https://job-boards.eu.greenhouse.io/acme'],
  [{ ats: 'lever', region: 'us', board: 'acme' }, 'https://jobs.lever.co/acme'],
  [{ ats: 'lever', region: 'eu', board: 'acme' }, 'https://jobs.eu.lever.co/acme'],
  [{ ats: 'ashby', board: 'AlephAlpha' }, 'https://jobs.ashbyhq.com/AlephAlpha'],
  [{ ats: 'ashby', board: 'acme.ai' }, 'https://jobs.ashbyhq.com/acme.ai'],
  [{ ats: 'workable', board: 'acme' }, 'https://apply.workable.com/acme'],
  [{ ats: 'smartrecruiters', board: 'AcmeGroup' }, 'https://careers.smartrecruiters.com/AcmeGroup'],
  [{ ats: 'rippling', board: 'acme-inc' }, 'https://ats.rippling.com/acme-inc/jobs'],
  [{ ats: 'join', board: 'acme' }, 'https://join.com/companies/acme'],
  [{ ats: 'recruitee', board: 'acme' }, 'https://acme.recruitee.com'],
  [{ ats: 'breezy', board: 'acme' }, 'https://acme.breezy.hr'],
  [{ ats: 'bamboohr', board: 'acme' }, 'https://acme.bamboohr.com'],
  [{ ats: 'pinpoint', board: 'acme' }, 'https://acme.pinpointhq.com'],
  [{ ats: 'applicantpro', board: 'acme' }, 'https://acme.applicantpro.com/jobs/'],
  [{ ats: 'easycruit', board: 'acme' }, 'https://acme.easycruit.com/'],
  [{ ats: 'hibob', board: 'acme-641e1b39232b' }, 'https://acme-641e1b39232b.careers.hibob.com/jobs'],
  [{ ats: 'hirehive', board: 'acme' }, 'https://acme.hirehive.com'],
  [{ ats: 'homerun', board: 'acme' }, 'https://acme.homerun.co'],
  [{ ats: 'jazzhr', board: 'acme' }, 'https://acme.applytojob.com/apply'],
  [{ ats: 'keka', board: 'acme' }, 'https://acme.keka.com/careers'],
  [{ ats: 'personio', board: 'acme' }, 'https://acme.jobs.personio.de'],
  [{ ats: 'personio', region: 'com', board: 'acme' }, 'https://acme.jobs.personio.com'],
  [{ ats: 'prevueaps', board: 'acme' }, 'https://acme.prevueaps.ca/jobs/'],
  [{ ats: 'schoolspring', board: 'acme' }, 'https://acme.schoolspring.com'],
  [{ ats: 'taleez', board: 'acme' }, 'https://acme.taleez.com'],
  [{ ats: 'teamtailor', board: 'acme' }, 'https://acme.teamtailor.com'],
  [{ ats: 'trakstar', board: 'acme' }, 'https://acme.hire.trakstar.com'],
  [{ ats: 'turbohire', board: 'acme' }, 'https://acme.turbohire.co'],
  [{ ats: 'varbi', board: 'acme' }, 'https://acme.varbi.com'],
  [{ ats: 'zoho-recruit', board: 'acme' }, 'https://acme.zohorecruit.com/jobs/Careers'],
  [{ ats: 'zoho-recruit', region: 'au', board: 'acme' }, 'https://acme.zohorecruit.com.au/jobs/Careers'],
  [{ ats: 'zoho-recruit', region: 'ca', board: 'acme' }, 'https://acme.zohorecruit.ca/jobs/Careers'],
  [{ ats: 'zoho-recruit', region: 'cn', board: 'acme' }, 'https://acme.zohorecruit.com.cn/jobs/Careers'],
  [{ ats: 'zoho-recruit', region: 'eu', board: 'acme' }, 'https://acme.zohorecruit.eu/jobs/Careers'],
  [{ ats: 'zoho-recruit', region: 'in', board: 'acme' }, 'https://acme.zohorecruit.in/jobs/Careers'],
  [{ ats: 'zoho-recruit', region: 'jp', board: 'acme' }, 'https://acme.zohorecruit.jp/jobs/Careers'],
  [{ ats: 'zoho-recruit', region: 'sa', board: 'acme' }, 'https://acme.zohorecruit.sa/jobs/Careers'],
  [{ ats: 'avature', board: 'acme' }, 'https://acme.avature.net/careers/SearchJobs'],
  [{ ats: 'clearcompany', board: '0f8fad5b-d9cb-469f-a165-70867728950e' }, 'https://careers-api.clearcompany.com/v1/0f8fad5b-d9cb-469f-a165-70867728950e'],
  [{ ats: 'jobvite', board: 'acme' }, 'https://jobs.jobvite.com/acme'],
  [{ ats: 'eightfold', board: 'acme' }, 'https://acme.eightfold.ai/careers'],
  [{ ats: 'adp-myjobs', board: 'AcmeCareerSite' }, 'https://myjobs.adp.com/AcmeCareerSite/cx/job-listing'],
  [{ ats: 'successfactors-classic', board: 'career5/eu/ACME001' }, 'https://career5.successfactors.eu/career?company=ACME001'],
  [{ ats: 'successfactors-classic', board: 'career8/com/acmecorpP' }, 'https://career8.successfactors.com/career?company=acmecorpP'],
  [{ ats: 'csod', board: 'career-acme/4/career-acme' }, 'https://career-acme.csod.com/ux/ats/careersite/4/home?c=career-acme'],
  [{ ats: 'pageup', board: '1045/cw/en-us' }, 'https://careers.pageuppeople.com/1045/cw/en-us/listing/'],
  [{ ats: 'paylocity', board: '0F8FAD5B-D9CB-469F-A165-70867728950E' }, 'https://recruiting.paylocity.com/Recruiting/Jobs/All/0f8fad5b-d9cb-469f-a165-70867728950e'],
  [{ ats: 'oraclecloud', board: 'acme.fa.us2.oraclecloud.com/CX_1001' }, 'https://acme.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/jobs'],
  [{ ats: 'oraclecloud', board: 'fa-acme-saasfaprod1.fa.ocs.oraclecloud.com/CX_1' }, 'https://fa-acme-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs'],
  [{ ats: 'phenom', board: 'careers.acme.example' }, 'https://careers.acme.example'],
  [{ ats: 'successfactors', board: 'jobs.acme.example' }, 'https://jobs.acme.example'],
  [{ ats: 'successfactors', board: 'jobs.acme.example/Brand' }, 'https://jobs.acme.example/Brand'],
  [{ ats: 'peoplesoft', board: 'recruit.acme.example/acme1' }, 'https://recruit.acme.example/psc/acme1/EMPLOYEE/HRMS/c/HRS_HRAM_FL.HRS_CG_SEARCH_FL.GBL'],
  [{ ats: 'workday', workday_host: 'jobs', board: 'acme/wd5/External_Careers' }, 'https://acme.wd5.myworkdayjobs.com/External_Careers'],
  [{ ats: 'workday', workday_host: 'site', board: 'acme/wd1/AcmeCareers' }, 'https://wd1.myworkdaysite.com/recruiting/acme/AcmeCareers'],
];

test('the closed ATS list, each with the provider that reads its boards', () => {
  assert.deepEqual([...BOARD_ATS], [
    'greenhouse', 'ashby', 'lever', 'workable', 'smartrecruiters', 'rippling', 'join',
    'recruitee', 'breezy', 'bamboohr', 'pinpoint', 'applicantpro', 'easycruit', 'hibob', 'hirehive', 'homerun', 'jazzhr', 'keka',
    'personio', 'prevueaps', 'schoolspring', 'taleez', 'teamtailor', 'trakstar', 'turbohire', 'varbi', 'zoho-recruit',
    'avature', 'clearcompany', 'jobvite', 'eightfold', 'adp-myjobs', 'successfactors-classic', 'oraclecloud', 'csod', 'paylocity', 'pageup', 'phenom', 'successfactors', 'peoplesoft', 'workday',
  ]);
  assert.deepEqual(Object.keys(PROVIDERS).sort(), [...BOARD_ATS].sort());
  for (const [ats, provider] of Object.entries(PROVIDERS)) assert.equal(provider.id, ats);
});

test('the forms cover every ATS, every region of each regional ATS, the default host, and both Workday hosts', () => {
  for (const ats of BOARD_ATS) assert.ok(FORMS.some(([f]) => f.ats === ats), `no form for ${ats}`);
  for (const ats of Object.keys(REGIONAL_BOARD_URL_BUILDERS)) {
    for (const region of REGIONS) assert.ok(FORMS.some(([f]) => f.ats === ats && f.region === region), `${ats} ${region}`);
  }
  for (const ats of Object.keys(OPTIONAL_REGION_BOARD_URL_BUILDERS)) {
    assert.ok(FORMS.some(([f]) => f.ats === ats && f.region === undefined), `${ats} on its default host`);
    for (const region of regionsOf(ats)) assert.ok(FORMS.some(([f]) => f.ats === ats && f.region === region), `${ats} ${region}`);
  }
  for (const host of WORKDAY_HOSTS) assert.ok(FORMS.some(([f]) => f.ats === 'workday' && f.workday_host === host), `workday ${host}`);
});

for (const [form, expected] of FORMS) {
  const label = [form.ats, form.region, form.workday_host].filter(Boolean).join(' ');
  test(`${label}: builds ${expected}, and the ${form.ats} provider's detect() accepts it`, () => {
    const url = buildBoardUrl(form);
    assert.equal(url, expected);
    // A careers site on a company's own domain is read with `provider:` set (Phenom has no detect(), SuccessFactors'
    // claims only its own hosts): no URL names the system, which is why these rows carry own_domain_mark.
    if (OWN_DOMAIN_ATS.includes(form.ats)) return;
    const detected = PROVIDERS[form.ats].detect({ name: 'Acme', careers_url: url });
    assert.ok(detected && typeof detected.url === 'string', `${form.ats}.detect() rejected ${url}`);
  });
}

test('detect() reads the board the URL names: region, case and Workday coordinates survive', () => {
  const api = (form) => PROVIDERS[form.ats].detect({ name: 'Acme', careers_url: buildBoardUrl(form) }).url;
  assert.equal(api({ ats: 'greenhouse', region: 'eu', board: 'acme' }), 'https://boards-api.greenhouse.io/v1/boards/acme/jobs');
  assert.equal(api({ ats: 'lever', region: 'eu', board: 'acme' }), 'https://api.eu.lever.co/v0/postings/acme');
  assert.match(api({ ats: 'ashby', board: 'AlephAlpha' }), /\/job-board\/AlephAlpha\?/);
  assert.equal(api({ ats: 'workday', workday_host: 'jobs', board: 'acme/wd5/External_Careers' }),
    'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External_Careers/jobs');
  assert.equal(api({ ats: 'workday', workday_host: 'site', board: 'acme/wd1/AcmeCareers' }),
    'https://wd1.myworkdaysite.com/wday/cxs/acme/AcmeCareers/jobs');
  assert.equal(api({ ats: 'personio', board: 'acme' }), 'https://acme.jobs.personio.de/');
  assert.equal(api({ ats: 'personio', region: 'com', board: 'acme' }), 'https://acme.jobs.personio.com/');
  assert.equal(api({ ats: 'zoho-recruit', board: 'acme' }), 'https://acme.zohorecruit.com/jobs/Careers');
  assert.equal(api({ ats: 'zoho-recruit', region: 'au', board: 'acme' }), 'https://acme.zohorecruit.com.au/jobs/Careers');
  assert.equal(api({ ats: 'trakstar', board: 'acme' }), 'https://jsapi.recruiterbox.com/v1/openings?client_name=acme');
  assert.equal(api({ ats: 'homerun', board: 'acme' }), 'https://feed.homerun.co/acme');
  assert.equal(api({ ats: 'hibob', board: 'acme-641e1b39232b' }), 'https://acme-641e1b39232b.careers.hibob.com/api/job-ad');
});

test('subdomain vendors lowercase the board; Ashby keeps its case', () => {
  for (const ats of [
    'recruitee', 'breezy', 'bamboohr', 'pinpoint', 'applicantpro', 'easycruit', 'hibob', 'hirehive', 'homerun', 'jazzhr', 'keka',
    'personio', 'prevueaps', 'schoolspring', 'taleez', 'teamtailor', 'trakstar', 'turbohire', 'varbi', 'zoho-recruit',
  ]) {
    assert.equal(new URL(buildBoardUrl({ ats, board: 'AcmeCo' })).hostname.split('.')[0], 'acmeco', ats);
  }
  assert.equal(new URL(buildBoardUrl({ ats: 'zoho-recruit', region: 'eu', board: 'AcmeCo' })).hostname, 'acmeco.zohorecruit.eu');
  assert.equal(buildBoardUrl({ ats: 'ashby', board: 'DeepL' }), 'https://jobs.ashbyhq.com/DeepL');
});

test('a csod board is tenant/site/corp; reserved and test tenants, a bad site or corp build nothing', () => {
  assert.equal(buildBoardUrl({ ats: 'csod', board: 'acme/1/acme' }), 'https://acme.csod.com/ux/ats/careersite/1/home?c=acme');
  for (const board of ['www/1/acme', 'acme-test/1/acme', 'uat-acme/1/acme', 'acme/0/acme', 'acme/01/acme', 'acme/1000/acme', 'acme/1/a b', 'acme/1', 'Acme/1/acme', 'acme/1/acme/x']) {
    assert.equal(buildBoardUrl({ ats: 'csod', board }), null, board);
  }
});

test('a csod test token is a whole hyphen-separated part, never a substring', () => {
  for (const board of ['devon/1/devon', 'trainline/2/trainline', 'contest/1/contest', 'transdev/3/transdev', 'cuatrecasas/1/cuatrecasas']) {
    assert.match(buildBoardUrl({ ats: 'csod', board }), /^https:\/\//, board);
  }
  for (const board of ['acme-pilot/1/acme', 'acme-stg/1/acme', 'dev-acme/1/acme', 'acme-training/1/acme', 'test/1/acme']) {
    assert.equal(buildBoardUrl({ ats: 'csod', board }), null, board);
  }
});

test('CLEARCOMPANY_SITE_RE remains an alias of LOWERCASE_GUID_RE', () => {
  assert.equal(CLEARCOMPANY_SITE_RE, LOWERCASE_GUID_RE);
});

test('PageUp builds only valid registry ids on its shared vendor host', () => {
  const ats = 'pageup';
  for (const board of ['1/c/fr', '99999/a1234567890123456789/zh-hkg', '1045/contest/en', '1045/uat2/en']) {
    assert.equal(buildBoardUrl({ ats, board }), `https://careers.pageuppeople.com/${board}/listing/`);
  }
  for (const board of [
    '0/cw/en', '01045/cw/en', '100000/cw/en', 'acme/cw/en',
    '1045//en', '1045/a12345678901234567890/en', '1045/c-w/en', '1045/CW/en', '1045/cw/EN',
    '1045/cw/e', '1045/cw/eng', '1045/cw/en-', '1045/cw/en-long', '1045/cw/en-1',
    '1045/cw', '1045/cw/en/listing', '1045/cw/en/',
    ...['test', 'stage', 'staging', 'stg', 'uat', 'dev', 'sandbox', 'pilot', 'demo', 'train', 'training', 'cwuat']
      .map((site) => `1045/${site}/en`),
  ]) {
    assert.equal(buildBoardUrl({ ats, board }), null, board);
  }
  assert.equal(buildBoardUrl({ ats, board: '1045/cw/en', region: 'us' }), null);
  assert.equal(buildBoardUrl({ ats, board: '1045/cw/en', workday_host: 'jobs' }), null);
  for (const host of ['careers.pageuppeople.com', 'pageuppeople.com']) {
    assert.equal(isOwnDomainHost(host), false, host);
  }
});

test('Paylocity hosts belong to the ATS vendor', () => {
  for (const host of ['recruiting.paylocity.com', 'paylocity.com']) {
    assert.equal(isOwnDomainHost(host), false, host);
  }
});

test('anything that does not fit returns null, never a guessed URL', () => {
  const bad = [
    {},
    { ats: 'dayforce', board: 'acme' },
    { ats: 'constructor', board: 'acme' },
    { ats: 'toString', board: 'acme' },
    { ats: 'greenhouse', board: 'acme' },                       // region missing
    { ats: 'greenhouse', region: 'ap', board: 'acme' },
    { ats: 'greenhouse', region: 'constructor', board: 'acme' },
    { ats: 'ashby', region: 'us', board: 'acme' },              // region on a non-regional ATS
    { ats: 'lever', region: 'us', board: 'acme', workday_host: 'jobs' },
    { ats: 'lever', region: 'us', board: 'acme/other' },        // outside SLUG_RE
    { ats: 'lever', region: 'us', board: '' },
    { ats: 'lever', region: 'us', board: 42 },
    { ats: 'workday', board: 'acme/wd5/External' },             // host form missing
    { ats: 'workday', workday_host: 'cxs', board: 'acme/wd5/External' },
    { ats: 'workday', workday_host: 'jobs', board: 'acme/wd5' },
    { ats: 'workday', workday_host: 'jobs', board: 'acme/w5/External' },
    { ats: 'workday', workday_host: 'jobs', board: 'acme/wd5/External/x' },
    { ats: 'workday', workday_host: 'jobs', region: 'us', board: 'acme/wd5/External' },
    { ats: 'zoho-recruit', region: 'us', board: 'acme' },         // the default host has no region
    { ats: 'zoho-recruit', region: 'com', board: 'acme' },
    { ats: 'zoho-recruit', region: 'constructor', board: 'acme' },
    { ats: 'zoho-recruit', region: 'eu', board: 'acme', workday_host: 'jobs' },
    { ats: 'personio', region: 'de', board: 'acme' },             // .de is the default host
    { ats: 'teamtailor', region: 'eu', board: 'acme' },           // region on a non-regional ATS
    { ats: 'teamtailor', board: 'acme/other' },
    { ats: 'paylocity', board: 'acme' },
    { ats: 'paylocity', board: '0f8fad5b-d9cb-469f-a165-70867728950e', region: 'us' },
    { ats: 'paylocity', board: '0f8fad5b-d9cb-469f-a165-70867728950e', workday_host: 'jobs' },
    // A subdomain board is one DNS label (at most 63 characters) that is not one of the vendor's own subdomains.
    { ats: 'teamtailor', board: 'acme.inc' },
    { ats: 'personio', board: 'acme_gmbh' },
    { ats: 'homerun', board: '-acme' },
    { ats: 'trakstar', board: 'a'.repeat(64) },
    { ats: 'zoho-recruit', region: 'eu', board: 'a'.repeat(64) },
    { ats: 'taleez', board: 'aide' },
    { ats: 'trakstar', board: 'JSAPI' },
  ];
  for (const row of bad) assert.equal(buildBoardUrl(row), null, JSON.stringify(row));
});

test('a subdomain board id of 63 characters builds a URL its provider reads; 64 builds none', () => {
  for (const ats of DNS_LABEL_ATS) {
    const url = buildBoardUrl({ ats, board: 'a'.repeat(63) });
    assert.ok(url && PROVIDERS[ats].detect({ name: 'Acme', careers_url: url }), `${ats}: 63`);
    assert.equal(buildBoardUrl({ ats, board: 'a'.repeat(64) }), null, `${ats}: 64`);
  }
});

test('discover-ats.mjs re-exports the same builder and slug guard', () => {
  assert.equal(discoverBuildBoardUrl, buildBoardUrl);
  assert.equal(discoverSlugRe, SLUG_RE);
});

test('discovery probes exactly the URL the registry would store, for every slug vendor it probes', () => {
  const { candidates } = buildCandidateUrls({ name: 'Acme', slug: 'acme' });
  const atsOf = (vendor) => (vendor === 'gh' ? 'greenhouse' : vendor);
  assert.deepEqual(candidates.map((c) => atsOf(c.vendor)).sort(), [...DISCOVERY_ATS].sort());
  for (const ats of DISCOVERY_ATS) assert.ok(Object.hasOwn(BOARD_URL_BUILDERS, ats), ats);
  for (const c of candidates) {
    const ats = atsOf(c.vendor);
    const region = Object.hasOwn(REGIONAL_BOARD_URL_BUILDERS, ats) ? 'us' : undefined;
    assert.equal(c.careers_url, buildBoardUrl({ ats, region, board: 'acme' }), ats);
  }
  const [wd] = buildWorkdayCandidates({ tenant: 'acme', instance: 'wd5', site: 'External' });
  assert.equal(wd.careers_url, buildBoardUrl({ ats: 'workday', workday_host: 'jobs', board: 'acme/wd5/External' }));
});
