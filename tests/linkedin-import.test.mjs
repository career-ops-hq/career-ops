import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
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

test('digest cards: blank lines, chips and padding above the link do not shift title, company or location', () => {
  // The shape of a real LinkedIn alert digest (email_job_alert_digest_01):
  // a blank line between the location and the alumni chip, chips between the
  // last card field and the link, `=20` padding lines, and `-----` separators.
  // The old walk stopped at the first blank it met after collecting anything
  // and capped at four lines, so card 1 read title "31 school alumni" /
  // company "LinkedIn" and card 3 read title "Example Marine BV" / company "Schiedam".
  const text = [
    '4 new jobs match your preferences.',
    '           =20',
    'Systeembeheerder',
    'Northwind Nederland',
    'Amsterdam',
    '',
    '31 school alumni',
    `View job: https://www.linkedin.com/comm/jobs/view/${A}?trackingId=3Dx`,
    '',
    '---------------------------------------------------------',
    ' =20',
    '           =20',
    'Medewerker ICT servicedesk/ functioneel beheer',
    'Municipality of Voorbeeldorp',
    'Gemeente Voorbeeldorp',
    '',
    '12 school alumni',
    `View job: https://www.linkedin.com/comm/jobs/view/${B}?trackingId=3Dy`,
    '',
    '---------------------------------------------------------',
    ' =20',
    '           =20',
    'Functioneel applicatiebeheerder EPLAN',
    'Example Marine BV',
    'Schiedam',
    'Fast growing',
    'Apply with resume & profile',
    `View job: https://www.linkedin.com/comm/jobs/view/${C}?trackingId=3Dz`,
  ].join('\n');
  const offers = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offers.length, 3);
  assert.deepEqual(offers.map((offer) => [offer.title, offer.company, offer.location]), [
    ['Systeembeheerder', 'Northwind Nederland', 'Amsterdam'],
    ['Medewerker ICT servicedesk/ functioneel beheer', 'Municipality of Voorbeeldorp', ''],
    ['Functioneel applicatiebeheerder EPLAN', 'Example Marine BV', 'Schiedam'],
  ]);
});

test('single-job alert: the preamble above the card does not become title or company', () => {
  // A one-job alert has no separator above its only card, and the preamble
  // ("Hi Roberto, <Company> is hiring for a … role. This is based on your
  // alert for …") sits directly above the title. The walk collected the
  // preamble, the greeting and a Content-ID line, so the row read company
  // "Hi Roberto,", title "Content-ID: text-body", location = the company.
  const text = [
    'Hi Roberto,',
    'Example Rail is hiring for a Technisch applicatiebeheerder CDE Connect role. Thi=',
    's is based on your alert for ("Systeembeheerder" OR "Applicatiebeheerder").           =20',
    'Technisch applicatiebeheerder CDE Connect',
    'Example Rail BV',
    'Utrecht',
    '',
    '58 school alumni',
    `View job: https://www.linkedin.com/comm/jobs/view/${A}?trackingId=3Dx`,
  ].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, 'Technisch applicatiebeheerder CDE Connect');
  assert.equal(offer.company, 'Example Rail BV');
  assert.equal(offer.location, 'Utrecht');
});

test('single-job alert: a hiring-status line above the card is a chip, not a field', () => {
  // This alert prints "This company is actively hiring" directly above the
  // link, with the card fields above a blank line. Unrecognised, it took one of
  // the three card slots and the row read company "Zeist", title "PGGM".
  const text = [
    'Hi Roberto,',
    'Example Pensioen is hiring for a Security Engineer - Blue Team role. This i=',
    's based on your alert for ("Security Engineer" OR "Security Analyst").           =20',
    'Security Engineer - Blue Team',
    'Example Pensioen',
    'Zeist',
    '',
    'This company is actively hiring',
    `View job: https://www.linkedin.com/comm/jobs/view/${A}?trackingId=3Dx`,
  ].join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  assert.equal(offer.title, 'Security Engineer - Blue Team');
  assert.equal(offer.company, 'Example Pensioen');
  assert.equal(offer.location, 'Zeist');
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
