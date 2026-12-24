// tests/confirm-at-employer-registry.test.mjs — confirm-at-employer.mjs reads
// the employer registry (employers/boards) along with the guessed boards.
// No network and no shipped registry: a temp registry and injected listers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { confirmAtEmployer, makeBoardLister, registryBoards } from '../confirm-at-employer.mjs';

const boardsDir = mkdtempSync(join(tmpdir(), 'confirm-registry-'));
process.on('exit', () => rmSync(boardsDir, { recursive: true, force: true }));
const row = (ats, name, careers_url, extra = {}) => JSON.stringify({ ats, name, careers_url, ...extra });
function shard(ats, letter, lines) {
  mkdirSync(join(boardsDir, ats), { recursive: true });
  writeFileSync(join(boardsDir, ats, `${letter}.ndjson`), `${lines.join('\n')}\n`);
}
shard('breezy', 'a', [
  row('breezy', 'Acme Labs, Inc.', 'https://acme-hq.breezy.hr'),
  row('breezy', 'Acme Labs', 'https://old-acme.breezy.hr', { retired: true }),
  '{not json',
  row('breezy', '???', 'https://noname.breezy.hr'),
]);
shard('rippling', 'a', [row('rippling', 'Acme Labs', 'https://ats.rippling.com/acme-labs')]);
shard('phenom', 'b', [row('phenom', 'Branded Co', 'https://careers.branded.example')]);
shard('greenhouse', 't', [row('greenhouse', 'themill', 'https://job-boards.greenhouse.io/themill')]);

test('registry: whole-name match; retired, excluded and corrupt rows skipped', () => {
  assert.deepEqual(registryBoards('Acme Labs', { boardsDir }), [{ url: 'https://acme-hq.breezy.hr' }]);
});

test('registry: never a substring match', () => {
  assert.deepEqual(registryBoards('The MIL Corporation', { boardsDir }), []);
});

test('registry: a name that normalizes to nothing matches nothing', () => {
  assert.deepEqual(registryBoards('!!!', { boardsDir }), []);
});

test('registry: an unreadable registry gives no hint, not an error', () => {
  assert.deepEqual(registryBoards('Acme Labs', { boardsDir: join(boardsDir, 'absent') }), []);
});

const AGG = 'https://www.linkedin.com/jobs/view/4000000001/';
const REG = 'https://acme-hq.breezy.hr';
const GUESS = 'https://jobs.lever.co/acme';
const posting = { url: AGG, company: 'Acme', title: 'Product Manager' };
const pm = (board) => [{ title: 'Product Manager', url: `${board}/p/1` }];
const other = (board) => [{ title: 'Data Engineer', url: `${board}/p/2` }];

// Confirms `posting` against a fake ATS, recording every board read.
async function confirm(boards, deps = {}) {
  const calls = [];
  const listBoard = async (url) => { calls.push(url); return boards[url] ?? null; };
  const r = await confirmAtEmployer(posting, {
    listBoard, registryBoards: () => [{ url: REG }], candidates: () => [GUESS], ...deps,
  });
  return { r, calls };
}

test('confirm: a registry board holding the role is found', async () => {
  const { r } = await confirm({ [REG]: pm(REG) });
  assert.equal(r.verdict, 'found');
  assert.equal(r.board, REG);
});

test('confirm: role absent reports the registry board, absence not established', async () => {
  const { r } = await confirm({ [REG]: other(REG), [GUESS]: other(GUESS) });
  assert.equal(r.verdict, 'board_without_role');
  assert.equal(r.board, REG);
  assert.equal(r.complete, false);
});

test('confirm: a silent registry board leaves the guessed boards read', async () => {
  const { r } = await confirm({ [GUESS]: pm(GUESS) });
  assert.equal(r.verdict, 'found');
  assert.equal(r.board, GUESS);
});

test('confirm: no board answering is no_board', async () => {
  const { r, calls } = await confirm({});
  assert.equal(r.verdict, 'no_board');
  assert.deepEqual(calls, [REG, GUESS]);
});

test('confirm: a board both listed and guessed is read once', async () => {
  const { calls } = await confirm({ [REG]: other(REG) }, { candidates: () => [REG] });
  assert.deepEqual(calls, [REG]);
});

test('confirm: a board known from portals.yml keeps the registry out', async () => {
  const known = 'https://jobs.ashbyhq.com/acme';
  const portalsText = `tracked_companies:\n  - name: Acme\n    careers_url: ${known}\n`;
  const { r, calls } = await confirm({ [known]: pm(known) }, {
    portalsText, registryBoards: () => assert.fail('registry read'),
  });
  assert.equal(r.board, known);
  assert.deepEqual(calls, [known]);
});

const BRANDED = 'https://careers.branded.example';

test('registry: a board on a company domain carries its system as the provider', () => {
  assert.deepEqual(registryBoards('Branded Co', { boardsDir }), [{ url: BRANDED, provider: 'phenom' }]);
});

test('confirm: the registry provider reaches the board lister, guesses get none', async () => {
  const seen = [];
  await confirmAtEmployer(posting, {
    listBoard: async (url, company, provider) => { seen.push([url, provider]); return null; },
    registryBoards: () => [{ url: BRANDED, provider: 'phenom' }], candidates: () => [GUESS],
  });
  assert.deepEqual(seen, [[BRANDED, 'phenom'], [GUESS, undefined]]);
});

test('lister: an explicit provider reads a board its URL does not identify', async () => {
  const requested = [];
  const request = async (url) => { requested.push(String(url)); throw new Error('offline'); };
  const listBoard = makeBoardLister({ fetchJson: request, fetchText: request });
  await listBoard(BRANDED, 'Branded Co');
  assert.equal(requested.length, 0);
  await listBoard(BRANDED, 'Branded Co', 'phenom');
  assert.ok(requested.length > 0);
  assert.ok(requested.every((u) => new URL(u).origin === BRANDED));
});

test('confirm: the same title on a second board is reported, not dropped', async () => {
  const { r } = await confirm({ [REG]: pm(REG), [GUESS]: pm(GUESS) });
  assert.equal(r.employerUrl, `${REG}/p/1`);
  assert.deepEqual(r.alternates, [{ title: 'Product Manager', url: `${GUESS}/p/1`, board: GUESS }]);
  assert.match(r.evidence, /also/);
});

test('confirm: one board listing the role per location has no alternates', async () => {
  const twice = [...pm(REG), { title: 'Product Manager', url: `${REG}/p/3` }];
  const { r } = await confirm({ [REG]: twice, [GUESS]: other(GUESS) });
  assert.deepEqual(r.alternates, []);
});

for (const [match, title] of [['near', 'Senior Product Manager Platform'], ['contained', 'Senior Product Manager Payments Platform Team']]) {
  test(`confirm: a ${match} title on a second board survives an exact hit elsewhere`, async () => {
    const wanted = { ...posting, title: match === 'near' ? 'Senior Product Manager Platform Team' : 'Senior Product Manager' };
    const r = await confirmAtEmployer(wanted, {
      listBoard: async (url) => (url === REG ? [{ title: wanted.title, url: `${REG}/p/1` }] : [{ title, url: `${GUESS}/p/1` }]),
      registryBoards: () => [{ url: REG }], candidates: () => [GUESS],
    });
    assert.equal(r.match, 'exact');
    assert.deepEqual(r.alternates, [{ title, url: `${GUESS}/p/1`, board: GUESS }]);
  });
}

const SPM = { ...posting, title: 'Senior Product Manager' };
const FULL = 'Senior Product Manager Payments Platform Team';

for (const [name, other] of [['contained', 'Senior Product Manager Risk Fraud'], ['near', 'Senior Product Manager Risk']]) {
  test(`confirm: a second board with another ${name} title does not cancel the first`, async () => {
    const r = await confirmAtEmployer(SPM, {
      listBoard: async (url) => [{ title: url === REG ? other : FULL, url: `${url}/p/1` }],
      registryBoards: () => [{ url: REG }], candidates: () => [GUESS],
    });
    assert.equal(r.verdict, 'found');
    assert.equal(r.alternates.length, 1);
    assert.deepEqual([r.board, r.alternates[0].board].sort(), [REG, GUESS].sort());
  });
}

for (const [name, listed, guess] of [
  ['letter case', 'https://jobs.ashbyhq.com/Acme', 'https://jobs.ashbyhq.com/acme'],
  ['Personio domain', 'https://acme.jobs.personio.com', 'https://acme.jobs.personio.de'],
]) {
  test(`confirm: a guess that respells a registry board by ${name} and answers the same is one board`, async () => {
    const { r } = await confirm({ [listed]: pm(listed), [guess]: pm(guess) }, { registryBoards: () => [{ url: listed }], candidates: () => [guess] });
    assert.equal(r.board, listed);
    assert.deepEqual(r.alternates, []);
  });
}

const UPPER = 'https://jobs.ashbyhq.com/Acme';
const LOWER = 'https://jobs.ashbyhq.com/acme';
for (const [name, boards] of [['is silent', {}], ['holds other postings', { [UPPER]: other(UPPER) }]]) {
  test(`confirm: a respelled guess is read and kept when the registry board ${name}`, async () => {
    const { r } = await confirm({ ...boards, [LOWER]: pm(LOWER) }, { registryBoards: () => [{ url: UPPER }], candidates: () => [LOWER] });
    assert.equal(r.verdict, 'found');
    assert.equal(r.board, LOWER);
  });
}

test('confirm: a portals.yml board keeps its provider', async () => {
  const seen = [];
  const portalsText = `tracked_companies:\n  - name: Acme\n    provider: phenom\n    careers_url: ${BRANDED}\n`;
  await confirmAtEmployer(posting, { portalsText, listBoard: async (url, company, provider) => { seen.push([url, provider]); return []; } });
  assert.deepEqual(seen, [[BRANDED, 'phenom']]);
});

test('confirm: no_board names a registry board that did not answer', async () => {
  const { r } = await confirm({}, { candidates: () => [] });
  assert.equal(r.verdict, 'no_board');
  assert.equal(r.evidence, `no ATS board found for "Acme"; the registry lists ${REG}, which gave no usable answer`);
});

test('confirm: a portals.yml board is read with its whole entry, so absence is not established', async () => {
  const seen = [];
  const portalsText = `tracked_companies:\n  - name: Acme\n    enabled: true\n    provider: phenom\n    phenom: {lang: de_de, selectedFields: {country: [Germany]}}\n    max_pages: 1\n    careers_url: ${BRANDED}\n`;
  const r = await confirmAtEmployer(posting, { portalsText, listBoard: async (...args) => { seen.push(args); return other(BRANDED); } });
  assert.deepEqual(seen, [[BRANDED, 'Acme', 'phenom', { phenom: { lang: 'de_de', selectedFields: { country: ['Germany'] } }, max_pages: 1 }]]);
  assert.equal(r.verdict, 'board_without_role');
  assert.equal(r.complete, false);
});

test('confirm: a plain portals.yml entry still establishes absence', async () => {
  const portalsText = `tracked_companies:\n  - name: Acme\n    enabled: true\n    provider: phenom\n    careers_url: ${BRANDED}\n`;
  const r = await confirmAtEmployer(posting, { portalsText, listBoard: async () => other(BRANDED) });
  assert.equal(r.complete, true);
});

test('lister: the config reaches the provider, so posting links use its prefix', async () => {
  const listBoard = makeBoardLister({
    fetchJson: async () => ({ refineSearch: { totalHits: 1, data: { jobs: [{ jobId: '7', title: 'Product Manager' }] } } }),
  });
  const jobs = await listBoard(BRANDED, 'Branded Co', 'phenom', { phenom: { lang: 'de_de', urlPrefix: 'de/de' } });
  assert.equal(jobs[0].url, `${BRANDED}/de/de/job/7/Product-Manager`);
});

test('confirm: close titles on a board with no single pick are kept in near', async () => {
  const at = (title, board, n) => ({ title, url: `${board}/p/${n}` });
  const r = await confirmAtEmployer({ ...posting, title: 'Senior Product Manager Payments Platform' }, {
    listBoard: async (url) => (url === REG
      ? [at('Senior Product Manager Payments', REG, 1), at('Senior Product Manager Platform', REG, 2)]
      : [at('Senior Product Manager Payments Risk Platform', GUESS, 1)]),
    registryBoards: () => [{ url: REG }], candidates: () => [GUESS],
  });
  assert.equal(r.verdict, 'found');
  assert.equal(r.board, GUESS);
  assert.deepEqual(r.near.map((n) => n.url), [`${REG}/p/1`, `${REG}/p/2`]);
});

test('confirm: every portals.yml entry for a shared URL is read, and settings in any leave absence open', async () => {
  const entry = (extra) => `  - name: Acme\n    provider: phenom\n    careers_url: ${BRANDED}\n${extra}`;
  const portalsText = `tracked_companies:\n${entry('    keywords: [sales]\n')}${entry('')}`;
  const seen = [];
  const listBoard = async (url, company, provider, config) => {
    seen.push(config);
    return config.keywords ? pm(BRANDED) : other(BRANDED);
  };
  const found = await confirmAtEmployer(posting, { portalsText, listBoard });
  assert.deepEqual(seen, [{ keywords: ['sales'] }, {}]);
  assert.equal(found.verdict, 'found');
  const absent = await confirmAtEmployer({ ...posting, title: 'Staff Welder' }, { portalsText, listBoard });
  assert.equal(absent.complete, false);
  assert.match(absent.evidence, /2 roles/);
});

test('confirm: a respelled guess with another title under the same link is kept', async () => {
  const at = (title) => [{ title, url: `${UPPER}/p/1` }];
  const { r } = await confirm({ [UPPER]: at('Data Engineer'), [LOWER]: at('Product Manager') }, { registryBoards: () => [{ url: UPPER }], candidates: () => [LOWER] });
  assert.equal(r.verdict, 'found');
  assert.equal(r.board, LOWER);
});
