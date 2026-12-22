// tests/confirm-at-employer-job-board-hosts.test.mjs: a listing from any board
// configured under `job_boards` in portals.yml needs employer confirmation.
//
// Only Getro hosts were read from portals.yml (#8844). A listing from another
// configured board (Senjob, Just Join IT, Kalibrr, Computrabajo, a Consider VC
// board) got `employer_url`, "employer posting; no ATS API for this host", so
// the confirm-at-employer step AGENTS.md asks for never ran. A job_boards
// entry that points at an employer's own ATS stays an employer board.
import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmAtEmployer } from '../confirm-at-employer.mjs';

const posting = (url) => ({ url, company: 'Example', title: 'Backend Engineer' });
const noNetwork = {
  candidates: () => [],
  listBoard: async () => assert.fail('Unexpected board request'),
  checkLiveness: async () => assert.fail('A board listing is not employer evidence'),
};
const portalsText = [
  'job_boards:',
  '  - name: Senjob',
  '    provider: senjob',
  '    careers_url: https://senjob.com/jobseekers/emploi.html',
  '  - name: Just Join IT',
  '    provider: justjoin',
  '    careers_url: https://justjoin.it/',
  '    enabled: false',
  '  - name: Kalibrr',
  '    provider: kalibrr',
  '    careers_url: https://www.kalibrr.com/home',
  '  - name: Computrabajo Colombia',
  '    careers_url: https://co.computrabajo.com/',
  '  - name: Bessemer portfolio',
  '    provider: consider',
  '    careers_url: https://jobs.bvp.com/jobs',
  '  - name: Employer on Ashby',
  '    provider: ashby',
  '    careers_url: https://jobs.ashbyhq.com/example',
  '',
].join('\n');

test('a listing from a configured job board goes through employer discovery', async () => {
  for (const url of [
    'https://senjob.com/jobseekers/developpeur-full-stack_e_165134.html',
    'https://justjoin.it/job-offer/example-backend-engineer-warszawa-python',
    'https://www.kalibrr.com/c/example/jobs/123456/backend-engineer',
    'https://kalibrr.com/c/example/jobs/123456/backend-engineer',
    'https://co.computrabajo.com/ofertas-de-trabajo/oferta-de-trabajo-de-backend-ABC123',
    'https://jobs.bvp.com/companies/example/jobs/123-backend-engineer',
  ]) {
    let discoveries = 0;
    const r = await confirmAtEmployer(posting(url), { ...noNetwork, portalsText, candidates: () => { discoveries++; return []; } });
    assert.equal(r.verdict, 'no_board', url);
    assert.equal(r.employerUrl, '', url);
    assert.equal(discoveries, 1, url);
  }
});

test('a configured board cannot be the employer link a posting names', async () => {
  const r = await confirmAtEmployer(
    { ...posting('https://www.welcometothejungle.com/en/companies/example/jobs/backend'), origin: 'https://senjob.com/jobseekers/x_e_1.html' },
    { ...noNetwork, portalsText },
  );
  assert.equal(r.verdict, 'no_board');
});

test('a job_boards entry on an employer ATS stays an employer board', async () => {
  const url = 'https://jobs.ashbyhq.com/example/abc';
  const r = await confirmAtEmployer(posting(url), { ...noNetwork, portalsText, checkLiveness: async () => ({ result: 'active' }) });
  assert.equal(r.verdict, 'employer_url');
  assert.equal(r.live, 'open');
});

test('only the configured host and its www twin count, not lookalikes', async () => {
  for (const url of [
    'https://senjob.com.evil.example/jobseekers/x_e_1.html',
    'https://notsenjob.com/jobseekers/x_e_1.html',
    'https://example.com/jobs/1?from=https://senjob.com',
  ]) {
    const r = await confirmAtEmployer(posting(url), { ...noNetwork, portalsText });
    assert.equal(r.verdict, 'employer_url', url);
  }
});

test('a job_boards entry whose provider is an ATS stays an employer board on a branded domain', async () => {
  // atsVendorOf() cannot tell a branded Teamtailor host from a job board, so
  // the entry's own provider decides: a known ATS vendor is the employer's.
  const branded = [
    'job_boards:',
    '  - name: Example careers',
    '    provider: teamtailor',
    '    careers_url: https://careers.example.com/jobs',
    '',
  ].join('\n');
  const url = 'https://careers.example.com/jobs/123-backend-engineer';
  const r = await confirmAtEmployer(posting(url), { ...noNetwork, portalsText: branded, checkLiveness: async () => ({ result: 'active' }) });
  assert.equal(r.verdict, 'employer_url');
  assert.equal(r.employerUrl, url);
});

test('a job_boards entry with an ATS provider but a job-board URL still counts as a board', async () => {
  // A recognized board host is an aggregator whatever the entry's provider says,
  // so the provider exclusion above cannot hide it. On an unrecognized host the
  // provider is the only signal, which is the branded-tenant case.
  const mislabeled = [
    'job_boards:',
    '  - name: LinkedIn search',
    '    provider: greenhouse',
    '    careers_url: https://www.linkedin.com/jobs/search?keywords=backend',
    '  - name: Indeed search',
    '    provider: lever',
    '    careers_url: https://www.indeed.com/jobs?q=backend',
    '',
  ].join('\n');
  for (const url of ['https://www.linkedin.com/jobs/view/123', 'https://www.indeed.com/viewjob?jk=abc']) {
    let discoveries = 0;
    const r = await confirmAtEmployer(posting(url), { ...noNetwork, portalsText: mislabeled, candidates: () => { discoveries++; return []; } });
    assert.equal(r.verdict, 'no_board', url);
    assert.equal(discoveries, 1, url);
  }
});
