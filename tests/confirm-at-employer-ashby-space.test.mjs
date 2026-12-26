// tests/confirm-at-employer-ashby-space.test.mjs — an Ashby board id with a
// space (jobs.ashbyhq.com/Acme%20Labs/<id>) maps to its board.
//
// boardOfPosting() built the Ashby board through buildBoardUrl, whose slug set
// refuses `%`, so such a posting mapped to ''. knownBoards() drops '', so the
// board scan history held for the employer was never read: the aggregator
// listing went to slug probing, which asks other boards (acme-labs, acmelabs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { boardOfPosting, confirmAtEmployer, knownBoards } from '../confirm-at-employer.mjs';
import { loadProviders, resolveProvider } from '../providers/_registry.mjs';

const HEADER = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\tfingerprint\tposted_at\ttrust_score\ttrust_flags\tnormalized_company\n';
const POSTING = 'https://jobs.ashbyhq.com/Acme%20Labs/0b1c2d3e-0000-4000-8000-000000000001';
const OTHER = 'https://jobs.ashbyhq.com/Acme%20Labs/0b1c2d3e-0000-4000-8000-000000000002/application';
const BOARD = 'https://jobs.ashbyhq.com/Acme%20Labs';
const row = (url) => `${url}\t2026-11-01\tscan\tSenior Engineer\tAcme Labs\tadded\t\t\t\t\t\tacme labs\n`;

test('an Ashby posting whose board id holds a space maps to that board', () => {
  assert.equal(boardOfPosting(POSTING), BOARD);
  assert.equal(boardOfPosting(OTHER), BOARD);
  assert.deepEqual(knownBoards('Acme Labs', { historyText: HEADER + row(POSTING) }), [BOARD]);
});

test('the Ashby provider reads that board URL as the board the posting is on', async () => {
  const providers = await loadProviders(fileURLToPath(new URL('../providers', import.meta.url)));
  const resolved = resolveProvider({ name: 'Acme Labs', careers_url: BOARD }, providers, { skipIds: ['local-parser'] });
  assert.equal(resolved?.provider?.id, 'ashby');
  assert.deepEqual(resolved.provider.detect({ name: 'Acme Labs', careers_url: BOARD }),
    { url: 'https://api.ashbyhq.com/posting-api/job-board/Acme%20Labs?includeCompensation=true' });
});

test('an aggregator listing is found on the Ashby board scan history holds, without slug probing', async () => {
  const asked = [];
  const result = await confirmAtEmployer(
    { url: 'https://www.linkedin.com/jobs/view/4001', company: 'Acme Labs', title: 'Senior Engineer' },
    {
      historyText: HEADER + row(POSTING),
      listBoard: async (url) => { asked.push(url); return url === BOARD ? [{ title: 'Senior Engineer', url: POSTING }] : null; },
      candidates: () => { throw new Error('slug probing ran although scan history names the board'); },
    },
  );
  assert.equal(result.verdict, 'found', result.evidence);
  assert.equal(result.board, BOARD);
  assert.equal(result.employerUrl, POSTING);
  assert.deepEqual(asked, [BOARD]);
});

test('an employer posting on such a board reports the board', async () => {
  const result = await confirmAtEmployer({ url: POSTING, company: 'Acme Labs', title: 'Senior Engineer' }, { checkLiveness: async () => null });
  assert.equal(result.verdict, 'employer_url');
  assert.equal(result.board, BOARD);
});

test('a malformed or empty encoded board id still maps to no board', () => {
  assert.equal(boardOfPosting('https://jobs.ashbyhq.com/Acme%E0%A4/0b1c2d3e-0000-4000-8000-000000000001'), '');
  assert.equal(boardOfPosting('https://jobs.ashbyhq.com/%20/0b1c2d3e-0000-4000-8000-000000000001'), '');
});
