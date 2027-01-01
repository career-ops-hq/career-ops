import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  decodeBase64Parts,
  linkedInJobsFromText,
  planLinkedInImport,
  linkedInOffers,
  MAX_FIELD_LENGTH,
  LINKEDIN_DOCTOR_LABEL,
  linkedInPluginFix,
} from '../lib/linkedin-import.mjs';
import { parseScanHistoryLine } from '../lib/scan-history-columns.mjs';
import { buildWorkplacePolicy } from '../providers/_country.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'linkedin-import.mjs');
const DOCTOR = join(ROOT, 'doctor.mjs');
const PLAYWRIGHT_STUB = join(ROOT, 'tests', 'fixtures', 'playwright-stub.mjs');

const A = '1000000001';
const B = '1000000002';
const C = '1000000004';
const D = '1000000005';
const E = '1000000006';

const ALERT = [
  'From: jobs-noreply' + '@' + 'linkedin.example',
  'Subject: Jobs for you at Northwind',
  '',
  `https://www.linkedin.com/comm/jobs/view/${A}?trk=eml-job_alert&trkEmail=eml-x`,
  `https://uk.linkedin.com/jobs/view/staff-analyst-northwind-${B}/`,
  'https://www.linkedin.com/in/northwind-recruiter',
  'https://example.com/jobs/view/1000000003',
  `https://www.linkedin.com/jobs/search/?currentJobId=${C}&keywords=analyst`,
  `https://www.google.com/url?q=https%3A%2F%2Fwww.linkedin.com%2Fjobs%2Fview%2F${D}`,
  `https://www.linkedin.com/jobs/view/${A}`,
  'https://linkedin.com.evil.example/jobs/view/1000000009',
  'https://notlinkedin.com/jobs/view/1000000010',
].join('\n');

const FOLDED = [
  'https://www.linkedin.com/comm/jobs/view/=',
  `${E}?trk=eml`,
].join('\n');

test('a pasted alert becomes canonical linkedin.com/jobs/view ids, once each', () => {
  const jobs = linkedInJobsFromText(ALERT);
  assert.deepEqual(jobs.map((job) => job.id), [A, B, C, D]);
  assert.deepEqual(jobs.map((job) => job.url), [
    `https://www.linkedin.com/jobs/view/${A}`,
    `https://www.linkedin.com/jobs/view/${B}`,
    `https://www.linkedin.com/jobs/view/${C}`,
    `https://www.linkedin.com/jobs/view/${D}`,
  ]);
});

test('a saved email with a quoted-printable line break still yields the job', () => {
  const jobs = linkedInJobsFromText(FOLDED);
  assert.deepEqual(jobs, [{ id: E, url: `https://www.linkedin.com/jobs/view/${E}` }]);
});

test('a quoted-printable equals sign in currentJobId still yields the job', () => {
  const id = '4392837462';
  const jobs = linkedInJobsFromText(`https://www.linkedin.com/jobs/search/?currentJobId=3D${id}`);
  assert.deepEqual(jobs, [{ id, url: `https://www.linkedin.com/jobs/view/${id}` }]);
});

test('a quoted-printable id split by a soft break still yields the job', () => {
  const jobs = linkedInJobsFromText('https://www.linkedin.com/jobs/search/?currentJobId=3D4392=\n837462');
  assert.deepEqual(jobs, [{ id: '4392837462', url: 'https://www.linkedin.com/jobs/view/4392837462' }]);
});

test('bare and full links keep the order they appear in', () => {
  const text = `linkedin.com/jobs/view/${A}\nhttps://www.linkedin.com/jobs/view/${B}\nwww.linkedin.com/jobs/view/${C}`;
  assert.deepEqual(linkedInJobsFromText(text).map((job) => job.id), [A, B, C]);
});

test('a linkedin.com path inside another site\'s URL is not a job', () => {
  assert.deepEqual(linkedInJobsFromText('https://example.com/linkedin.com/jobs/view/1000000011'), []);
  assert.deepEqual(linkedInJobsFromText('https://example.com/?u=linkedin.com/jobs/view/1000000012'), []);
});

test('jobs already in the pipeline or the tracker are not added again', () => {
  const pipeline = `# Pipeline\n\n## Pending\n\n- [ ] https://www.linkedin.com/comm/jobs/view/${A}?trk=eml | LinkedIn | Job alert\n`;
  const tracker = `| 1 | 2026-01-02 | Northwind | Analyst | 4.0/5 | Evaluated | no | - | https://www.linkedin.com/jobs/view/${B} |\n`;
  const plan = planLinkedInImport(ALERT, `${pipeline}\n${tracker}`);
  assert.deepEqual(plan.added.map((job) => job.id), [C, D]);
  assert.deepEqual(plan.already.map((job) => job.id), [A, B]);
  assert.equal(plan.found, 4);
  assert.equal(plan.message, '2 LinkedIn jobs added. Open Pipeline to review them. 2 were already in your list.');
});

test('the success line names the count of jobs added', () => {
  const plan = planLinkedInImport(`https://www.linkedin.com/jobs/view/${A}`, '');
  assert.equal(plan.message, '1 LinkedIn job added. Open Pipeline to review it.');
  const many = planLinkedInImport(ALERT, '');
  assert.equal(many.message, '4 LinkedIn jobs added. Open Pipeline to review them.');
});

test('a title above the link is kept, and a slug fills in when the paste has no title', () => {
  const text = [
    'Customer Success Lead',
    'Quillfeather Labs',
    'Austin, TX',
    `https://www.linkedin.com/jobs/view/${A}`,
    `https://www.linkedin.com/jobs/view/staff-analyst-quill-${B}/`,
  ].join('\n');
  const offers = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offers[0].title, 'Customer Success Lead');
  assert.equal(offers[0].company, 'Quillfeather Labs');
  assert.equal(offers[1].title, 'Staff Analyst Quill');
  assert.equal(offers[1].company, 'LinkedIn');
  assert.equal(offers[1].url, `https://www.linkedin.com/jobs/view/${B}`);
});

test('a badge line between the location and the link is skipped, not taken as the title', () => {
  const text = [
    'Your job alert',
    '',
    'Senior Widget Director',
    'Example Corp',
    'Dallas, TX',
    '',
    'This company is actively hiring',
    'View job: https://www.linkedin.com/comm/jobs/view/4000000001/?trk=x',
  ].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, 'Senior Widget Director');
  assert.equal(offer.company, 'Example Corp');
  assert.equal(offer.location, 'Dallas, TX');
});

for (const badge of [
  'Apply with resume & profile',
  'This company is actively hiring',
  'Fast growing',
  '1 connection',
  '2 connections',
  '1 school alum',
  '12 school alumni',
  '1,234 connections',
  '1,234 school alumni',
  '$180K-$210K / year',
  '$95,000 - $120,000 / year',
]) {
  test(`the badge "${badge}" above the link does not become the title`, () => {
    const text = [
      'Senior Widget Director',
      'Example Corp',
      'Dallas, TX',
      '',
      badge,
      'View job: https://www.linkedin.com/comm/jobs/view/4000000002/?trk=x',
    ].join('\n');
    const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
    assert.equal(offer.title, 'Senior Widget Director');
    assert.equal(offer.company, 'Example Corp');
    assert.equal(offer.location, 'Dallas, TX');
  });
}

test('several badge lines stacked above the link are all skipped', () => {
  const text = [
    'Senior Widget Director',
    'Example Corp',
    'Dallas, TX',
    '',
    '$180K-$210K / year',
    '2 connections',
    'Fast growing',
    'View job: https://www.linkedin.com/comm/jobs/view/4000000003/?trk=x',
  ].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, 'Senior Widget Director');
  assert.equal(offer.company, 'Example Corp');
});

test('a company whose name contains a badge phrase stays the company', () => {
  const text = [
    'Senior Widget Director',
    'Fast Growing Health Systems',
    'Dallas, TX',
    '',
    'View job: https://www.linkedin.com/comm/jobs/view/4000000004/?trk=x',
  ].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, 'Senior Widget Director');
  assert.equal(offer.company, 'Fast Growing Health Systems');
  assert.equal(offer.location, 'Dallas, TX');
});

test('a title that contains a badge phrase stays the title', () => {
  const text = [
    'Fast Growing Markets Analyst',
    'Example Corp',
    'Dallas, TX',
    '',
    'View job: https://www.linkedin.com/comm/jobs/view/4000000005/?trk=x',
  ].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, 'Fast Growing Markets Analyst');
  assert.equal(offer.company, 'Example Corp');
  assert.equal(offer.location, 'Dallas, TX');
});

test('a standalone badge below a badge-phrase company is skipped and the company is kept', () => {
  const text = [
    'Senior Widget Director',
    'Fast Growing Health Systems',
    'Dallas, TX',
    '',
    'Fast growing',
    '2 connections',
    'View job: https://www.linkedin.com/comm/jobs/view/4000000006/?trk=x',
  ].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, 'Senior Widget Director');
  assert.equal(offer.company, 'Fast Growing Health Systems');
  assert.equal(offer.location, 'Dallas, TX');
});

for (const [label, heading, link] of [
  ['English', 'Your job alert for Chief Marketing Officer in United States', 'View job: https://www.linkedin.com/comm/jobs/view/4000000007/?trk=x'],
  ['German', 'Ihre Jobbenachrichtigung für Cloud-Entwickler in Europäischer Wirtschaftsraum', 'Jobangebot ansehen: https://www.linkedin.com/comm/jobs/view/4000000007/?trk=x'],
]) {
  test(`the ${label} alert heading right above the first job is not taken as its title (#8732)`, () => {
    const text = [heading, 'Senior Widget Director', 'Example Corp', 'Dallas, TX', link].join('\n');
    const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
    assert.equal(offer.title, 'Senior Widget Director');
    assert.equal(offer.company, 'Example Corp');
    assert.equal(offer.location, 'Dallas, TX');
  });
}

for (const [title, company] of [
  ['Software Engineer, AI Platform', 'Example Corp'],
  ['Product Manager, EU', 'Example Corp'],
  ['Senior Widget Director', 'Example Corp, SA'],
]) {
  test(`"${title}" at "${company}" is not read as a City, ST place`, () => {
    const text = [
      title,
      company,
      'Dallas, TX',
      'View job: https://www.linkedin.com/comm/jobs/view/4000000009/?trk=x',
    ].join('\n');
    const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
    assert.equal(offer.title, title);
    assert.equal(offer.company, company);
    assert.equal(offer.location, 'Dallas, TX');
  });
}

test('a title with a comma stays the title when the card has a line below the place', () => {
  const text = [
    'Software Engineer, AI Platform',
    'Example Corp',
    'Dallas, TX',
    'Hybrid',
    'View job: https://www.linkedin.com/comm/jobs/view/4000000011/?trk=x',
  ].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, 'Software Engineer, AI Platform');
  assert.equal(offer.company, 'Example Corp');
  assert.equal(offer.location, 'Hybrid');
});

test('a City, ST line right below the title is still the place when no company is given', () => {
  const text = [
    'Senior Widget Director',
    'Dallas, TX',
    'View job: https://www.linkedin.com/comm/jobs/view/4000000010/?trk=x',
  ].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, 'Senior Widget Director');
  assert.equal(offer.company, 'LinkedIn');
  assert.equal(offer.location, 'Dallas, TX');
});

test('a title that only starts like the alert heading stays the title', () => {
  const text = [
    'Your Job Alerting Platform Engineer',
    'Example Corp',
    'Dallas, TX',
    'View job: https://www.linkedin.com/comm/jobs/view/4000000008/?trk=x',
  ].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, 'Your Job Alerting Platform Engineer');
  assert.equal(offer.company, 'Example Corp');
});

// A recommendations email puts the title on the link's own line and the company
// with the place on the line below, so there is nothing to read above the link.
const RECOMMENDATIONS = [
  'Your job recommendations from LinkedIn',
  '',
  'Top job picks for you<https://www.linkedin.com/comm/jobs/collections/recommended?trackingId=x>',
  '',
  '[Example Corp]<https://www.linkedin.com/comm/jobs/view/4000000001/?trackingId=x>',
  '',
  'Senior Widget Director<https://www.linkedin.com/comm/jobs/view/4000000001/?trackingId=x>',
  '',
  'Example Corp · Springfield, IL, US',
  '',
  '1 connection',
  '',
  '[Sample Industries]<https://www.linkedin.com/comm/jobs/view/4000000002/?trackingId=x>',
  '',
  'Widget Operations Manager<https://www.linkedin.com/comm/jobs/view/4000000002/?trackingId=x>',
  '',
  'Sample Industries · Springfield, IL, US',
].join('\n');

test('a title on the link line and the company below it are read from a recommendations email (#8732)', () => {
  const offers = linkedInOffers(linkedInJobsFromText(RECOMMENDATIONS), RECOMMENDATIONS);
  assert.equal(offers.length, 2);
  assert.deepEqual(offers.map(({ title, company, location }) => ({ title, company, location })), [
    { title: 'Senior Widget Director', company: 'Example Corp', location: 'Springfield, IL, US' },
    { title: 'Widget Operations Manager', company: 'Sample Industries', location: 'Springfield, IL, US' },
  ]);
});

test('the second posting is read when the place under the first is outside the US (#8732)', () => {
  const email = RECOMMENDATIONS
    .replace('Example Corp · Springfield, IL, US', 'Example Corp · Berlin, Germany')
    .replace('Sample Industries · Springfield, IL, US', 'Sample Industries · Munich, Germany');
  const offers = linkedInOffers(linkedInJobsFromText(email), email);
  assert.deepEqual(offers.map(({ title, company, location }) => ({ title, company, location })), [
    { title: 'Senior Widget Director', company: 'Example Corp', location: 'Berlin, Germany' },
    { title: 'Widget Operations Manager', company: 'Sample Industries', location: 'Munich, Germany' },
  ]);
});

test('a complete block above a labelled link keeps a title that has a · in it', () => {
  const email = [
    'Director · Engineering',
    'Acme',
    'Director<https://www.linkedin.com/comm/jobs/view/4000000003/?trackingId=x>',
  ].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(email), email);
  assert.deepEqual({ title: offer.title, company: offer.company }, { title: 'Director · Engineering', company: 'Acme' });
});

for (const label of ['View job:', 'Jobangebot ansehen:']) {
  for (const [form, link] of [
    ['bare', 'https://www.linkedin.com/jobs/view/staff-analyst-4000000007/?trk=x'],
    ['bracketed', '<https://www.linkedin.com/jobs/view/staff-analyst-4000000007/?trk=x>'],
  ]) {
    test(`a "${label}" ${form} link with nothing above it still takes its title from the slug`, () => {
      const text = `${label} ${link}`;
      const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
      assert.equal(offer.title, 'Staff Analyst');
      assert.equal(offer.company, 'LinkedIn');
    });
  }
}

test('two labelled links on one line each keep their own label', () => {
  const text = 'Analyst<https://www.linkedin.com/comm/jobs/view/4000000011/?t=x> Engineer<https://www.linkedin.com/comm/jobs/view/4000000012/?t=x>';
  const offers = linkedInOffers(linkedInJobsFromText(text), text);
  assert.deepEqual(offers.map((offer) => offer.title), ['Analyst', 'Engineer']);
});

test('a logo link and a title link for one posting on the same line give both company and title', () => {
  const text = [
    '[Acme]<https://www.linkedin.com/comm/jobs/view/4000000014/?t=x> Engineer<https://www.linkedin.com/comm/jobs/view/4000000014/?t=y>',
    'Acme · Berlin, Germany',
  ].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, 'Engineer');
  assert.equal(offer.company, 'Acme');
  assert.equal(offer.location, 'Berlin, Germany');
});

test('a place above a labelled link is kept when no place follows it', () => {
  const text = ['Remote', '', 'Engineer<https://www.linkedin.com/comm/jobs/view/4000000013/?t=x>'].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, 'Engineer');
  assert.equal(offer.location, 'Remote');
});

const FIRST_ALERT_JOB = ['Senior Widget Director', 'Example Corp', 'Dallas, TX', ''];

for (const [label, firstLink] of [
  ['a currentJobId link', 'View job: https://www.linkedin.com/comm/search/?currentJobId=4000000001&trk=x'],
  ['a comm/jobs/view link', 'View job: https://www.linkedin.com/comm/jobs/view/4000000001/?trk=x'],
]) {
  for (const [gap, between] of [
    ['a blank line then a badge', ['', 'This company is actively hiring']],
    ['a badge', ['This company is actively hiring']],
  ]) {
    test(`two alerts back to back: ${gap} above the second link does not reach the previous job (${label})`, () => {
      const text = [
        ...FIRST_ALERT_JOB,
        firstLink,
        ...between,
        'View job: https://www.linkedin.com/jobs/view/staff-analyst-northwind-4000000002/?trk=x',
      ].join('\n');
      const offers = linkedInOffers(linkedInJobsFromText(text), text);
      assert.equal(offers.length, 2);
      assert.equal(offers[0].title, 'Senior Widget Director');
      assert.equal(offers[0].company, 'Example Corp');
      assert.equal(offers[0].location, 'Dallas, TX');
      assert.equal(offers[1].title, 'Staff Analyst Northwind');
      assert.equal(offers[1].company, 'LinkedIn');
      assert.equal(offers[1].location, '');
    });
  }
}

test('a tracking number on the link line does not take that posting\'s title', () => {
  const own = '4400001234';
  const other = '4400005678';
  const text = [
    'Analyst',
    'Northwind',
    `https://www.linkedin.com/comm/jobs/view/${own}?trk=eml-${other}`,
    'Shift lead',
    'Sundial Pharmacy',
    `https://www.linkedin.com/jobs/view/${other}`,
  ].join('\n');
  const offers = linkedInOffers(linkedInJobsFromText(text), text);
  assert.deepEqual(offers.map((offer) => offer.url), [
    `https://www.linkedin.com/jobs/view/${own}`,
    `https://www.linkedin.com/jobs/view/${other}`,
  ]);
  assert.equal(offers[0].title, 'Analyst');
  assert.equal(offers[0].company, 'Northwind');
  assert.equal(offers[1].title, 'Shift lead');
  assert.equal(offers[1].company, 'Sundial Pharmacy');
});

test('a pasted title or company longer than the bound is cut, and one at the bound is kept', () => {
  const atLimit = 'T'.repeat(MAX_FIELD_LENGTH);
  const tooLong = `Northwind Market ${'operations '.repeat(40)}`.trim();
  const text = [atLimit, tooLong, `https://www.linkedin.com/jobs/view/${A}`].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, atLimit);
  assert.equal(offer.company.length, MAX_FIELD_LENGTH);
  assert.ok(offer.company.startsWith('Northwind Market operations'));
  assert.ok(offer.company.endsWith('…'));
});

test('a Remote title stays a title, and Remote US or Remote Europe stays a place', () => {
  const titled = [
    'Remote Software Engineer',
    'Northwind Market',
    `https://www.linkedin.com/jobs/view/${A}`,
  ].join('\n');
  const titledOffers = linkedInOffers(linkedInJobsFromText(titled), titled);
  assert.equal(titledOffers[0].title, 'Remote Software Engineer');
  assert.equal(titledOffers[0].company, 'Northwind Market');

  const placed = [
    'Floor lead',
    'Northwind Market',
    'Remote US',
    `https://www.linkedin.com/jobs/view/${A}`,
    'Shift lead',
    'Sundial Pharmacy',
    'Remote Europe',
    `https://www.linkedin.com/jobs/view/${B}`,
    'Counter lead',
    'Northwind Market',
    'Remote',
    `https://www.linkedin.com/jobs/view/${C}`,
  ].join('\n');
  const placedOffers = linkedInOffers(linkedInJobsFromText(placed), placed);
  assert.equal(placedOffers[0].title, 'Floor lead');
  assert.equal(placedOffers[0].company, 'Northwind Market');
  assert.equal(placedOffers[1].title, 'Shift lead');
  assert.equal(placedOffers[1].company, 'Sundial Pharmacy');
  assert.equal(placedOffers[2].title, 'Counter lead');
  assert.equal(placedOffers[2].company, 'Northwind Market');
});

const HOME_POLICY = {
  onsite_locations: ['Austin'],
  onsite_countries: ['United States'],
  remote_countries: ['United States'],
  remote_regions: ['United States'],
};

test('a home city or a remote country on the alert stays on the row and stays eligible', () => {
  const policy = buildWorkplacePolicy(HOME_POLICY);
  const text = [
    'Subject: Business Analyst roles this week',
    'Customer Success Lead',
    'Quillfeather Labs',
    'Austin, TX',
    `https://www.linkedin.com/jobs/view/${A}`,
    'Floor lead',
    'Northwind Market',
    'Remote, US',
    `https://www.linkedin.com/jobs/view/${B}`,
    'Counter lead',
    'Northwind Market',
    'Remote',
    `https://www.linkedin.com/jobs/view/${C}`,
  ].join('\n');
  const offers = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offers[0].title, 'Customer Success Lead');
  assert.equal(offers[0].company, 'Quillfeather Labs');
  assert.equal(offers[0].location, 'Austin, TX');
  assert.equal(policy(offers[0].location, offers[0].title).eligible, true);
  assert.equal(offers[1].title, 'Floor lead');
  assert.equal(offers[1].company, 'Northwind Market');
  assert.equal(offers[1].location, 'Remote, US');
  assert.equal(policy(offers[1].location, offers[1].title).eligible, true);
  assert.equal(offers[2].title, 'Counter lead');
  assert.equal(offers[2].company, 'Northwind Market');
  assert.equal(offers[2].location, 'Remote');
  assert.equal(policy(offers[2].location, offers[2].title).reason, 'remote_eligibility_unconfirmed');
});

test('a subject that names a city is not stored as the place', () => {
  const text = [
    'Subject: Business Analyst in Denver',
    'Customer Success Lead',
    'Quillfeather Labs',
    `https://www.linkedin.com/jobs/view/${A}`,
  ].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, 'Customer Success Lead');
  assert.equal(offer.company, 'Quillfeather Labs');
  assert.equal(offer.location, '');
});

test('the CLI keeps the place on the pipeline row and in scan history', () => {
  const root = sandbox();
  try {
    const text = [
      'Customer Success Lead',
      'Quillfeather Labs',
      'Austin, TX',
      `https://www.linkedin.com/jobs/view/${A}`,
      'Floor lead',
      'Northwind Market',
      'Remote, US',
      `https://www.linkedin.com/jobs/view/${B}`,
    ].join('\n');
    const result = runCli(root, ['--json'], text);
    assert.equal(result.status, 0, result.stderr);
    const pipeline = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
    assert.match(pipeline, new RegExp(`https://www.linkedin.com/jobs/view/${A} \\| Quillfeather Labs \\| Customer Success Lead \\| Austin, TX`));
    assert.match(pipeline, new RegExp(`https://www.linkedin.com/jobs/view/${B} \\| Northwind Market \\| Floor lead \\| Remote, US`));
    const history = readFileSync(join(root, 'data', 'scan-history.tsv'), 'utf8');
    const rows = history.split('\n').filter((line) => line.startsWith('http')).map(parseScanHistoryLine);
    const policy = buildWorkplacePolicy(HOME_POLICY);
    const austin = rows.find((row) => row.url.endsWith(A));
    const remote = rows.find((row) => row.url.endsWith(B));
    assert.equal(austin.location, 'Austin, TX');
    assert.equal(remote.location, 'Remote, US');
    assert.equal(policy(austin.location, austin.title).eligible, true);
    assert.equal(policy(remote.location, remote.title).eligible, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the CLI writes the title from the line above the link', () => {
  const root = sandbox();
  try {
    const text = [
      'Customer Success Lead',
      'Quillfeather Labs',
      `https://www.linkedin.com/jobs/view/${A}`,
    ].join('\n');
    const result = runCli(root, ['--json'], text);
    assert.equal(result.status, 0, result.stderr);
    const pipeline = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
    assert.match(pipeline, /Customer Success Lead/);
    assert.match(pipeline, /Quillfeather Labs/);
    assert.match(JSON.parse(result.stdout).message, /Open Pipeline to review it/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an empty paste explains what to copy', () => {
  const plan = planLinkedInImport('   ', '');
  assert.equal(plan.added.length, 0);
  assert.equal(plan.found, 0);
  assert.match(plan.message, /No LinkedIn jobs found/);
});

test('a second import of the same alert adds nothing', () => {
  const first = planLinkedInImport(ALERT, '');
  const pipeline = first.added.map((job) => `- [ ] ${job.url} | LinkedIn | Job alert`).join('\n');
  const second = planLinkedInImport(ALERT, pipeline);
  assert.equal(second.added.length, 0);
  assert.equal(second.already.length, first.found);
  assert.match(second.message, /already in your list/);
});

test('doctor tells you to paste an alert and skip Google', () => {
  assert.match(LINKEDIN_DOCTOR_LABEL, /paste an alert email/);
  assert.match(LINKEDIN_DOCTOR_LABEL, /node linkedin-import\.mjs/);
  assert.match(LINKEDIN_DOCTOR_LABEL, /No Google account/);
  assert.match(linkedInPluginFix('gmail'), /skip Google setup/);
  assert.equal(linkedInPluginFix('linkedin-alerts'), null);
  assert.equal(linkedInPluginFix('notion'), null);
});

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'linkedin-import-'));
  mkdirSync(join(root, 'data'));
  const pipeline = join(root, 'data', 'pipeline.md');
  writeFileSync(pipeline, '# Pipeline\n\n## Pending\n\n## Processed\n');
  writeFileSync(join(root, 'data', 'applications.md'), '# Applications\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n');
  return root;
}

function runCli(root, args, input, extraEnv = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: root,
    input,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      CAREER_OPS_ROOT: root,
      CAREER_OPS_PIPELINE: '',
      CAREER_OPS_TRACKER: '',
      CAREER_OPS_SCAN_HISTORY: '',
      NO_COLOR: '1',
      ...extraEnv,
    },
  });
}

test('the CLI writes canonical rows and a second run does not duplicate them', () => {
  const root = sandbox();
  try {
    const first = runCli(root, ['--json'], ALERT);
    assert.equal(first.status, 0, first.stderr);
    const parsed = JSON.parse(first.stdout);
    assert.equal(parsed.added, 4);
    assert.equal(parsed.message, '4 LinkedIn jobs added. Open Pipeline to review them.');
    const pipeline = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
    assert.match(pipeline, new RegExp(`https://www.linkedin.com/jobs/view/${A}`));
    assert.doesNotMatch(pipeline, /\/comm\/jobs\/view\//);
    assert.equal(pipeline.split(A).length - 1, 1);

    const second = runCli(root, ['--json'], ALERT);
    assert.equal(second.status, 0, second.stderr);
    const again = JSON.parse(second.stdout);
    assert.equal(again.added, 0);
    const after = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
    assert.equal(after, pipeline);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a pasted email source with a base64 part yields its jobs, with the title kept', () => {
  const plain = `Staff Analyst\nNorthwind\n\nhttps://www.linkedin.com/comm/jobs/view/${A}?trk=eml\n`;
  const html = `<a href="https://www.linkedin.com/comm/jobs/view/${B}?trk=eml">Analyst</a>`;
  const part = (type, body) => [
    '--b1',
    `Content-Type: ${type}; charset=UTF-8`,
    'Content-Transfer-Encoding: base64',
    '',
    ...Buffer.from(body, 'utf8').toString('base64').match(/.{1,76}/g),
    '',
  ];
  const lines = [
    'Subject: Jobs for you at Northwind',
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="b1"',
    '',
    ...part('text/plain', plain),
    ...part('text/html', html),
    '--b1--',
    '',
  ];
  // A browser text box hands over \n; a saved .eml keeps \r\n.
  for (const eol of ['\n', '\r\n']) {
    const root = sandbox();
    try {
      const result = runCli(root, ['--json'], lines.join(eol));
      assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
      assert.equal(JSON.parse(result.stdout).added, 2);
      const pipeline = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
      assert.match(pipeline, new RegExp(`https://www.linkedin.com/jobs/view/${A}.*Northwind.*Staff Analyst`));
      assert.match(pipeline, new RegExp(`https://www.linkedin.com/jobs/view/${B}`));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('a base64 part with blank lines between its lines still yields its jobs', () => {
  const body = `Staff Analyst\nNorthwind\n\nhttps://www.linkedin.com/comm/jobs/view/${A}?trk=eml\n\nData Engineer\nContoso\n\nhttps://www.linkedin.com/comm/jobs/view/${B}?trk=eml\n`;
  const source = (after) => [
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(body, 'utf8').toString('base64').match(/.{1,76}/g).join('\n\n'),
    '',
    after,
  ].join('\n');
  const decoded = decodeBase64Parts(source('Jobs'));
  assert.deepEqual(linkedInJobsFromText(decoded).map((job) => job.id), [A, B]);
  // A word below the part is text, not one more base64 line.
  assert.match(decoded, /\nJobs$/);
});

test('a transfer-encoding header is not taken as the job title', () => {
  const link = `https://www.linkedin.com/comm/jobs/view/${B}?trk=eml`;
  const text = ['Content-Type: text/html', 'Content-Transfer-Encoding: base64', '', Buffer.from(`<a href="${link}">Analyst</a>`, 'utf8').toString('base64')].join('\n');
  const decoded = decodeBase64Parts(text);
  const [offer] = linkedInOffers(linkedInJobsFromText(decoded), decoded);
  assert.doesNotMatch(offer.title, /transfer-encoding/i);
});

test('a transfer-encoding header folded onto a second line reads like the one-line header', () => {
  const html = `<a href="https://www.linkedin.com/comm/jobs/view/${B}?trk=eml">Analyst</a>`;
  const source = (header, eol) => ['Content-Type: text/html', header, '', Buffer.from(html, 'utf8').toString('base64'), ''].join(eol);
  for (const eol of ['\n', '\r\n']) {
    const oneLine = decodeBase64Parts(source('Content-Transfer-Encoding: base64', eol));
    for (const [name, fold] of [['space', `${eol} `], ['tab', `${eol}\t`]]) {
      const mail = source(`Content-Transfer-Encoding:${fold}base64`, eol);
      // The same text, so a leftover "base64" line cannot become the job title.
      assert.equal(decodeBase64Parts(mail), oneLine, name);
      const root = sandbox();
      try {
        const file = join(root, 'alert.eml');
        writeFileSync(file, mail);
        const result = runCli(root, ['--file', file, '--json']);
        assert.equal(result.status, 0, `${name}: ${result.stderr}\n${result.stdout}`);
        assert.equal(JSON.parse(result.stdout).added, 1, name);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test('only a folded base64 transfer-encoding header is joined', () => {
  for (const text of [
    'Content-Transfer-Encoding:\n quoted-printable\n\nbody',
    'Content-Transfer-Encoding:\nbase64\n\nQUJD',
    'Subject:\n base64\n\nQUJD',
    'Content-Transfer-Encoding:\n base64 is an encoding\n\nQUJD',
  ]) assert.equal(decodeBase64Parts(text), text);
});

test('a base64 part is read when the line under its headers holds spaces, or a mark opens the file', () => {
  const html = `<a href="https://www.linkedin.com/comm/jobs/view/${B}?trk=eml">Analyst</a>`;
  const encoded = Buffer.from(html, 'utf8').toString('base64');
  const header = 'Content-Transfer-Encoding: base64';
  for (const eol of ['\n', '\r\n']) {
    for (const [name, top] of [
      ['a space', [header, ' ']],
      ['a tab', [header, '\t']],
      ['two lines of spaces', [header, ' ', '  ']],
      ['a byte order mark', [`\uFEFF${header}`, '']],
      ['a byte order mark and a folded header', ['\uFEFFContent-Transfer-Encoding:', ' base64', '']],
    ]) {
      const root = sandbox();
      try {
        const file = join(root, 'alert.eml');
        writeFileSync(file, [...top, encoded, ''].join(eol));
        const result = runCli(root, ['--file', file, '--json']);
        assert.equal(result.status, 0, `${name}: ${result.stderr}\n${result.stdout}`);
        assert.equal(JSON.parse(result.stdout).added, 1, name);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test('a line of spaces ends the headers only when base64 follows it', () => {
  // Words are letters too, so they would decode to noise.
  const words = `Content-Transfer-Encoding: base64\n \nData Analyst\nNorthwind\nhttps://www.linkedin.com/jobs/view/${A}\n`;
  assert.equal(decodeBase64Parts(words), words);
  // One in the middle of the headers does not hide the blank line below it.
  const encoded = Buffer.from(`https://www.linkedin.com/comm/jobs/view/${B}?trk=eml`, 'utf8').toString('base64');
  for (const rest of [['Content-Type: text/plain'], [` ${'aB3'.repeat(14)}`]]) {
    const mail = ['Content-Transfer-Encoding: base64', 'X-Token:', ' ', ...rest, '', encoded, ''].join('\n');
    assert.deepEqual(linkedInJobsFromText(decodeBase64Parts(mail)).map((job) => job.id), [B], rest[0]);
  }
});

test('one huge base64 line is cut at the size limit, not a crash', () => {
  const huge = 'A'.repeat(7_000_000);
  for (const top of [' ', '\nQUJD\n']) {
    const decoded = decodeBase64Parts(`Content-Transfer-Encoding: base64\n${top}\n${huge}`);
    assert.equal(decoded.length, 2_000_001);
  }
});

test('a paste over the size limit is still refused as too large', () => {
  const root = sandbox();
  try {
    const link = `https://www.linkedin.com/jobs/view/${A}`;
    // The second one is cut to its leading spaces before the size is checked.
    for (const paste of [`${link}\n${'x'.repeat(2_000_000)}`, `${' '.repeat(2_000_001)}${link}`]) {
      const result = runCli(root, ['--json'], paste);
      assert.equal(result.status, 1, result.stderr);
      assert.equal(JSON.parse(result.stdout).error, 'too-large');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a root with no data directory still receives the jobs', () => {
  const root = mkdtempSync(join(tmpdir(), 'linkedin-import-empty-'));
  try {
    const result = runCli(root, ['--json'], `https://www.linkedin.com/jobs/view/${A}\n`);
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
    const pipeline = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
    assert.match(pipeline, new RegExp(`https://www.linkedin.com/jobs/view/${A}`));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failed scan-history write still reports the jobs that were saved', () => {
  const root = sandbox();
  const history = join(root, 'data', 'scan-history.tsv');
  mkdirSync(history);
  try {
    const result = runCli(root, ['--json'], `https://www.linkedin.com/jobs/view/${A}\n`, {
      CAREER_OPS_SCAN_HISTORY: history,
    });
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.added, 1);
    assert.match(parsed.message, /1 LinkedIn job added/);
    assert.match(parsed.message, /scan history could not be updated/);
    assert.doesNotMatch(parsed.message, /Nothing was saved/);
    assert.match(readFileSync(join(root, 'data', 'pipeline.md'), 'utf8'), new RegExp(A));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failed scan-history write says so in the normal output', () => {
  const root = sandbox();
  const history = join(root, 'data', 'scan-history.tsv');
  mkdirSync(history);
  try {
    const result = runCli(root, [], `https://www.linkedin.com/jobs/view/${A}\n`, {
      CAREER_OPS_SCAN_HISTORY: history,
    });
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
    assert.match(result.stdout, /1 LinkedIn job added/);
    assert.match(result.stdout, /scan history could not be updated/);
    assert.doesNotMatch(result.stdout, /Nothing was saved/);
    assert.match(readFileSync(join(root, 'data', 'pipeline.md'), 'utf8'), new RegExp(A));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unreadable tracker stops the import before anything is written', () => {
  const root = sandbox();
  try {
    const applications = join(root, 'data', 'applications.md');
    rmSync(applications);
    mkdirSync(applications);
    const before = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
    const result = runCli(root, ['--json'], `https://www.linkedin.com/jobs/view/${A}\n`);
    assert.ok(exitedNonZero(result), describeSpawn(result, 'unreadable tracker must fail'));
    assert.match(result.stderr, /Nothing was saved/);
    assert.equal(readFileSync(join(root, 'data', 'pipeline.md'), 'utf8'), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('dry-run prints the count and leaves the pipeline untouched', () => {
  const root = sandbox();
  try {
    const before = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
    const result = runCli(root, ['--dry-run'], `https://www.linkedin.com/jobs/view/${A}\n`);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /1 LinkedIn job found/);
    assert.match(result.stdout, /Nothing was saved/);
    assert.equal(readFileSync(join(root, 'data', 'pipeline.md'), 'utf8'), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('doctor output includes the paste path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'doctor-linkedin-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"name":"fixture","version":"0.0.0"}\n');
    // cv.md and profile.yml are required for a passing doctor. This check is
    // about the paste line, so the fixture supplies both and the exit stays 0.
    mkdirSync(join(dir, 'config'));
    writeFileSync(join(dir, 'cv.md'), '# Jane Doe\n\n## Experience\n\nAnalyst at Example Co.\n');
    writeFileSync(join(dir, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jane Doe"\n  email: "jane@example.com"\n');
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(PLAYWRIGHT_STUB).href, DOCTOR, '--target', dir], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, NO_COLOR: '1' },
    });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(`${result.stdout}${result.stderr}`, /LinkedIn jobs: paste an alert email/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
