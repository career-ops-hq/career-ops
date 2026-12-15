import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmAtEmployer, companySlugs, probeCandidates } from '../confirm-at-employer.mjs';
import { isAggregatorUrl } from '../url-key.mjs';

const BOARD_URLS = [
  'https://web3.career/senior-software-engineer-acme/100000',
  'https://cryptojobslist.com/jobs/senior-engineer-acme',
  'https://cryptocurrencyjobs.co/engineering/acme-senior-engineer/',
  'https://jobs.solana.com/companies/acme/jobs/1-senior-engineer',
  'https://realworkfromanywhere.com/jobs/senior-engineer-acme',
  'https://golangprojects.com/golang-go-job-100000-senior-engineer.html',
  'https://typescriptjobs.net/jobs/senior-engineer-acme',
  'https://removiet.com/jobs/senior-engineer-acme',
];

for (const url of BOARD_URLS) {
  test(`${new URL(url).host} is an aggregator, not an employer posting`, async () => {
    assert.equal(isAggregatorUrl(url), true);
    const r = await confirmAtEmployer({ url, company: 'Acme', title: 'Senior Engineer' }, {
      listBoard: async () => null, checkLiveness: async () => null, candidates: () => [],
    });
    assert.notEqual(r.verdict, 'employer_url');
  });
}

test('companySlugs also returns the name as written, for case-sensitive Lever and Ashby slugs', () => {
  assert.ok(companySlugs('Termius').includes('Termius'));
  assert.ok(companySlugs('Acme Labs').includes('Acme-Labs'));
});

test('companySlugs strips a trailing TLD from a domain-style brand name', () => {
  assert.ok(companySlugs('Blockchain.com').includes('blockchain'));
  assert.ok(companySlugs('Gate.io').includes('gate'));
});

test('probeCandidates includes the case-preserved Lever board', () => {
  assert.ok(probeCandidates('Termius').includes('https://jobs.lever.co/Termius'));
});
