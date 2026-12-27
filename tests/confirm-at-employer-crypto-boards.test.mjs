import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmAtEmployer, companySlugs, probeCandidates } from '../confirm-at-employer.mjs';
import { isAggregatorUrl, aggregatorPostingId } from '../url-key.mjs';

// Shapes taken from real listings on each board.
const BOARD_URLS = [
  'https://web3.career/senior-software-engineer-acme/100000',
  'https://cryptojobslist.com/jobs/senior-engineer-remote-at-acme',
  'https://cryptocurrencyjobs.co/engineering/acme-senior-engineer/',
  'https://jobs.solana.com/companies/acme/jobs/100000-senior-engineer',
  'https://www.realworkfromanywhere.com/jobs/senior-engineer-acme-1000',
  'https://removiet.com/jobs/senior-engineer-ab12cd',
];

for (const url of BOARD_URLS) {
  test(`${new URL(url).host} is an aggregator, not an employer posting`, async () => {
    assert.equal(isAggregatorUrl(url), true);
    const r = await confirmAtEmployer({ url, company: 'Acme', title: 'Senior Engineer' }, {
      listBoard: async () => null, checkLiveness: async () => null, candidates: () => [],
    });
    assert.notEqual(r.verdict, 'employer_url');
  });

  // Without a posting id, two listings with the same title on one board could fold into one tracker row.
  test(`${new URL(url).host} yields a posting id`, () => {
    assert.ok(aggregatorPostingId(url)?.id);
  });
}

test('posting ids tell two listings on one board apart and match one listing across spellings', () => {
  const id = (u) => aggregatorPostingId(u)?.id;
  assert.notEqual(id('https://web3.career/backend-engineer-acme/156662'), id('https://web3.career/backend-engineer-acme/156663'));
  assert.equal(id('https://web3.career/backend-engineer-acme/156662'), id('https://web3.career/other-slug/156662/'));
  assert.notEqual(id('https://removiet.com/jobs/ai-engineer-188quz'), id('https://removiet.com/jobs/ai-engineer-9ly6ut'));
  assert.equal(id('https://realworkfromanywhere.com/jobs/rust-engineer-5290'), id('https://www.realworkfromanywhere.com/jobs/rust-engineer-5290'));
});

test('companySlugs also returns the name as written, for case-sensitive Lever and Ashby slugs', () => {
  assert.ok(companySlugs('Termius').includes('Termius'));
  assert.ok(companySlugs('Acme Labs').includes('Acme-Labs'));
});

test('companySlugs probes a domain-style brand both with and without its TLD', () => {
  assert.ok(companySlugs('Blockchain.com').includes('blockchain'));
  assert.ok(companySlugs('Gate.io').includes('gate'));
  assert.ok(companySlugs('Acme.com').includes('acme-com'));
  assert.ok(companySlugs('Acme.com').includes('acme'));
  assert.ok(companySlugs('X.ai').length > 0);
});

test('probeCandidates includes the case-preserved Lever board', () => {
  assert.ok(new Set(probeCandidates('Termius')).has('https://jobs.lever.co/Termius'));
});
