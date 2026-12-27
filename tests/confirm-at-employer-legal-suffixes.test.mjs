// A job board often prints an employer's registered name ("Acme Limited", "Acme
// PLC") where portals.yml and the board slug say "Acme". confirm-at-employer read
// only a few legal forms, so such an employer came back as no_board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { companySlugs, confirmAtEmployer, knownBoards } from '../confirm-at-employer.mjs';
import { LEGAL_SUFFIXES } from '../tracker-utils.mjs';

const BOARD = 'https://jobs.ashbyhq.com/acme';
const tracked = (name) => `tracked_companies:\n  - name: ${JSON.stringify(name)}\n    careers_url: ${BOARD}\n`;
const known = (company, name = 'Acme') => knownBoards(company, { portalsText: tracked(name) }).length === 1;

test('every shared legal suffix names the same employer, on either side', () => {
  for (const suffix of LEGAL_SUFFIXES.filter((word) => word !== 'company' && word !== 'co')) {
    assert.ok(known(`Acme ${suffix.toUpperCase()}`), `listing: ${suffix}`);
    assert.ok(known('Acme', `Acme ${suffix}`), `portals.yml: ${suffix}`);
  }
});

test('dotted and chained forms are read too', () => {
  for (const name of ['Acme Pvt. Ltd.', 'Acme, L.L.C.', 'Acme S.p.A.', 'Acme B.V.', 'Acme s.r.o.', 'Acme Co., Ltd.', 'Acme GmbH & Co. KG', 'Acme Pty Ltd', 'Acme Holding PLC']) {
    assert.ok(known(name), name);
  }
});

test('a German compound form is read with or without its spaces', () => {
  for (const name of ['Acme GmbH & Co.KG', 'Acme GmbH&Co. KG', 'Acme GmbH&Co.KG']) assert.ok(known(name), name);
});

test('a legal form added to a name made of one is still dropped', () => {
  assert.ok(known('The Limited Inc.', 'The Limited'));
  assert.ok(known('The Limited', 'The Limited'));
});

test('a different name stays a different employer', () => {
  for (const name of ['Acme Robotics Limited', 'Acmeplc', 'Acme Solutions', 'Acme Technologies PLC', 'Acme Company', 'Acme & Co.']) assert.ok(!known(name), name);
  assert.ok(!known('The Corporation', 'The Limited'), 'a name made only of a legal form keeps it');
  assert.ok(known('PLC', 'PLC'));
});

test('the short name is probed as well as the full one, which can be the brand', () => {
  for (const slug of ['barclays', 'Barclays', 'barclays-plc', 'barclaysplc']) assert.ok(companySlugs('Barclays PLC').includes(slug), slug);
  assert.ok(companySlugs('Pilot Company').includes('pilot-company'));
  assert.ok(companySlugs('Blockchain.com Limited').includes('blockchain'));
  assert.deepEqual(companySlugs('Acme Ltd'), ['acme', 'Acme']);
  assert.deepEqual(companySlugs('The Limited').filter((slug) => slug.toLowerCase() === 'the'), []);
});

test('a listing under the registered name is confirmed on the known board', async () => {
  const result = await confirmAtEmployer(
    { url: 'https://uk.indeed.com/viewjob?jk=a1', company: 'Acme Limited', title: 'Senior Data Analyst' },
    {
      portalsText: tracked('Acme'),
      candidates: () => [],
      listBoard: async (url) => (url === BOARD ? [{ title: 'Senior Data Analyst', url: `${BOARD}/1` }] : null),
    },
  );
  assert.deepEqual([result.verdict, result.match, result.employerUrl], ['found', 'exact', `${BOARD}/1`]);
});
