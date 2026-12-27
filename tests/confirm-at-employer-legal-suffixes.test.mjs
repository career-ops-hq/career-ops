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
  assert.ok(known('The Group Inc.', 'The Group'));
  assert.ok(known('Acme Co., Ltd.', 'Acme Co.'));
});

test('a different name stays a different employer', () => {
  for (const name of ['Acme Robotics Limited', 'Acmeplc', 'Acme Solutions', 'Acme Technologies PLC', 'Acme Company', 'Acme & Co.']) assert.ok(!known(name), name);
  assert.ok(!known('The Corporation', 'The Limited'), 'a name made only of a legal form keeps it');
  assert.ok(known('PLC', 'PLC'));
  assert.ok(!known(', PLC', ''), 'a blank name ties to nothing');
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

test('a board tied only by a shared suffix does not establish that the role is absent', async () => {
  const OTHER = 'https://jobs.lever.co/acme-cv';
  const ask = (company, portalsText, boards) => confirmAtEmployer(
    { url: 'https://uk.indeed.com/viewjob?jk=a1', company, title: 'Senior Data Analyst' },
    { portalsText, candidates: () => [BOARD, OTHER], listBoard: async (url) => boards[url] ?? null },
  );
  const chef = [{ title: 'Pastry Chef', url: `${BOARD}/2` }];
  const absent = await ask('Acme CV', tracked('Acme'), { [BOARD]: chef });
  assert.deepEqual([absent.verdict, absent.complete], ['board_without_role', false]);
  const elsewhere = await ask('Acme CV', tracked('Acme'), { [BOARD]: chef, [OTHER]: [{ title: 'Senior Data Analyst', url: `${OTHER}/1` }] });
  assert.deepEqual([elsewhere.verdict, elsewhere.employerUrl], ['found', `${OTHER}/1`], 'the other boards are still probed');
  for (const company of ['Acme', 'Acme Ltd']) assert.equal((await ask(company, tracked('Acme'), { [BOARD]: chef })).complete, true, company);
  assert.equal((await ask('Acme CV', tracked('Acme CV'), { [BOARD]: chef })).complete, true, 'the same name on both sides');
});

test('a board tied by the name itself is not affected by one tied only by a suffix', async () => {
  const SUFFIX = 'https://jobs.lever.co/acme-cv';
  const portalsText = `tracked_companies:\n  - name: Acme CV\n    careers_url: ${SUFFIX}\n  - name: Acme\n    careers_url: ${BOARD}\n`;
  const ask = (boards) => confirmAtEmployer(
    { url: 'https://uk.indeed.com/viewjob?jk=a1', company: 'Acme', title: 'Senior Data Analyst' },
    { portalsText, candidates: () => [], listBoard: async (url) => boards[url] ?? null },
  );
  const near = await ask({ [BOARD]: [{ title: 'Senior Data Analyst Platform', url: `${BOARD}/1` }], [SUFFIX]: [{ title: 'Senior Data Analyst Finance', url: `${SUFFIX}/1` }] });
  assert.deepEqual([near.verdict, near.employerUrl], ['found', `${BOARD}/1`]);
  const absent = await ask({ [BOARD]: [{ title: 'Pastry Chef', url: `${BOARD}/2` }] });
  assert.deepEqual([absent.verdict, absent.complete], ['board_without_role', true], 'the other board did not answer');
});

test('a normalized history cell does not turn a suffix tie into a sure one', async () => {
  const ask = (company, normalized) => confirmAtEmployer(
    { url: 'https://uk.indeed.com/viewjob?jk=a1', company: 'Acme', title: 'Senior Data Analyst' },
    { historyText: `${BOARD}/9\t2026-10-01\tashby\tPM\t${company}\tadded\t\t\t\t\t\t${normalized}\n`, candidates: () => [], listBoard: async () => [{ title: 'Pastry Chef', url: `${BOARD}/2` }] },
  );
  for (const [company, normalized, complete] of [['Acme CV', 'acme', false], ['Acme', 'acme', true], ['', 'acme', true]]) {
    const result = await ask(company, normalized);
    assert.deepEqual([result.verdict, result.complete], ['board_without_role', complete], company);
  }
});
