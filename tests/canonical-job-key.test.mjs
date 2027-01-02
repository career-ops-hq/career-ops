// One posting, one key. Variants of the same job compare equal. Two jobs do not.
// The web copy is loaded with import(), and only when web/src exists. A static
// import crashes a checkout that has no web/ (#3269).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalJobKey, postingUrlRelation } from '../url-key.mjs';
import { ROOT } from './helpers.mjs';

const WEB_MIRROR = join(ROOT, 'web', 'src', 'lib', 'core', 'url-key.mjs');
let webKey = null;
if (!existsSync(join(ROOT, 'web', 'src'))) {
  // Core-only install. The CLI key is still tested.
} else if (!existsSync(WEB_MIRROR)) {
  throw new Error('web/ exists but web/src/lib/core/url-key.mjs is missing');
} else {
  ({ canonicalJobKey: webKey } = await import(pathToFileURL(WEB_MIRROR).href));
}

function assertWeb(url, expected, label) {
  if (!webKey) return;
  assert.equal(webKey(url), expected, label);
}

const SAME = [
  [
    'greenhouse board, job-boards, EU host, and a company page gh_jid',
    [
      'https://boards.greenhouse.io/acme/jobs/8028783',
      'https://boards.greenhouse.io/acme/jobs/8028783/',
      'http://JOB-BOARDS.greenhouse.io/acme/jobs/8028783?gh_src=abc&utm_source=li',
      'https://job-boards.eu.greenhouse.io/acme/jobs/8028783?ref=newsletter&source=email',
      'https://boards.eu.greenhouse.io/acme/jobs/8028783',
      'https://boards-api.greenhouse.io/v1/boards/acme/jobs/8028783',
      'https://careers.acme.example/positions/8028783?gh_jid=8028783&utm_medium=cpc&lever-origin=applied',
      'https://careers.other.example/open?gh_jid=8028783',
      'https://boards.greenhouse.io/embed/job_app?for=acme&token=8028783',
      'https://job-boards.greenhouse.io/embed/job_app?token=8028783&utm_source=li',
    ],
    'greenhouse:8028783',
  ],
  [
    'linkedin view, slug, comm, and currentJobId',
    [
      'https://www.linkedin.com/jobs/view/4100000001',
      'https://www.linkedin.com/jobs/view/4100000001/',
      'https://uk.linkedin.com/jobs/view/senior-ai-engineer-at-hooli-4100000001?refId=zz&trk=public_jobs',
      'https://www.linkedin.com/comm/jobs/view/4100000001/?trackingId=abc&utm_source=email',
      'https://www.linkedin.com/jobs/search/?currentJobId=4100000001&keywords=ai',
      'http://linkedin.com/jobs/view/4100000001',
    ],
    'linkedin.com:4100000001',
  ],
  [
    'indeed job page and results focus',
    [
      'https://www.indeed.com/viewjob?jk=abc123&utm_source=x',
      'https://uk.indeed.com/jobs?q=engineer&vjk=abc123',
    ],
    'indeed.com:abc123',
  ],
  [
    'smartrecruiters posting page with and without its title slug, and the API ref',
    [
      // The slug the page links to keeps a trailing hyphen after "(m/f/d)"; the
      // scanner rebuilds the slug from the title and drops it. One posting.
      'https://jobs.smartrecruiters.com/ACME/744000000000042-security-analyst-m-f-d-',
      'https://jobs.smartrecruiters.com/acme/744000000000042-security-analyst-m-f-d',
      'https://jobs.smartrecruiters.com/ACME/744000000000042',
      'https://jobs.smartrecruiters.com/ACME/744000000000042/?trid=abc&utm_source=li',
      'https://api.smartrecruiters.com/v1/companies/ACME/postings/744000000000042',
    ],
    'smartrecruiters:acme/744000000000042',
  ],
  [
    'smartrecruiters posting addressed by its UUID, read whole',
    [
      'https://jobs.smartrecruiters.com/ACME/12345678-1234-4abc-8def-1234567890ab',
      'https://jobs.smartrecruiters.com/acme/12345678-1234-4ABC-8DEF-1234567890AB-security-analyst',
      'https://api.smartrecruiters.com/v1/companies/ACME/postings/12345678-1234-4abc-8def-1234567890ab',
    ],
    'smartrecruiters:acme/12345678-1234-4abc-8def-1234567890ab',
  ],
  [
    'personio posting on the .de and the .com host of one tenant',
    [
      'https://aerowest.jobs.personio.de/job/1234567?language=de',
      'https://aerowest.jobs.personio.com/job/1234567?language=de',
      'https://AeroWest.jobs.personio.com/job/1234567/',
      'https://aerowest.jobs.personio.de/job/1234567?display=en&utm_source=li',
    ],
    'personio:aerowest/1234567',
  ],
  [
    'ashby posting page and its application tab',
    [
      'https://jobs.ashbyhq.com/Ashby/7458d4e9-da2e-47bd-98cb-adfda43d42b2',
      'https://jobs.ashbyhq.com/Ashby/7458d4e9-da2e-47bd-98cb-adfda43d42b2/application',
      'https://jobs.ashbyhq.com/ashby/7458D4E9-DA2E-47BD-98CB-ADFDA43D42B2/application/?utm_source=li',
      'https://jobs.ashbyhq.com/Ashby/7458d4e9-da2e-47bd-98cb-adfda43d42b2/application//',
    ],
    'https://jobs.ashbyhq.com/ashby/7458d4e9-da2e-47bd-98cb-adfda43d42b2',
  ],
  [
    'tracking params on an ordinary posting',
    [
      'https://jobs.example.com/j/7',
      'https://jobs.example.com/j/7/',
      'https://Jobs.Example.com/J/7?utm_source=x&utm_medium=y&gh_src=abc&ref=li&src=board&source=alert&lever-origin=applied&lever-source=LinkedIn&rltr=1',
      'http://jobs.example.com/j/7?lang=de',
    ],
    'https://jobs.example.com/j/7',
  ],
  [
    'lever posting page and its apply form',
    [
      'https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902',
      'https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902/apply',
      'https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902/apply?lever-origin=applied&lever-source=LinkedIn',
      'https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902?lever-origin=applied&lever-source%5B%5D=LinkedIn',
      'https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902/apply?lever-source[]=GitHub',
      'https://JOBS.LEVER.CO/Acme/5AC21346-8E0C-4494-8E7A-3EB92FF77902/apply/',
    ],
    'https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902',
  ],
  [
    'workable share link, the account page it redirects to, and the apply form',
    [
      'https://apply.workable.com/j/81B46579FE',
      'https://apply.workable.com/acme/j/81B46579FE/',
      'https://apply.workable.com/j/81B46579FE/apply',
      'https://apply.workable.com/acme/j/81B46579FE/apply/?utm_source=linkedin',
    ],
    'https://apply.workable.com/j/81b46579fe',
  ],
  [
    'workday posting with and without a locale before the site',
    [
      'https://acme.wd5.myworkdayjobs.com/External/job/Remote-USA/Data-Engineer_R123',
      'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote-USA/Data-Engineer_R123',
      'https://acme.wd5.myworkdayjobs.com/fr-FR/External/job/Remote-USA/Data-Engineer_R123/',
    ],
    'https://acme.wd5.myworkdayjobs.com/external/job/remote-usa/data-engineer_r123',
  ],
  [
    'myworkdaysite posting with and without a locale before /recruiting',
    [
      'https://wd5.myworkdaysite.com/recruiting/guidewire/external/job/India---Bangalore/Eng_JR_15441',
      'https://wd5.myworkdaysite.com/en-US/recruiting/Guidewire/external/job/India---Bangalore/Eng_JR_15441/',
    ],
    'https://wd5.myworkdaysite.com/recruiting/guidewire/external/job/india---bangalore/eng_jr_15441',
  ],
  [
    'workday posting and its apply form',
    [
      'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote-USA/Data-Engineer_R123',
      'https://acme.wd5.myworkdayjobs.com/External/job/Remote-USA/Data-Engineer_R123/apply',
      'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote-USA/Data-Engineer_R123/apply/applyManually',
    ],
    'https://acme.wd5.myworkdayjobs.com/external/job/remote-usa/data-engineer_r123',
  ],
  [
    'myworkdaysite posting and its apply form',
    [
      'https://wd5.myworkdaysite.com/recruiting/guidewire/external/job/India---Bangalore/Eng_JR_15441',
      'https://wd5.myworkdaysite.com/en-US/recruiting/Guidewire/external/job/India---Bangalore/Eng_JR_15441/apply',
    ],
    'https://wd5.myworkdaysite.com/recruiting/guidewire/external/job/india---bangalore/eng_jr_15441',
  ],
  [
    'jobvite posting and its apply form',
    [
      'https://jobs.jobvite.com/acme/job/oAbC1xyz',
      'https://jobs.jobvite.com/acme/job/oAbC1xyz/apply',
    ],
    'https://jobs.jobvite.com/acme/job/oabc1xyz',
  ],
  [
    'teamtailor posting and its application form',
    [
      'https://acme.teamtailor.com/jobs/5512345-data-engineer',
      'https://acme.teamtailor.com/jobs/5512345-data-engineer/applications/new',
    ],
    'https://acme.teamtailor.com/jobs/5512345-data-engineer',
  ],
  [
    'recruitee posting and its application form',
    [
      'https://acme.recruitee.com/o/data-engineer',
      'https://acme.recruitee.com/o/data-engineer/c/new',
    ],
    'https://acme.recruitee.com/o/data-engineer',
  ],
  [
    'peopleforce vacancy with and without its title slug, a source tag, and its application form',
    [
      'https://acme.peopleforce.io/careers/v/235626',
      'https://acme.peopleforce.io/careers/v/235626-qa-engineer?source=dou',
      'https://ACME.peopleforce.io/careers/v/235626-QA-Engineer/a/new',
      'http://acme.peopleforce.io/careers/v/235626/?utm_source=x',
      'https://acme.peopleforce.io/careers/v/235626?gh_jid=999',
    ],
    'peopleforce:acme/235626',
  ],
  [
    'google careers posting with and without the title slug, on either host',
    [
      'https://www.google.com/about/careers/applications/jobs/results/123456789-software-engineer',
      'https://google.com/about/careers/applications/jobs/results/123456789/',
      'https://www.google.com/about/careers/applications/jobs/results/123456789-software-engineer?location=Remote&utm_source=x',
    ],
    'google-careers:123456789',
  ],
  [
    'icims posting with and without its iframe and layout params',
    [
      'https://careers-acme.icims.com/jobs/4412/data-engineer/job',
      'https://careers-acme.icims.com/jobs/4412/data-engineer/job?in_iframe=1',
      'https://careers-acme.icims.com/jobs/4412/data-engineer/job?mobile=false&width=1140&height=500&bga=true&needsRedirect=false&jan1offset=-300&jun1offset=-240',
    ],
    'https://careers-acme.icims.com/jobs/4412/data-engineer/job',
  ],
  [
    'ad click ids are not part of a posting',
    [
      'https://careers.example.com/jobs/77',
      'https://careers.example.com/jobs/77?msclkid=a1&gbraid=b2&wbraid=c3&yclid=d4&ttclid=e5&twclid=f6&li_fat_id=g7&mkt_tok=h8',
    ],
    'https://careers.example.com/jobs/77',
  ],
  [
    'a stray gh_jid does not replace the posting id of SmartRecruiters',
    [
      'https://jobs.smartrecruiters.com/Acme/744000000000001-analyst',
      'https://jobs.smartrecruiters.com/Acme/744000000000001-analyst?gh_jid=42',
    ],
    'smartrecruiters:acme/744000000000001',
  ],
  [
    'a stray gh_jid does not replace the posting id of Personio',
    [
      'https://aerowest.jobs.personio.de/job/1234567',
      'https://aerowest.jobs.personio.com/job/1234567?gh_jid=42',
    ],
    'personio:aerowest/1234567',
  ],
];

// Two postings on a board that names each one itself, both tagged with one
// Greenhouse id.
const STRAY_GREENHOUSE_ID = [
  ['https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902', 'https://jobs.lever.co/acme/6bd32457-9f1d-45a5-af8b-4fc03ee88a13'],
  ['https://jobs.eu.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902', 'https://jobs.eu.lever.co/acme/6bd32457-9f1d-45a5-af8b-4fc03ee88a13'],
  ['https://jobs.ashbyhq.com/acme/7458d4e9-da2e-47bd-98cb-adfda43d42b2', 'https://jobs.ashbyhq.com/acme/86a60834-ba64-484d-9658-afa1bc97a957'],
  ['https://apply.workable.com/acme/j/81B46579FE/', 'https://apply.workable.com/acme/j/19A136F8E2/'],
  ['https://acme.wd5.myworkdayjobs.com/External/job/Remote/Analyst_R1', 'https://acme.wd5.myworkdayjobs.com/External/job/Remote/Analyst_R2'],
  ['https://wd5.myworkdaysite.com/recruiting/acme/external/job/Remote/Eng_R1', 'https://wd5.myworkdaysite.com/recruiting/acme/external/job/Remote/Eng_R2'],
  ['https://jobs.jobvite.com/acme/job/oAAA', 'https://jobs.jobvite.com/acme/job/oBBB'],
  ['https://acme.teamtailor.com/jobs/1-a', 'https://acme.teamtailor.com/jobs/2-a'],
  ['https://acme.recruitee.com/o/a', 'https://acme.recruitee.com/o/b'],
  ['https://careers-acme.icims.com/jobs/4412/data-engineer/job', 'https://careers-acme.icims.com/jobs/4413/data-engineer/job'],
  ['https://jobs.smartrecruiters.com/Acme/744000000000001-analyst', 'https://jobs.smartrecruiters.com/Acme/744000000000002-analyst'],
  ['https://api.smartrecruiters.com/v1/companies/Acme/postings/744000000000001', 'https://api.smartrecruiters.com/v1/companies/Acme/postings/744000000000002'],
  ['https://aerowest.jobs.personio.de/job/1234567', 'https://aerowest.jobs.personio.de/job/1234568'],
];

const DIFFERENT = [
  ['https://boards.greenhouse.io/acme/jobs/8028783', 'https://boards.greenhouse.io/acme/jobs/8028784'],
  ['https://careers.acme.example/a?gh_jid=1', 'https://careers.acme.example/a?gh_jid=2'],
  ['https://boards.greenhouse.io/acme/jobs/1?gh_jid=1', 'https://boards.greenhouse.io/acme/jobs/1?gh_jid=2'],
  ['https://boards.greenhouse.io/embed/job_app?for=acme&token=8028783', 'https://boards.greenhouse.io/embed/job_app?for=acme&token=8028784'],
  ['https://boards.greenhouse.io/embed/job_app?token=1&gh_jid=1', 'https://boards.greenhouse.io/embed/job_app?token=1&gh_jid=2'],
  ['https://boards.greenhouse.io/acme/jobs/8028783', 'https://careers.acme.example/embed/job_app?for=acme&token=8028783'],
  ['https://www.linkedin.com/jobs/view/4100000001', 'https://www.linkedin.com/jobs/view/4100000002'],
  ['https://www.indeed.com/viewjob?jk=aaa', 'https://www.indeed.com/viewjob?jk=bbb'],
  ['https://jobs.smartrecruiters.com/Acme/744000000000001-analyst', 'https://jobs.smartrecruiters.com/Acme/744000000000002-analyst'],
  ['https://jobs.smartrecruiters.com/Acme/744000000000001-analyst', 'https://jobs.smartrecruiters.com/Other/744000000000001-analyst'],
  // Two UUIDs whose first group is all digits: not cut down to that group.
  ['https://jobs.smartrecruiters.com/Acme/12345678-1234-4abc-8def-1234567890ab', 'https://jobs.smartrecruiters.com/Acme/12345678-9999-4abc-8def-1234567890ab'],
  ['https://aerowest.jobs.personio.de/job/1234567', 'https://aerowest.jobs.personio.de/job/1234568'],
  // Ids are numbered per tenant: one id on two tenants is two postings.
  ['https://aerowest.jobs.personio.de/job/1234567', 'https://other.jobs.personio.com/job/1234567'],
  ['https://aerowest.jobs.personio.de/job/1234567', 'https://careers.example.com/job/1234567'],
  ['https://jobs.ashbyhq.com/Ashby/7458d4e9-da2e-47bd-98cb-adfda43d42b2/application', 'https://jobs.ashbyhq.com/Ashby/86a60834-ba64-484d-9658-afa1bc97a957'],
  ['https://careers.example.com/ashby/7458d4e9-da2e-47bd-98cb-adfda43d42b2/application', 'https://careers.example.com/ashby/7458d4e9-da2e-47bd-98cb-adfda43d42b2'],
  ['https://jobs.lever.co/acme/111', 'https://jobs.lever.co/acme/222'],
  ['https://www.google.com/about/careers/applications/jobs/results/111-a', 'https://www.google.com/about/careers/applications/jobs/results/222-a'],
  ['https://careers-acme.icims.com/jobs/4412/data-engineer/job?in_iframe=1', 'https://careers-acme.icims.com/jobs/4413/data-engineer/job?in_iframe=1'],
  ['https://careers.example.com/jobs?id=1&msclkid=a', 'https://careers.example.com/jobs?id=2&msclkid=a'],
  ['https://jobs.example.com/careers#/jobs/123', 'https://jobs.example.com/careers#/jobs/456'],
  // A route the key does not know: the part after the # is all that names the job.
  ['https://careers.example.com/#/position/101', 'https://careers.example.com/#/position/202'],
  // A route it knows, with the id in the query.
  ['https://careers.example.com/#/jobs/detail?id=101', 'https://careers.example.com/#/jobs/detail?id=202'],
  ['https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902/apply', 'https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77903'],
  ['https://jobs.example.com/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902/apply', 'https://jobs.example.com/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902'],
  ['https://apply.workable.com/acme/j/81B46579FE/', 'https://apply.workable.com/acme/j/19A136F8E2/'],
  ['https://apply.workable.com/acme/j/81B46579FE/apply', 'https://apply.workable.com/j/19A136F8E2'],
  ['https://careers.example.com/acme/j/81B46579FE', 'https://careers.example.com/j/81B46579FE'],
  ['https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote-USA/Data-Engineer_R123', 'https://acme.wd5.myworkdayjobs.com/External/job/Remote-USA/Data-Engineer_R124'],
  ['https://acme.wd5.myworkdayjobs.com/hr-ca/job/Remote/Analyst_R1', 'https://acme.wd5.myworkdayjobs.com/job/Remote/Analyst_R1'],
  ['https://careers.example.com/en-US/External/job/Remote/Analyst_R1', 'https://careers.example.com/External/job/Remote/Analyst_R1'],
  ['https://wd5.myworkdaysite.com/en-US/recruiting/guidewire/external/job/Remote/Eng_R1', 'https://wd5.myworkdaysite.com/recruiting/guidewire/external/job/Remote/Eng_R2'],
  ['https://acme.wd5.myworkdayjobs.com/External/job/Remote/Analyst_R1/apply', 'https://acme.wd5.myworkdayjobs.com/External/job/Remote/Analyst_R2'],
  ['https://jobs.jobvite.com/acme/job/oAAA/apply', 'https://jobs.jobvite.com/acme/job/oBBB'],
  ['https://acme.teamtailor.com/jobs/1-a/applications/new', 'https://acme.teamtailor.com/jobs/2-a'],
  ['https://acme.recruitee.com/o/a/c/new', 'https://acme.recruitee.com/o/b'],
  ['https://careers.example.com/o/a/c/new', 'https://careers.example.com/o/a'],
  ['https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902?lever-source%5B%5D=LinkedIn', 'https://jobs.lever.co/acme/6bd32457-9f1d-45a5-af8b-4fc03ee88a13?lever-source%5B%5D=LinkedIn'],
  ['https://jobs.example.com/search?lever-source-id=1', 'https://jobs.example.com/search?lever-source-id=2'],
  ['https://acme.peopleforce.io/careers/v/235626-qa', 'https://acme.peopleforce.io/careers/v/235627-qa'],
  ['https://acme.peopleforce.io/careers/v/235626', 'https://other.peopleforce.io/careers/v/235626'],
  ['https://careers.example.com/careers/v/235626-qa', 'https://careers.example.com/careers/v/235626'],
  ['https://app.peopleforce.io/careers/v/235626-qa', 'https://app.peopleforce.io/careers/v/235626'],
];

test('variants of one posting share one key, on the CLI and the web copy', () => {
  for (const [label, urls, expected] of SAME) {
    for (const url of urls) {
      assert.equal(canonicalJobKey(url), expected, label);
      assertWeb(url, expected, `web ${label}`);
    }
  }
});

test('two postings do not share a key', () => {
  for (const [a, b] of DIFFERENT) {
    assert.notEqual(canonicalJobKey(a), canonicalJobKey(b), `${a} vs ${b}`);
    assertWeb(a, canonicalJobKey(a), a);
    assertWeb(b, canonicalJobKey(b), b);
  }
});

test('one gh_jid on two postings of another job board does not make them one', () => {
  for (const pair of STRAY_GREENHOUSE_ID) {
    const [a, b] = pair.map((url) => `${url}?gh_jid=42`);
    assert.notEqual(canonicalJobKey(a), canonicalJobKey(b), `${a} vs ${b}`);
    assert.equal(postingUrlRelation(a, b), 'distinct', `${a} vs ${b}`);
    assert.equal(postingUrlRelation(a, a), 'same', a);
    // A Greenhouse posting with that id is a third posting.
    assert.equal(postingUrlRelation(a, 'https://boards.greenhouse.io/acme/jobs/42'), 'distinct', a);
    assertWeb(a, canonicalJobKey(a), a);
    assertWeb(b, canonicalJobKey(b), b);
  }
  // Kept as two keys: a duplicate that shows beats a merge that does not.
  const [lever] = STRAY_GREENHOUSE_ID[0];
  assert.equal(postingUrlRelation(lever, `${lever}?gh_jid=42`), 'distinct');
  // A company's own page embeds the Greenhouse posting its gh_jid names.
  assert.equal(
    postingUrlRelation('https://careers.acme.example/open?gh_jid=42', 'https://boards.greenhouse.io/acme/jobs/42'),
    'same',
  );
});

test('a PeopleForce vacancy is the same posting whatever its slug or query, on the CLI and the web copy', async () => {
  const relations = [(await import('../url-key.mjs')).postingUrlRelation];
  if (webKey) relations.push((await import(pathToFileURL(WEB_MIRROR).href)).postingUrlRelation);
  const short = 'https://acme.peopleforce.io/careers/v/235626';
  for (const relation of relations) {
    assert.equal(relation('https://acme.peopleforce.io/careers/v/235626-qa-engineer?source=dou', short), 'same');
    assert.equal(relation('https://acme.peopleforce.io/careers/v/235626-qa-engineer/a/new', short), 'same');
    assert.equal(relation('https://acme.peopleforce.io/careers/v/235627', short), 'distinct');
  }
});

test('a LinkedIn title that ends in a year is not a job id', () => {
  if (!webKey) return;
  const year = 'https://www.linkedin.com/jobs/view/data-scientist-2024';
  const other = 'https://www.linkedin.com/jobs/view/engineer-2024';
  assert.equal(webKey(year), 'https://www.linkedin.com/jobs/view/data-scientist-2024');
  assert.equal(webKey(other), 'https://www.linkedin.com/jobs/view/engineer-2024');
  assert.notEqual(webKey(year), webKey(other));
  assert.equal(webKey('https://www.linkedin.com/jobs/view/2024'), 'linkedin.com:2024');
  assert.equal(webKey('https://www.linkedin.com/jobs/view/data-scientist-1234567'), 'linkedin.com:1234567');
  assert.notEqual(webKey('https://www.linkedin.com/comm/jobs/view/data-scientist-1234567'), 'linkedin.com:1234567');
  const withQuery = 'https://www.linkedin.com/jobs/view/data-scientist-2024?currentJobId=4402976479';
  const sameQuery = 'https://www.linkedin.com/jobs/view/engineer-2024?currentJobId=4402976479';
  assert.equal(webKey(withQuery), 'linkedin.com:4402976479');
  assert.equal(webKey(sameQuery), webKey(withQuery));
  assert.equal(
    webKey('https://www.linkedin.com/jobs/view/data-scientist-1234567?currentJobId=111'),
    'linkedin.com:1234567',
  );
});

test('a missing posting is not a key, and a repeated call on a URL is stable', () => {
  for (const bad of ['', '   ', 'N/A', 'local:jds/acme.md', 'not a url', null, undefined]) {
    assert.equal(canonicalJobKey(bad), '');
    assertWeb(bad, '', String(bad));
  }
  const once = canonicalJobKey('https://Jobs.Example.com/Role/9?utm_source=y');
  assert.equal(canonicalJobKey(once), once);
  assertWeb(once, once, 'stable');
});
