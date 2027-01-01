// tests/confirm-at-employer-history-vendors.test.mjs — confirm-at-employer
// reads the employer's board from scan history on every ATS whose posting
// links the scanner's history-seed rule reduces to the board.
//
// boardOfPosting() mapped Greenhouse, Lever, Ashby, SmartRecruiters, Workable,
// Workday, HiBob, HireHive, Zoho Recruit, Recruitee, BambooHR, Breezy,
// Pinpoint, Rippling, JOIN and Personio postings to their board and gave ''
// for every other ATS. knownBoards() drops '', so a scan-history posting on a
// Teamtailor, JazzHR, ApplicantPro, Oracle Cloud or iCIMS board was never read
// as the employer's board: the aggregator listing went to slug probing, which
// covers none of those ATSs, and came back `no_board`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { boardOfPosting, confirmAtEmployer, knownBoards, makeBoardLister } from '../confirm-at-employer.mjs';
import { loadProviders, resolveProvider } from '../providers/_registry.mjs';

const HEADER = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\tfingerprint\tposted_at\ttrust_score\ttrust_flags\tnormalized_company\n';
const row = (url, title = 'Senior Engineer') => `${url}\t2026-11-01\tscan\t${title}\tAcme\tadded\t\t\t\t\t\tacme\n`;
const ORACLE = 'https://acme.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1';

// [provider id, a careers_url for the board, two postings on it in the form the provider writes]
const CASES = [
  ['applicantpro', 'https://acme.applicantpro.com/jobs/', 'https://acme.applicantpro.com/jobs/123456', 'https://acme.applicantpro.com/jobs/654321'],
  ['csod', 'https://acme.csod.com/ux/ats/careersite/1/home?c=acme', 'https://acme.csod.com/ux/ats/careersite/1/home/requisition/123?c=acme', 'https://acme.csod.com/ux/ats/careersite/1/home/requisition/456?c=acme'],
  ['gem', 'https://jobs.gem.com/acme', 'https://jobs.gem.com/acme/am9icG9zdDox', 'https://jobs.gem.com/acme/am9icG9zdDoy'],
  ['homerun', 'https://acme.homerun.co', 'https://acme.homerun.co/senior-engineer', 'https://acme.homerun.co/product-designer'],
  ['icims', 'https://careers-acme.icims.com/jobs/search?ss=1', 'https://careers-acme.icims.com/jobs/1234/senior-engineer/job', 'https://careers-acme.icims.com/jobs/5678/product-designer/job'],
  ['inhire', 'https://acme.inhire.app', 'https://acme.inhire.app/vagas/abc123/senior-engineer', 'https://acme.inhire.app/vagas/def456/product-designer'],
  ['inrecruiting', 'https://acme.intervieweb.it/it/career', 'https://acme.intervieweb.it/jobs/senior-engineer-123/it/', 'https://acme.intervieweb.it/jobs/product-designer-456/it/'],
  ['jazzhr', 'https://acme.applytojob.com/apply', 'https://acme.applytojob.com/apply/AbCdEf/Senior-Engineer', 'https://acme.applytojob.com/apply/GhIjKl/Product-Designer'],
  ['jobvite', 'https://jobs.jobvite.com/acme', 'https://jobs.jobvite.com/acme/job/oAbC123', 'https://jobs.jobvite.com/acme/job/oDeF456'],
  ['keka', 'https://acme.keka.com/careers', 'https://acme.keka.com/careers/jobdetails/12345', 'https://acme.keka.com/careers/jobdetails/67890'],
  ['oraclecloud', `${ORACLE}/jobs`, `${ORACLE}/job/12345`, `${ORACLE}/job/67890?utm_medium=jobshare`],
  ['polymer', 'https://jobs.polymer.co/acme', 'https://jobs.polymer.co/acme/12345', 'https://jobs.polymer.co/acme/67890'],
  ['schoolspring', 'https://acme.schoolspring.com/', 'https://acme.schoolspring.com/?jobid=123', 'https://acme.schoolspring.com/?jobid=456'],
  ['teamtailor', 'https://acme.teamtailor.com/jobs', 'https://acme.teamtailor.com/jobs/123456-senior-engineer', 'https://acme.teamtailor.com/jobs/654321-product-designer'],
  ['trakstar', 'https://acme.hire.trakstar.com', 'https://acme.hire.trakstar.com/jobs/fk0abcd', 'https://acme.hire.trakstar.com/jobs/fk0efgh'],
  ['turbohire', 'https://acme.turbohire.co/', 'https://acme.turbohire.co/job/publicjobs/AbCdEf123', 'https://acme.turbohire.co/job/publicjobs/GhIjKl456'],
];

test('a posting on each ATS maps to one board, which its provider reads as the careers page', async () => {
  const providers = await loadProviders(fileURLToPath(new URL('../providers', import.meta.url)));
  for (const [id, careersUrl, posting, other] of CASES) {
    const board = boardOfPosting(posting);
    assert.ok(board, `${id}: ${posting}`);
    assert.equal(boardOfPosting(other), board, `${id}: two postings, one board`);
    const resolved = resolveProvider({ name: 'Acme', careers_url: board }, providers, { skipIds: ['local-parser'] });
    assert.equal(resolved?.provider?.id, id, `${id}: ${board}`);
    assert.deepEqual(
      resolved.provider.detect({ name: 'Acme', careers_url: board }),
      providers.get(id).detect({ name: 'Acme', careers_url: careersUrl }),
      `${id}: ${board} reads as ${careersUrl}`,
    );
  }
});

test('an aggregator listing is found on the board scan history holds for the employer', async () => {
  for (const [id, , posting] of CASES) {
    const board = boardOfPosting(posting);
    const asked = [];
    const result = await confirmAtEmployer(
      { url: 'https://www.linkedin.com/jobs/view/4001', company: 'Acme', title: 'Senior Engineer' },
      {
        historyText: HEADER + row(posting),
        listBoard: async (url) => { asked.push(url); return url === board ? [{ title: 'Senior Engineer', url: posting }] : null; },
        candidates: () => { throw new Error('slug probing ran although scan history names the board'); },
      },
    );
    assert.equal(result.verdict, 'found', `${id}: ${result.evidence}`);
    assert.equal(result.match, 'exact', id);
    assert.equal(result.board, board, id);
    assert.equal(result.employerUrl, posting, id);
    assert.deepEqual(asked, [board], id);
  }
});

test('a known board without the role establishes the absence', async () => {
  const posting = 'https://acme.teamtailor.com/jobs/123456-senior-engineer';
  const result = await confirmAtEmployer(
    { url: 'https://www.linkedin.com/jobs/view/4002', company: 'Acme', title: 'Staff Data Scientist' },
    {
      historyText: HEADER + row(posting),
      listBoard: async () => [{ title: 'Senior Engineer', url: posting }],
      candidates: () => { throw new Error('slug probing ran'); },
    },
  );
  assert.equal(result.verdict, 'board_without_role');
  assert.equal(result.board, 'https://acme.teamtailor.com');
  assert.equal(result.complete, true);
});

test('an InRecruiting posting keeps its language, so the board read is the one it is listed on', async () => {
  // /en/career lists the English postings and /it/career the Italian ones. A
  // bare tenant host reads as /it/career, where an English title is missing.
  const providers = await loadProviders(fileURLToPath(new URL('../providers', import.meta.url)));
  const posting = 'https://acme.intervieweb.it/jobs/data-analyst-123/en/';
  const board = boardOfPosting(posting);
  assert.equal(board, 'https://acme.intervieweb.it/en/career');
  assert.deepEqual(providers.get('inrecruiting').detect({ name: 'Acme', careers_url: board }), { url: 'https://acme.intervieweb.it/en/career' });
  const asked = [];
  const result = await confirmAtEmployer(
    { url: 'https://www.linkedin.com/jobs/view/4005', company: 'Acme', title: 'Data Analyst' },
    {
      historyText: HEADER + row(posting, 'Data Analyst'),
      listBoard: async (url) => { asked.push(url); return url === board ? [{ title: 'Data Analyst', url: posting }] : []; },
      candidates: () => { throw new Error('slug probing ran'); },
    },
  );
  assert.equal(result.verdict, 'found');
  assert.deepEqual(asked, [board]);
});

test('an Oracle posting that names no site is not read as a board', async () => {
  // A requisition's link can sit outside /sites/<site>/ (an ExternalURL, as in
  // tests/providers/oraclecloud.test.mjs). The provider reads such a URL as
  // the default site CX_1, which can be another board than the posting's.
  const posting = 'https://acme.fa.us2.oraclecloud.com/some/external/link';
  assert.equal(boardOfPosting(posting), '');
  let probed = 0;
  const result = await confirmAtEmployer(
    { url: 'https://www.linkedin.com/jobs/view/4006', company: 'Acme', title: 'Senior Engineer' },
    { historyText: HEADER + row(posting), listBoard: async () => null, candidates: () => { probed++; return []; } },
  );
  assert.equal(probed, 1);
  assert.equal(result.verdict, 'no_board');
  const site = ORACLE.replace(/CX_1$/, 'CX_1002');
  assert.equal(boardOfPosting(`${site}/job/12345`), site);
});

test('a known ApplicantPro board read in part does not establish the absence', async () => {
  // The list answers with fewer rows than its jobCount: the rest are unread.
  const posting = 'https://acme.applicantpro.com/jobs/123456';
  const listBoard = makeBoardLister({
    fetchText: async () => '<script>new Listing({ organizationId : 1, domainId : 7, getParams : {} })</script>',
    fetchJson: async () => ({ success: true, data: { jobs: [{ id: 123456, title: 'Senior Engineer', jobLocation: 'Remote' }], jobCount: 40 } }),
  });
  const realError = console.error;
  console.error = () => {};
  let result;
  try {
    result = await confirmAtEmployer(
      { url: 'https://www.linkedin.com/jobs/view/4007', company: 'Acme', title: 'Staff Data Scientist' },
      { historyText: HEADER + row(posting), listBoard, candidates: () => { throw new Error('slug probing ran'); } },
    );
  } finally { console.error = realError; }
  assert.equal(result.verdict, 'board_without_role');
  assert.equal(result.board, 'https://acme.applicantpro.com');
  assert.equal(result.complete, false);
});

test('knownBoards gives each history board once', () => {
  const historyText = HEADER
    + row('https://acme.teamtailor.com/jobs/123456-senior-engineer')
    + row('https://acme.teamtailor.com/jobs/654321-product-designer', 'Product Designer')
    + row(`${ORACLE}/job/12345`)
    + row(`${ORACLE}/job/67890`, 'Analyst');
  assert.deepEqual(knownBoards('Acme', { historyText }), ['https://acme.teamtailor.com', ORACLE]);
});

test('control: a posting whose history seed is not its board still gives no board, so the probes run', async () => {
  for (const url of [
    'https://jobs.deel.com/acme/job-details/abc123/overview',
    'https://acme.avature.net/careers/JobDetail/Senior-Engineer/12345',
    'http://acme.teamtailor.com/jobs/123456-senior-engineer',
    'https://careers.acme.example/jobs/123',
  ]) {
    assert.equal(boardOfPosting(url), '', url);
  }
  let probed = 0;
  const result = await confirmAtEmployer(
    { url: 'https://www.linkedin.com/jobs/view/4003', company: 'Acme', title: 'Senior Engineer' },
    {
      historyText: HEADER + row('https://jobs.deel.com/acme/job-details/abc123/overview'),
      listBoard: async () => null,
      candidates: () => { probed++; return []; },
    },
  );
  assert.equal(probed, 1);
  assert.equal(result.verdict, 'no_board');
});
