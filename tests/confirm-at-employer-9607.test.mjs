// tests/confirm-at-employer-9607.test.mjs — the host of every configured
// job_boards entry is a board, whatever its provider, so "confirm at the
// employer" is not skipped for a listing read on a board the user configured
// (#9607).
//
// Run:  node --test tests/confirm-at-employer-9607.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmAtEmployer } from '../confirm-at-employer.mjs';

const posting = (url) => ({ url, company: 'Example', title: 'Backend Engineer' });
// No network: a board listing is not employer evidence, and nothing here may
// reach a board.
const noNetwork = {
  candidates: () => [],
  listBoard: async () => assert.fail('Unexpected board request'),
  checkLiveness: async () => assert.fail('A board listing is not employer evidence'),
};

const BOARDS = `job_boards:
  - name: Senjob
    provider: senjob
    careers_url: https://senjob.com/jobseekers
  - name: JustJoin
    provider: justjoin
    careers_url: https://justjoin.it/offers
  - name: Solid
    provider: solidjobs
    careers_url: https://solid.jobs/offers
`;

test('#9607: a configured board host is a board whatever its provider', async () => {
  for (const url of [
    'https://senjob.com/jobseekers/developpeur-full-stack_e_165134.html',
    'https://www.senjob.com/jobseekers/developpeur-full-stack_e_165134.html',
    'https://justjoin.it/offers/acme-backend',
    'https://solid.jobs/offers/it;abc',
  ]) {
    const r = await confirmAtEmployer(posting(url), { ...noNetwork, portalsText: BOARDS });
    assert.equal(r.verdict, 'no_board', url);
    assert.equal(r.employerUrl, '', url);
  }
});

test('#9607: a configured entry that points at an employer ATS stays the employer board', async () => {
  const portalsText = `job_boards:
  - name: Example
    provider: ashby
    careers_url: https://jobs.ashbyhq.com/example
`;
  const r = await confirmAtEmployer(posting('https://jobs.ashbyhq.com/example/abc'), {
    ...noNetwork,
    portalsText,
    checkLiveness: async () => ({ result: 'active' }),
  });
  assert.equal(r.verdict, 'employer_url');
  assert.equal(r.live, 'open');
});

test('#9607: a lookalike host is not a configured board', async () => {
  for (const url of ['https://senjob.com.evil.example/jobs/1', 'https://notsenjob.com/jobs/1']) {
    const r = await confirmAtEmployer(posting(url), { ...noNetwork, portalsText: BOARDS });
    assert.equal(r.verdict, 'employer_url', url);
  }
});

test('#9607: an unreadable config still leaves the shared aggregator list in charge', async () => {
  const r = await confirmAtEmployer(
    posting('https://www.welcometothejungle.com/en/companies/example/jobs/engineer'),
    { ...noNetwork, portalsText: 'job_boards: [' },
  );
  assert.equal(r.verdict, 'no_board');
});
