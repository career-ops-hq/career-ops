// The same two evaluations of one company and title - one naming the posting
// URL and one not - must give the same tracker rows whatever order they are
// merged in (#10606). The dates decide which evaluation the row keeps:
//
// - Keyed newer than keyless: one row. A keyed evaluation at least as new as
//   the keyless row takes it over; a keyless evaluation older than the keyed
//   row arriving afterwards is recorded as an older evaluation and does not
//   replace the row.
// - Keyed older than keyless: two rows. Neither can claim the other by title
//   alone, so the order they arrive in does not change the outcome either.
// - Same day, both scored: two rows, so neither evaluation's report is left
//   unlinked whichever arrives first.
// - Same day, one side stopped: two rows in either order, so the stop and
//   the evaluation each keep their own row.
// Exact identity - the same posting URL or the same report number - still
// updates the existing row.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeTracker } from '../merge-tracker.mjs';
import { trackerTsvLine } from '../lib/tracker-addition.mjs';
import { extractCellUrl } from '../tracker-parse.mjs';
import { parseAppliedDate, resolveAppliedDate } from '../followup-cadence.mjs';

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';
const SEP = '|---|---|---|---|---|---|---|---|---|---|';
const NO_URL_HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const NO_URL_SEP = '|---|---|---|---|---|---|---|---|---|';
const KEYED_URL = 'https://careers.acme.example/jobs/1001';
const REPORT = (url) => `# Evaluation: Acme\n\n**Score:** 4.0/5 | **URL:** ${url} | **PDF:** not generated\n\n## A. Summary\nA fictional evaluation.\n\n## Job Description (archived verbatim)\nA fictional posting about enterprise software; no candidate data.\n`;
const quiet = { log() {}, warn() {}, error() {} };

let inheritedFollowups;
before(() => {
  inheritedFollowups = process.env.CAREER_OPS_FOLLOWUPS;
  delete process.env.CAREER_OPS_FOLLOWUPS;
});
after(() => {
  if (inheritedFollowups === undefined) delete process.env.CAREER_OPS_FOLLOWUPS;
  else process.env.CAREER_OPS_FOLLOWUPS = inheritedFollowups;
});

function evaluation({ keyed, older, date, num, score, notes }) {
  const d = date ?? (older ? '2026-12-01' : '2026-12-02');
  const n = num ?? (older ? '001' : '002');
  const file = `${n}-acme-${d}.md`;
  const url = keyed ? KEYED_URL : '';
  return {
    file,
    md: REPORT(keyed ? KEYED_URL : 'N/A'),
    tsv: trackerTsvLine({
      num: n, today: d, company: 'Acme', role: 'Solutions Architect',
      score: score ?? (keyed ? '4.2/5' : '4.0/5'),
      url,
      notes: notes ?? (keyed ? 'keyed evaluation' : 'keyless evaluation'),
      reportFile: file,
    }),
  };
}

function makeRoot(header = HEADER, sep = SEP, layout = 'data') {
  const root = mkdtempSync(join(tmpdir(), 'merge-url-order-'));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  mkdirSync(join(root, 'batch', 'tracker-additions'), { recursive: true });
  writeFileSync(join(root, 'batch', 'batch-state.tsv'), '');
  const tracker = layout === 'root'
    ? join(root, 'applications.md')
    : join(root, 'data', 'applications.md');
  writeFileSync(tracker, [header, sep, ''].join('\n'));
  return { root, tracker };
}

function stage(env, ev) {
  writeFileSync(join(env.root, 'reports', ev.file), ev.md);
  writeFileSync(join(env.root, 'batch', 'tracker-additions', `${ev.file.replace(/\.md$/, '')}.tsv`), ev.tsv);
}

function rowsOf(tracker) {
  return readFileSync(tracker, 'utf8').split('\n').filter((l) => /^\|\s*\d+\s*\|/.test(l));
}

function mergeOptions(env) {
  return {
    appsFile: env.tracker,
    dataRoot: env.root,
    batchStateFile: join(env.root, 'batch', 'batch-state.tsv'),
    logger: quiet,
  };
}

async function mergeAll(env, groups) {
  for (const group of groups) {
    for (const ev of group) stage(env, ev);
    assert.equal(await mergeTracker(mergeOptions(env)), 0, 'merge succeeds');
  }
}

function cellsOf(row) {
  return row.split('|').map((s) => s.trim());
}

function urlOf(row) {
  return extractCellUrl(cellsOf(row)[10] ?? '');
}

function assertOneKeyedRow(rows) {
  assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
  const c = cellsOf(rows[0]);
  assert.equal(c[2], '2026-12-02', `the newer date is on the row: ${rows[0]}`);
  assert.equal(c[5], '4.2/5', `the keyed score is on the row: ${rows[0]}`);
  assert.ok(c[8].includes('002-acme-2026-12-02.md'), `the keyed report is on the row: ${rows[0]}`);
  assert.equal(urlOf(rows[0]), KEYED_URL, `the keyed URL is on the row: ${rows[0]}`);
}

function assertTwoRows(rows, keyed, keyless) {
  assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
  const keyedRow = rows.find((r) => r.includes(keyed.file));
  const keylessRow = rows.find((r) => r.includes(keyless.file));
  assert.ok(keyedRow, `the row for the keyed evaluation is missing:\n${rows.join('\n')}`);
  assert.ok(keylessRow, `the row for the keyless evaluation is missing:\n${rows.join('\n')}`);
  assert.equal(urlOf(keyedRow), KEYED_URL, `the keyed row lost its URL: ${keyedRow}`);
  assert.ok(keyedRow.includes('4.2/5'), `the keyed row lost its score: ${keyedRow}`);
  assert.ok(!/https?:\/\//.test(keylessRow), `the keyless row gained a URL: ${keylessRow}`);
  assert.ok(keylessRow.includes('4.0/5'), `the keyless row lost its score: ${keylessRow}`);
}

for (const mergeOrder of ['keyed first', 'keyless first']) {
  test(`keyed newer + keyless older give one row (${mergeOrder})`, async () => {
    const env = makeRoot();
    try {
      const keyed = evaluation({ keyed: true, older: false });
      const keyless = evaluation({ keyed: false, older: true });
      const groups = mergeOrder === 'keyed first' ? [[keyed], [keyless]] : [[keyless], [keyed]];
      await mergeAll(env, groups);
      assertOneKeyedRow(rowsOf(env.tracker));
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });

  test(`keyed older + keyless newer give two rows (${mergeOrder})`, async () => {
    const env = makeRoot();
    try {
      const keyed = evaluation({ keyed: true, older: true });
      const keyless = evaluation({ keyed: false, older: false });
      const groups = mergeOrder === 'keyed first' ? [[keyed], [keyless]] : [[keyless], [keyed]];
      await mergeAll(env, groups);
      assertTwoRows(rowsOf(env.tracker), keyed, keyless);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });

  test(`same-day keyed and keyless evaluations stay two rows (${mergeOrder})`, async () => {
    const env = makeRoot();
    try {
      const keyed = evaluation({ keyed: true, date: '2026-12-02', num: '001', score: '4.2/5' });
      const keyless = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.0/5' });
      const groups = mergeOrder === 'keyed first' ? [[keyed], [keyless]] : [[keyless], [keyed]];
      await mergeAll(env, groups);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      const keyedRow = rows.find((r) => r.includes(keyed.file));
      const keylessRow = rows.find((r) => r.includes(keyless.file));
      assert.ok(keyedRow, `the keyed row is missing:\n${rows.join('\n')}`);
      assert.ok(keylessRow, `the keyless row is missing:\n${rows.join('\n')}`);
      assert.equal(urlOf(keyedRow), KEYED_URL, `the keyed row lost its URL: ${keyedRow}`);
      assert.ok(!/https?:\/\//.test(keylessRow), `the keyless row gained a URL: ${keylessRow}`);
      assert.ok(keyedRow.includes('4.2/5'), `the keyed row lost its score: ${keyedRow}`);
      assert.ok(keylessRow.includes('4.0/5'), `the keyless row lost its score: ${keylessRow}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

for (const mergeOrder of ['keyed first', 'keyless first']) {
  test(`keyed N/A newer + keyless scored older give two rows (${mergeOrder})`, async () => {
    const env = makeRoot();
    try {
      const keyed = evaluation({ keyed: true, older: false, score: 'N/A' });
      const keyless = evaluation({ keyed: false, older: true, score: '4.0/5' });
      const groups = mergeOrder === 'keyed first' ? [[keyed], [keyless]] : [[keyless], [keyed]];
      await mergeAll(env, groups);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      const keyedRow = rows.find((r) => r.includes(keyed.file));
      const keylessRow = rows.find((r) => r.includes(keyless.file));
      assert.ok(keyedRow, `the keyed row is missing:\n${rows.join('\n')}`);
      assert.ok(keylessRow, `the keyless row is missing:\n${rows.join('\n')}`);
      assert.equal(urlOf(keyedRow), KEYED_URL, `the keyed row lost its URL: ${keyedRow}`);
      assert.equal(cellsOf(keyedRow)[5], 'N/A', `the keyed row lost its N/A score: ${keyedRow}`);
      assert.ok(!/https?:\/\//.test(keylessRow), `the keyless row gained a URL: ${keylessRow}`);
      assert.equal(cellsOf(keylessRow)[5], '4.0/5', `the keyless row lost its score: ${keylessRow}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

test('keyed newer + keyless older in one run give one row', async () => {
  const env = makeRoot();
  try {
    const keyed = evaluation({ keyed: true, older: false });
    const keyless = evaluation({ keyed: false, older: true });
    await mergeAll(env, [[keyless, keyed]]);
    assertOneKeyedRow(rowsOf(env.tracker));
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('keyed older + keyless newer in one run give two rows', async () => {
  const env = makeRoot();
  try {
    const keyed = evaluation({ keyed: true, older: true });
    const keyless = evaluation({ keyed: false, older: false });
    await mergeAll(env, [[keyed, keyless]]);
    assertTwoRows(rowsOf(env.tracker), keyed, keyless);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

for (const [label, groups] of [
  ['K1, U2, K3', [[1], [2], [3]]],
  ['K3, U2, K1', [[3], [2], [1]]],
]) {
  test(`keyed re-evaluation sequence gives the same evaluation row (${label})`, async () => {
    const env = makeRoot();
    try {
      const evals = [
        null,
        evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      await mergeAll(env, groups.map((g) => g.map((n) => evals[n])));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
      const c = cellsOf(rows[0]);
      assert.equal(c[2], '2026-12-03', `the keyed re-evaluation date is on the row: ${rows[0]}`);
      assert.equal(c[5], '4.3/5', `the keyed re-evaluation score is on the row: ${rows[0]}`);
      assert.ok(c[8].includes('003-acme-2026-12-03.md'), `the keyed re-evaluation report is on the row: ${rows[0]}`);
      assert.equal(urlOf(rows[0]), KEYED_URL, `the keyed URL is on the row: ${rows[0]}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

for (const [label, groups] of [
  ['K1, U2, K3', [[1], [2], [3]]],
  ['K3, U2, K1', [[3], [2], [1]]],
]) {
  test(`a tracker with no URL column reconciles the keyed re-evaluation (${label})`, async () => {
    const env = makeRoot(NO_URL_HEADER, NO_URL_SEP);
    try {
      const evals = [
        null,
        evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      await mergeAll(env, groups.map((g) => g.map((n) => evals[n])));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
      const c = cellsOf(rows[0]);
      assert.equal(c[2], '2026-12-03', `the keyed re-evaluation date is on the row: ${rows[0]}`);
      assert.equal(c[5], '4.3/5', `the keyed re-evaluation score is on the row: ${rows[0]}`);
      assert.ok(c[8].includes('003-acme-2026-12-03.md'), `the keyed re-evaluation report is on the row: ${rows[0]}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

test('a keyed re-evaluation sequence gives the same row when staged in one batch', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1], evals[2], evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
    const c = cellsOf(rows[0]);
    assert.equal(c[2], '2026-12-03', `the keyed re-evaluation date is on the row: ${rows[0]}`);
    assert.equal(c[5], '4.3/5', `the keyed re-evaluation score is on the row: ${rows[0]}`);
    assert.ok(c[8].includes('003-acme-2026-12-03.md'), `the keyed re-evaluation report is on the row: ${rows[0]}`);
    assert.equal(urlOf(rows[0]), KEYED_URL, `the keyed URL is on the row: ${rows[0]}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('the same report number still updates a row that has no URL', async () => {
  const env = makeRoot();
  try {
    const keyless = evaluation({ keyed: false, older: true });
    stage(env, keyless);
    await mergeTracker(mergeOptions(env));
    // Same report [1], now naming the posting: the report-number tier is identity.
    writeFileSync(join(env.root, 'reports', keyless.file), REPORT(KEYED_URL));
    writeFileSync(join(env.root, 'batch', 'tracker-additions', '001-acme-2026-12-01.tsv'), trackerTsvLine({
      num: '001', today: '2026-12-01', company: 'Acme', role: 'Solutions Architect', score: '4.2/5',
      url: KEYED_URL, notes: 'keyed evaluation', reportFile: keyless.file,
    }));
    await mergeTracker(mergeOptions(env));
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
    assert.equal(urlOf(rows[0]), KEYED_URL, `the URL was not applied: ${rows[0]}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('the same posting URL still updates one row across report numbers', async () => {
  const env = makeRoot();
  try {
    const older = evaluation({ keyed: true, older: true });
    const newer = evaluation({ keyed: true, older: false });
    await mergeAll(env, [[older], [newer]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
    assert.equal(urlOf(rows[0]), KEYED_URL, `the row lost its URL: ${rows[0]}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('two keyless evaluations still complete one row', async () => {
  const env = makeRoot();
  try {
    const older = evaluation({ keyed: false, older: true });
    const newer = evaluation({ keyed: false, older: false });
    await mergeAll(env, [[older], [newer]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});


const WIDE_HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL | Follow-up |';
const WIDE_SEP = '|---|---|---|---|---|---|---|---|---|---|---|';

for (const [label, groups] of [
  ['U then K', (keyless, keyed) => [[keyless], [keyed]]],
  ['K then U', (keyless, keyed) => [[keyed], [keyless]]],
]) {
  test(`a keyed requisition keeps a keyless evaluation apart (${label})`, async () => {
    const env = makeRoot();
    try {
      const keyless = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' });
      const keyed = evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3 Req: AAA111' });
      await mergeAll(env, groups(keyless, keyed));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      const keyedRow = rows.find((r) => r.includes('003-acme-2026-12-03.md'));
      const keylessRow = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
      assert.ok(keyedRow, `the keyed row is missing:\n${rows.join('\n')}`);
      assert.ok(keylessRow, `the keyless row is missing:\n${rows.join('\n')}`);
      assert.equal(urlOf(keyedRow), KEYED_URL, `the keyed row lost its URL: ${keyedRow}`);
      assert.ok(keyedRow.includes('AAA111'), `the keyed row lost its requisition: ${keyedRow}`);
      assert.ok(!/https?:\/\//.test(keylessRow), `the keyless row gained a URL: ${keylessRow}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

for (const order of ['K1, U2, K3', 'K3, U2, K1']) {
  test(`a requisition conflict with the refreshed survivor keeps the keyless row (${order})`, async () => {
    const env = makeRoot();
    try {
      const evals = [
        null,
        evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1 Req: AAA111' }),
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2 Req: BBB222' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      const groups = order === 'K1, U2, K3' ? [[1], [2], [3]] : [[3], [2], [1]];
      await mergeAll(env, groups.map((g) => g.map((n) => evals[n])));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      const keyedRow = rows.find((r) => r.includes('003-acme-2026-12-03.md'));
      const keylessRow = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
      assert.ok(keyedRow, `the keyed row is missing:\n${rows.join('\n')}`);
      assert.ok(keylessRow, `the keyless row with its own requisition is missing:\n${rows.join('\n')}`);
      assert.equal(urlOf(keyedRow), KEYED_URL, `the keyed row lost its URL: ${keyedRow}`);
      assert.ok(keyedRow.includes('AAA111'), `the survivor lost its retained requisition: ${keyedRow}`);
      assert.ok(keylessRow.includes('BBB222'), `the keyless row lost its requisition: ${keylessRow}`);
      assert.ok(!/^https?:/i.test(urlOf(keylessRow)), `the keyless row gained a URL: ${keylessRow}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

for (const [order, groups] of [
  ['K1, U2, K3', [[1], [2], [3]]],
  ['K3, U2, K1', [[3], [2], [1]]],
]) {
  test(`a JD reference conflict with the refreshed survivor keeps the keyless row (${order})`, async () => {
    const env = makeRoot();
    try {
      const evals = [
        null,
        evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1. JD: local:jds/aaa.md' }),
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2. JD: local:jds/bbb.md' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      await mergeAll(env, groups.map((g) => g.map((n) => evals[n])));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      const keyedRow = rows.find((r) => r.includes('003-acme-2026-12-03.md'));
      const keylessRow = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
      assert.ok(keyedRow && keylessRow, `both rows expected:\n${rows.join('\n')}`);
      assert.ok(keyedRow.includes('local:jds/aaa.md'), `the survivor lost its JD reference: ${keyedRow}`);
      assert.ok(keylessRow.includes('local:jds/bbb.md'), `the keyless row lost its JD reference: ${keylessRow}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

test('a note added to a keyless row after its evaluation keeps the row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('| u2 |'), `the keyless row is on the tracker:\n${before}`);
    writeFileSync(env.tracker, before.replace('| u2 |', '| u2; call recruiter back |'));
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(kept, `the keyless row with the user note was removed:\n${rows.join('\n')}`);
    assert.ok(kept.includes('call recruiter back'), `the user note was lost: ${kept}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a value in a custom column keeps the keyless row', async () => {
  const env = makeRoot(WIDE_HEADER, WIDE_SEP);
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const edited = readFileSync(env.tracker, 'utf8').split('\n').map((line) => {
      if (!line.includes('| u2 |')) return line;
      const parts = line.split('|');
      parts[parts.length - 2] = ' 2026-12-10 ';
      return parts.join('|');
    }).join('\n');
    assert.ok(edited.includes('2026-12-10'), `the custom column value was written:\n${edited}`);
    writeFileSync(env.tracker, edited);
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(kept && kept.includes('2026-12-10'), `the custom column value was lost:\n${rows.join('\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});


test('an N/A re-evaluation does not remove a scored keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: 'N/A', notes: 'placeholder' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: 'N/A', notes: 'k3 no score' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]], [evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    const keylessRow = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(keylessRow, `the scored keyless row was removed:\n${rows.join('\n')}`);
    assert.ok(keylessRow.includes('4.1/5'), `the keyless row lost its score: ${keylessRow}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a user note in the first Notes entry keeps the keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: '—' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('002-acme-2026-12-02.md'), `the keyless row is on the tracker:\n${before}`);
    const edited = before.split('\n').map((line) => {
      if (!line.includes('002-acme-2026-12-02.md')) return line;
      const parts = line.split('|');
      parts[9] = ' call recruiter back ';
      return parts.join('|');
    }).join('\n');
    writeFileSync(env.tracker, edited);
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(kept, `the keyless row with the user note was removed:\n${rows.join('\n')}`);
    assert.ok(kept.includes('call recruiter back'), `the user note was lost: ${kept}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

for (const [order, groups] of [
  ['K3, U2', [[3], [2]]],
  ['U2, K3', [[2], [3]]],
]) {
  test(`a missing JD reference keeps the keyless row apart (${order})`, async () => {
    const env = makeRoot();
    try {
      const evals = [
        null,
        null,
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2. JD: local:jds/bbb.md' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      await mergeAll(env, groups.map((g) => g.map((n) => evals[n])));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      const keyedRow = rows.find((r) => r.includes('003-acme-2026-12-03.md'));
      const keylessRow = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
      assert.ok(keyedRow && keylessRow, `both rows expected:\n${rows.join('\n')}`);
      assert.ok(keylessRow.includes('local:jds/bbb.md'), `the keyless row lost its JD reference: ${keylessRow}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

test('a first-entry note with no archived evaluation keeps the keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const mergedDir = join(env.root, 'batch', 'tracker-additions', 'merged');
    for (const name of readdirSync(mergedDir)) {
      if (name.includes('002-acme-2026-12-02')) rmSync(join(mergedDir, name), { force: true });
    }
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('| u2 |'), `the keyless row is on the tracker:\n${before}`);
    writeFileSync(env.tracker, before.replace('| u2 |', '| call recruiter back |'));
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(kept && kept.includes('call recruiter back'), `the user note was lost:\n${rows.join('\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a skipped N/A addition is not provenance for a user-edited keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const mergedDir = join(env.root, 'batch', 'tracker-additions', 'merged');
    for (const name of readdirSync(mergedDir)) {
      if (name.includes('002-acme-2026-12-02')) rmSync(join(mergedDir, name), { force: true });
    }
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('| u2 |'), `the keyless row is on the tracker:\n${before}`);
    writeFileSync(env.tracker, before.replace('| u2 |', '| call recruiter back |'));
    const skippedNa = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: 'N/A', notes: 'call recruiter back' });
    await mergeAll(env, [[skippedNa, evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(kept && kept.includes('call recruiter back'), `the user note was lost:\n${rows.join('\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('set-status text appended to the first note keeps the keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('| u2 |'), `the keyless row is on the tracker:\n${before}`);
    writeFileSync(env.tracker, before.replace('| u2 |', '| u2. call recruiter back |'));
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(kept && kept.includes('call recruiter back'), `the user note was lost:\n${rows.join('\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

for (const mergeOrder of ['keyed first', 'keyless first']) {
  for (const [label, replaced] of [
    ['Location:', 'u2. Location: call recruiter back'],
    ['Re-eval', 'u2. Re-eval 2026-12-09 (4.1\u21924.2)'],
    ['Report:', 'u2. Report: call recruiter back'],
    ['; Location:', 'u2; Location: call recruiter back'],
  ]) {
    test(`user text beginning with a generated prefix keeps the keyless row (${label}, ${mergeOrder})`, async () => {
      const env = makeRoot();
      try {
        const evals = [
          null,
          evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
          evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
          evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
        ];
        const firstPair = mergeOrder === 'keyed first' ? [[evals[1]], [evals[2]]] : [[evals[2]], [evals[1]]];
        await mergeAll(env, firstPair);
        const before = readFileSync(env.tracker, 'utf8');
        assert.ok(before.includes('| u2 |'), `the keyless row is on the tracker:\n${before}`);
        writeFileSync(env.tracker, before.replace('| u2 |', `| ${replaced} |`));
        await mergeAll(env, [[evals[3]]]);
        const rows = rowsOf(env.tracker);
        assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
        const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
        assert.ok(kept, `the keyless row with the user text was removed:\n${rows.join('\n')}`);
        assert.ok(rows.some((r) => r.includes('call recruiter back') || r.includes('Re-eval 2026-12-09')), `the user text was lost:\n${rows.join('\n')}`);
      } finally {
        rmSync(env.root, { recursive: true, force: true });
      }
    });
  }
}

test('a generated Location label confirmed by the archived TSV still folds the keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    evals[2].tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\tlocation',
      `002\t2026-12-02\tAcme\tSolutions Architect\tEvaluated\t4.1/5\t\u274c\t[002](reports/${evals[2].file})\tu2\tParis`, ''].join('\n');
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('| u2; Location: Paris |'), `buildRow appended the location to the keyless row:\n${before}`);
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

for (const layout of ['data', 'root']) {
  for (const kind of ['contact', 'follow-up', 'salary observation', 'active-interviews reference']) {
    test(`a keyless row with a ${kind} of its own is kept when the keyed row is re-evaluated (${layout} layout)`, async () => {
      const env = makeRoot(HEADER, SEP, layout);
      try {
        const evals = [
          null,
          evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
          evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
          evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
        ];
        await mergeAll(env, [[evals[1]], [evals[2]]]);
        const keylessRow = rowsOf(env.tracker).find((r) => r.includes(evals[2].file));
        assert.ok(keylessRow, `the keyless row is on the tracker:\n${readFileSync(env.tracker, 'utf8')}`);
        const keylessNum = Number(cellsOf(keylessRow)[1]);
        if (kind === 'contact') {
          writeFileSync(join(env.root, 'data', 'contacts.tsv'),
            `# name\tcompany\ttype\ttitle\tphone\temail\tlinkedin\ttracker\tnotes\nJo Lee\tAcme\trecruiter\t\t\t\t\t${keylessNum}\t\n`);
        } else if (kind === 'follow-up') {
          writeFileSync(join(env.root, 'data', 'follow-ups.md'),
            `- next #${keylessNum} 2026-12-09 (set 2026-12-09)\n| 1 | ${keylessNum} | 2026-12-05 | Acme | Solutions Architect | Email | - | Sent |\n`);
        } else if (kind === 'salary observation') {
          writeFileSync(join(env.root, 'data', 'salary-observations.tsv'),
            `${keylessNum}\t2026-12-05\tstated\t100k\tUSD\tuser\n`);
        } else {
          writeFileSync(join(env.root, 'data', 'active-interviews.md'),
            `| Company | Stage | Notes |\n|---|---|---|\n| Acme | Screen | #${keylessNum} in tracker |\n`);
        }
        await mergeAll(env, [[evals[3]]]);
        const rows = rowsOf(env.tracker);
        assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
        assert.ok(rows.some((r) => r.includes(evals[2].file)), `the keyless row with its ${kind} was removed:\n${rows.join('\n')}`);
        assert.ok(rows.some((r) => r.includes(evals[3].file)), `the keyed row is missing:\n${rows.join('\n')}`);
      } finally {
        rmSync(env.root, { recursive: true, force: true });
      }
    });
  }
}

test('a redirected follow-up pin protects its effective owner', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const keylessRow = rowsOf(env.tracker).find((r) => r.includes(evals[2].file));
    assert.ok(keylessRow, `the keyless row is on the tracker:\n${readFileSync(env.tracker, 'utf8')}`);
    const keylessNum = Number(cellsOf(keylessRow)[1]);
    writeFileSync(join(env.root, 'data', 'follow-ups.md'),
      `- moved #9 \u2192 #${keylessNum} (2026-12-02)\n- next #9 2026-12-09 (set 2026-12-02)\n`);
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    assert.ok(rows.some((r) => r.includes(evals[2].file)), `the keyless row with its redirected pin was removed:\n${rows.join('\n')}`);
    assert.ok(rows.some((r) => r.includes(evals[3].file)), `the keyed row is missing:\n${rows.join('\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a keyless row with status history is kept when the keyed row is re-evaluated', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const keylessRow = rowsOf(env.tracker).find((r) => r.includes(evals[2].file));
    assert.ok(keylessRow, `the keyless row is on the tracker:\n${readFileSync(env.tracker, 'utf8')}`);
    const keylessNum = Number(cellsOf(keylessRow)[1]);
    writeFileSync(join(env.root, 'data', 'status-log.tsv'),
      `${keylessNum}\t2026-12-02\tApplied\tEvaluated\tset-status\t\n`);
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    assert.ok(rows.some((r) => r.includes(evals[2].file)), `the keyless row with status history was removed:\n${rows.join('\n')}`);
    assert.ok(rows.some((r) => r.includes(evals[3].file)), `the keyed row is missing:\n${rows.join('\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a keyless row with a tracker-adjacent follow-up is kept (root layout)', async () => {
  const env = makeRoot(HEADER, SEP, 'root');
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const keylessRow = rowsOf(env.tracker).find((r) => r.includes(evals[2].file));
    assert.ok(keylessRow, `the keyless row is on the tracker:\n${readFileSync(env.tracker, 'utf8')}`);
    const keylessNum = Number(cellsOf(keylessRow)[1]);
    writeFileSync(join(env.root, 'follow-ups.md'),
      `- next #${keylessNum} 2026-12-09 (set 2026-12-09)\n| 1 | ${keylessNum} | 2026-12-05 | Acme | Solutions Architect | Email | - | Sent |\n`);
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    assert.ok(rows.some((r) => r.includes(evals[2].file)), `the keyless row with its follow-up was removed:\n${rows.join('\n')}`);
    assert.ok(rows.some((r) => r.includes(evals[3].file)), `the keyed row is missing:\n${rows.join('\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('an unreadable ledger warns and skips keyless-row reconciliation', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    assert.ok(rowsOf(env.tracker).some((r) => r.includes(evals[2].file)), 'the keyless row is on the tracker');
    // A directory at the ledger path forces a non-ENOENT read failure.
    mkdirSync(join(env.root, 'data', 'active-interviews.md'));
    stage(env, evals[3]);
    const warnings = [];
    assert.equal(await mergeTracker({
      ...mergeOptions(env),
      logger: { ...quiet, warn: (line) => warnings.push(line) },
    }), 0, 'merge succeeds');
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    assert.ok(rows.some((r) => r.includes(evals[2].file)), `the keyless row was removed:\n${rows.join('\n')}`);
    assert.ok(rows.some((r) => r.includes(evals[3].file)), `the keyed evaluation was not applied:\n${rows.join('\n')}`);
    assert.ok(warnings.some((line) => line.includes('active-interviews.md')), `expected a warning about active-interviews.md:\n${warnings.join('\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

const NO_REPORT_HEADER = '| # | Date | Company | Role | Score | Status | PDF | Notes | URL |';
const NO_REPORT_SEP = '|---|---|---|---|---|---|---|---|---|';

for (const order of ['K1, U2, K3', 'K3, U2, K1']) {
  test(`a generated Report link on a no-Report-column layout still folds the keyless row (${order})`, async () => {
    const env = makeRoot(NO_REPORT_HEADER, NO_REPORT_SEP);
    try {
      const evals = [
        null,
        evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: '' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      const groups = order === 'K1, U2, K3' ? [[1], [2], [3]] : [[3], [2], [1]];
      await mergeAll(env, groups.map((g) => g.map((n) => evals[n])));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
      const c = cellsOf(rows[0]);
      assert.equal(extractCellUrl(c[9] ?? ''), KEYED_URL, `the keyed URL is on the row: ${rows[0]}`);
      assert.ok(c[8].includes('003-acme-2026-12-03.md'), `the keyed report is in Notes: ${rows[0]}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

test('a keyless row that omits the survivor JD reference stays (K1, U2, K3)', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1. JD: local:jds/aaa.md' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]], [evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    const keyedRow = rows.find((r) => r.includes('003-acme-2026-12-03.md'));
    const keylessRow = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(keyedRow, `the keyed row is missing:\n${rows.join('\n')}`);
    assert.ok(keylessRow, `the keyless row that omits the JD reference was removed:\n${rows.join('\n')}`);
    assert.ok(keyedRow.includes('local:jds/aaa.md'), `the survivor lost its JD reference: ${keyedRow}`);
    assert.ok(!/https?:\/\//.test(keylessRow), `the keyless row gained a URL: ${keylessRow}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a keyless row that omits the survivor requisition stays (K1, U2, K3)', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1 Req: AAA111' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]], [evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    const keyedRow = rows.find((r) => r.includes('003-acme-2026-12-03.md'));
    const keylessRow = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(keyedRow, `the keyed row is missing:\n${rows.join('\n')}`);
    assert.ok(keylessRow, `the keyless row that omits the requisition was removed:\n${rows.join('\n')}`);
    assert.ok(keyedRow.includes('AAA111'), `the survivor lost its requisition: ${keyedRow}`);
    assert.ok(!/https?:\/\//.test(keylessRow), `the keyless row gained a URL: ${keylessRow}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a stopped SKIP row is not completed by a same-day keyless evaluation', async () => {
  const env = makeRoot();
  try {
    writeFileSync(env.tracker, [
      HEADER,
      SEP,
      `| 1 | 2026-12-02 | Acme | Solutions Architect | N/A | SKIP | \u274c | [001](../reports/001-acme-2026-12-02.md) | placeholder | ${KEYED_URL} |`,
      '',
    ].join('\n'));
    writeFileSync(join(env.root, 'reports', '001-acme-2026-12-02.md'), REPORT(KEYED_URL));
    const keyless = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.0/5', notes: 'u2 evaluated' });
    await mergeAll(env, [[keyless]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    const stopped = rows.find((r) => r.includes('| SKIP |'));
    const evaluated = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(stopped, `the stopped row is missing:\n${rows.join('\n')}`);
    assert.equal(cellsOf(stopped)[5], 'N/A', `the stopped row's score was replaced: ${stopped}`);
    assert.ok(stopped.includes('001-acme-2026-12-02.md'), `the stopped row's report was replaced: ${stopped}`);
    assert.ok(evaluated, `the keyless evaluation was archived without a row:\n${rows.join('\n')}`);
    assert.equal(cellsOf(evaluated)[5], '4.0/5', `the keyless row lost its score: ${evaluated}`);
    assert.ok(cellsOf(evaluated)[6] === 'Evaluated', `the keyless row lost its Evaluated status: ${evaluated}`);
    assert.ok(!/https?:\/\//.test(evaluated), `the keyless row gained a URL: ${evaluated}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

for (const mergeOrder of ['keyed first', 'keyless first']) {
  test(`same-day keyed Evaluated and keyless SKIP stay two rows (${mergeOrder})`, async () => {
    const env = makeRoot();
    try {
      const keyed = evaluation({ keyed: true, date: '2026-12-02', num: '001', score: '4.0/5', notes: 'keyed evaluation' });
      const keylessSkip = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: 'N/A', notes: 'u2 skipped' });
      keylessSkip.tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
        `002\t2026-12-02\tAcme\tSolutions Architect\tSKIP\tN/A\t❌\t[002](reports/${keylessSkip.file})\tu2 skipped`, ''].join('\n');
      const groups = mergeOrder === 'keyed first' ? [[keyed], [keylessSkip]] : [[keylessSkip], [keyed]];
      await mergeAll(env, groups);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      // Each row is identified by the report it links itself, so the keyed
      // report cannot stand in for the keyless one when the two were merged.
      const evaluatedRow = rows.find((r) => r.includes(keyed.file) && !r.includes(keylessSkip.file));
      const skippedRow = rows.find((r) => r.includes(keylessSkip.file) && !r.includes(keyed.file));
      assert.ok(evaluatedRow, `the keyed Evaluated row is missing:\n${rows.join('\n')}`);
      assert.ok(skippedRow, `the keyless SKIP row is missing:\n${rows.join('\n')}`);
      assert.notEqual(evaluatedRow, skippedRow, `the two reports share one row:\n${rows.join('\n')}`);
      assert.equal(cellsOf(evaluatedRow)[6], 'Evaluated', `the keyed row lost its Evaluated status: ${evaluatedRow}`);
      assert.equal(cellsOf(evaluatedRow)[5], '4.0/5', `the keyed row lost its score: ${evaluatedRow}`);
      assert.equal(urlOf(evaluatedRow), KEYED_URL, `the keyed row lost its URL: ${evaluatedRow}`);
      assert.ok(cellsOf(evaluatedRow)[8].includes(keyed.file), `the keyed row lost its report: ${evaluatedRow}`);
      assert.equal(cellsOf(skippedRow)[6], 'SKIP', `the SKIP row lost its status: ${skippedRow}`);
      assert.equal(cellsOf(skippedRow)[5], 'N/A', `the SKIP row lost its N/A score: ${skippedRow}`);
      assert.ok(cellsOf(skippedRow)[8].includes(keylessSkip.file), `the SKIP row lost its report: ${skippedRow}`);
      assert.ok(!/https?:\/\//.test(skippedRow), `the SKIP row gained a URL: ${skippedRow}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

for (const mergeOrder of ['keyed first', 'keyless first']) {
  test(`same-day keyed SKIP and keyless Evaluated stay two rows (${mergeOrder})`, async () => {
    const env = makeRoot();
    try {
      const keyedSkip = evaluation({ keyed: true, date: '2026-12-02', num: '001', score: 'N/A', notes: 'k1 skipped' });
      keyedSkip.tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl',
        `001\t2026-12-02\tAcme\tSolutions Architect\tSKIP\tN/A\t❌\t[001](reports/${keyedSkip.file})\tk1 skipped\t${KEYED_URL}`, ''].join('\n');
      const keyless = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.0/5', notes: 'u2 evaluated' });
      const groups = mergeOrder === 'keyed first' ? [[keyedSkip], [keyless]] : [[keyless], [keyedSkip]];
      await mergeAll(env, groups);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      const skippedRow = rows.find((r) => r.includes(keyedSkip.file) && !r.includes(keyless.file));
      const evaluatedRow = rows.find((r) => r.includes(keyless.file) && !r.includes(keyedSkip.file));
      assert.ok(skippedRow, `the keyed SKIP row is missing:\n${rows.join('\n')}`);
      assert.ok(evaluatedRow, `the keyless Evaluated row is missing:\n${rows.join('\n')}`);
      assert.notEqual(skippedRow, evaluatedRow, `the two reports share one row:\n${rows.join('\n')}`);
      assert.equal(cellsOf(skippedRow)[6], 'SKIP', `the keyed SKIP row lost its status: ${skippedRow}`);
      assert.equal(urlOf(skippedRow), KEYED_URL, `the keyed SKIP row lost its URL: ${skippedRow}`);
      assert.equal(cellsOf(evaluatedRow)[6], 'Evaluated', `the keyless row lost its Evaluated status: ${evaluatedRow}`);
      assert.equal(cellsOf(evaluatedRow)[5], '4.0/5', `the keyless row lost its score: ${evaluatedRow}`);
      assert.ok(!/https?:\/\//.test(evaluatedRow), `the keyless row gained a URL: ${evaluatedRow}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

for (const [order, groups] of [
  ['K1, U2, K3', [[1], [2], [3]]],
  ['K3, U2, K1', [[3], [2], [1]]],
]) {
  test(`an archived evaluation note with a clause is reconciled, not kept (${order})`, async () => {
    const env = makeRoot();
    try {
      const evals = [
        null,
        evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2; remote preferred' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      await mergeAll(env, groups.map((g) => g.map((n) => evals[n])));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
      const c = cellsOf(rows[0]);
      assert.equal(c[2], '2026-12-03', `the keyed re-evaluation date is on the row: ${rows[0]}`);
      assert.equal(c[5], '4.3/5', `the keyed re-evaluation score is on the row: ${rows[0]}`);
      assert.ok(c[8].includes('003-acme-2026-12-03.md'), `the keyed re-evaluation report is on the row: ${rows[0]}`);
      assert.equal(urlOf(rows[0]), KEYED_URL, `the keyed URL is on the row: ${rows[0]}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

for (const [order, groups] of [
  ['K1, U2, U3, K4', [[1], [2], [3], [4]]],
  ['K4, U3, U2, K1', [[4], [3], [2], [1]]],
  ['K1, U2, U3, K4 one run', [[1, 2, 3, 4]]],
]) {
  test(`a keyless re-evaluation chain gives the same evaluation row (${order})`, async () => {
    const env = makeRoot();
    try {
      const evals = [
        null,
        evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
        evaluation({ keyed: false, date: '2026-12-03', num: '003', score: '4.2/5', notes: 'u3' }),
        evaluation({ keyed: true, date: '2026-12-04', num: '004', score: '4.3/5', notes: 'k4' }),
      ];
      await mergeAll(env, groups.map((g) => g.map((n) => evals[n])));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
      const c = cellsOf(rows[0]);
      assert.equal(c[2], '2026-12-04', `the keyed re-evaluation date is on the row: ${rows[0]}`);
      assert.equal(c[5], '4.3/5', `the keyed re-evaluation score is on the row: ${rows[0]}`);
      assert.ok(c[8].includes('004-acme-2026-12-04.md'), `the keyed re-evaluation report is on the row: ${rows[0]}`);
      assert.equal(urlOf(rows[0]), KEYED_URL, `the keyed URL is on the row: ${rows[0]}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

test('keyless notes edited after a re-evaluation chain keep the keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: false, date: '2026-12-03', num: '003', score: '4.2/5', notes: 'u3' }),
      evaluation({ keyed: true, date: '2026-12-04', num: '004', score: '4.3/5', notes: 'k4' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]], [evals[3]]]);
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('u2. Re-eval 2026-12-03 (4.1→4.2): u3'), `the keyless re-evaluation chain is on the tracker:\n${before}`);
    const edited = before.split('\n').map((line) => {
      if (!line.includes('003-acme-2026-12-03.md')) return line;
      const parts = line.split('|');
      parts[9] = ' u2. Re-eval 2026-12-03 (4.1→4.2): call recruiter back ';
      return parts.join('|');
    }).join('\n');
    writeFileSync(env.tracker, edited);
    await mergeAll(env, [[evals[4]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    const kept = rows.find((r) => r.includes('003-acme-2026-12-03.md'));
    assert.ok(kept, `the edited keyless row was removed:\n${rows.join('\n')}`);
    assert.ok(kept.includes('call recruiter back'), `the user text was lost: ${kept}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

for (const mergeOrder of ['keyed first', 'keyless first']) {
  test(`keyless SKIP older and keyed Evaluated newer stay two rows (${mergeOrder})`, async () => {
    const env = makeRoot();
    try {
      const keyed = evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'keyed evaluation' });
      const keylessSkip = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: 'N/A', notes: 'u2 skipped' });
      keylessSkip.tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
        `002\t2026-12-02\tAcme\tSolutions Architect\tSKIP\tN/A\t\u274c\t[002](reports/${keylessSkip.file})\tu2 skipped`, ''].join('\n');
      const groups = mergeOrder === 'keyed first' ? [[keyed], [keylessSkip]] : [[keylessSkip], [keyed]];
      await mergeAll(env, groups);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      const evaluatedRow = rows.find((r) => r.includes(keyed.file));
      const skippedRow = rows.find((r) => r.includes(keylessSkip.file));
      assert.ok(evaluatedRow, `the keyed Evaluated row is missing:\n${rows.join('\n')}`);
      assert.ok(skippedRow, `the keyless SKIP row is missing:\n${rows.join('\n')}`);
      assert.equal(urlOf(evaluatedRow), KEYED_URL, `the keyed row lost its URL: ${evaluatedRow}`);
      assert.equal(cellsOf(evaluatedRow)[5], '4.3/5', `the keyed row lost its score: ${evaluatedRow}`);
      assert.equal(cellsOf(skippedRow)[6], 'SKIP', `the SKIP row lost its status: ${skippedRow}`);
      assert.equal(cellsOf(skippedRow)[5], 'N/A', `the SKIP row lost its N/A score: ${skippedRow}`);
      assert.ok(!/https?:\/\//.test(skippedRow), `the SKIP row gained a URL: ${skippedRow}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

for (const mergeOrder of ['keyed first', 'keyless first']) {
  test(`a newer keyed evaluation with the same Req updates a stopped keyless row (${mergeOrder})`, async () => {
    const env = makeRoot();
    try {
      const keyed = evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3 Req: AAA111' });
      const keylessSkip = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: 'N/A', notes: 'u2 skipped Req: AAA111' });
      keylessSkip.tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
        `002\t2026-12-02\tAcme\tSolutions Architect\tSKIP\tN/A\t\u274c\t[002](reports/${keylessSkip.file})\tu2 skipped Req: AAA111`, ''].join('\n');
      if (mergeOrder === 'keyless first') {
        await mergeAll(env, [[keylessSkip], [keyed]]);
        const rows = rowsOf(env.tracker);
        assert.equal(rows.length, 1, `one stopped row expected:\n${rows.join('\n')}`);
        const c = cellsOf(rows[0]);
        assert.equal(c[2], '2026-12-03', `the newer date is on the row: ${rows[0]}`);
        assert.equal(c[5], '4.3/5', `the newer score is on the row: ${rows[0]}`);
        assert.equal(c[6], 'SKIP', `the stopped row lost its status: ${rows[0]}`);
        assert.equal(urlOf(rows[0]), KEYED_URL, `the keyed URL is on the row: ${rows[0]}`);
        assert.ok(c[8].includes(keyed.file), `the keyed report is on the row: ${rows[0]}`);
      } else {
        await mergeAll(env, [[keyed], [keylessSkip]]);
        const rows = rowsOf(env.tracker);
        assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
        const evaluatedRow = rows.find((r) => r.includes(keyed.file) && !r.includes(keylessSkip.file));
        const skippedRow = rows.find((r) => r.includes(keylessSkip.file) && !r.includes(keyed.file));
        assert.ok(evaluatedRow, `the keyed Evaluated row is missing:\n${rows.join('\n')}`);
        assert.ok(skippedRow, `the keyless SKIP row is missing:\n${rows.join('\n')}`);
        assert.equal(cellsOf(evaluatedRow)[6], 'Evaluated', `the keyed row lost its Evaluated status: ${evaluatedRow}`);
        assert.equal(cellsOf(evaluatedRow)[5], '4.3/5', `the keyed row lost its score: ${evaluatedRow}`);
        assert.equal(cellsOf(skippedRow)[6], 'SKIP', `the SKIP row lost its status: ${skippedRow}`);
        assert.equal(urlOf(evaluatedRow), KEYED_URL, `the keyed row lost its URL: ${evaluatedRow}`);
        assert.ok(!/https?:\/\//.test(skippedRow), `the SKIP row gained a URL: ${skippedRow}`);
      }
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

for (const [order, groups] of [
  ['K1, U2, K3', [[1], [2], [3]]],
  ['K3, U2, K1', [[3], [2], [1]]],
]) {
  test(`an archived note with a pipe is normalized before provenance comparison (${order})`, async () => {
    const env = makeRoot();
    try {
      const evals = [
        null,
        evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'Remote | Hybrid' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      await mergeAll(env, groups.map((g) => g.map((n) => evals[n])));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
      const c = cellsOf(rows[0]);
      assert.equal(c[2], '2026-12-03', `the keyed re-evaluation date is on the row: ${rows[0]}`);
      assert.equal(c[5], '4.3/5', `the keyed re-evaluation score is on the row: ${rows[0]}`);
      assert.ok(c[8].includes('003-acme-2026-12-03.md'), `the keyed re-evaluation report is on the row: ${rows[0]}`);
      assert.equal(urlOf(rows[0]), KEYED_URL, `the keyed URL is on the row: ${rows[0]}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

for (const [order, groups] of [
  ['K1, U2, K3', [[1], [2], [3]]],
  ['K1, K3, U2', [[1], [3], [2]]],
]) {
  test(`a stopped keyed survivor keeps the keyless evaluation (${order})`, async () => {
    const env = makeRoot();
    try {
      const evals = [
        null,
        evaluation({ keyed: true, date: '2026-12-01', num: '001', score: 'N/A', notes: 'k1 skipped' }),
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      evals[1].tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl',
        `001\t2026-12-01\tAcme\tSolutions Architect\tSKIP\tN/A\t\u274c\t[001](reports/${evals[1].file})\tk1 skipped\t${KEYED_URL}`, ''].join('\n');
      await mergeAll(env, groups.map((g) => g.map((n) => evals[n])));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      const stoppedRow = rows.find((r) => r.includes(evals[3].file));
      const keylessRow = rows.find((r) => r.includes(evals[2].file) && !r.includes(evals[3].file));
      assert.ok(stoppedRow, `the stopped keyed row is missing:\n${rows.join('\n')}`);
      assert.ok(keylessRow, `the keyless evaluation row was removed:\n${rows.join('\n')}`);
      assert.equal(cellsOf(stoppedRow)[6], 'SKIP', `the keyed row lost its stopped status: ${stoppedRow}`);
      assert.equal(urlOf(stoppedRow), KEYED_URL, `the keyed row lost its URL: ${stoppedRow}`);
      assert.equal(cellsOf(keylessRow)[5], '4.1/5', `the keyless row lost its score: ${keylessRow}`);
      assert.ok(!/https?:\/\//.test(keylessRow), `the keyless row gained a URL: ${keylessRow}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

for (const [label, closesRow] of [['closed-pipe', true], ['unclosed', false]]) {
  test(`a same-day keyed evaluation stays apart from a keyless row with a ${label} ending`, async () => {
    const env = makeRoot();
    try {
      const keylessFile = '002-acme-2026-12-02.md';
      // Same company, title and day as the keyed evaluation; the unclosed
      // variant drops the trailing pipe (tracker-parse.mjs:511-514).
      const keylessRow = `| 1 | 2026-12-02 | Acme | Solutions Architect | 4.0/5 | Evaluated | \u274c | [002](../reports/${keylessFile}) | keyless evaluation | N/A${closesRow ? ' |' : ''}`;
      writeFileSync(env.tracker, [HEADER, SEP, keylessRow, ''].join('\n'));
      writeFileSync(join(env.root, 'reports', keylessFile), REPORT('N/A'));
      const keyed = evaluation({ keyed: true, date: '2026-12-02', num: '001', score: '4.2/5', notes: 'keyed evaluation' });
      await mergeAll(env, [[keyed]]);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      const keyedRow = rows.find((r) => r.includes(keyed.file));
      const keylessKept = rows.find((r) => r.includes(keylessFile) && !r.includes(keyed.file));
      assert.ok(keyedRow, `the keyed row is missing:\n${rows.join('\n')}`);
      assert.ok(keylessKept, `the keyless row was replaced:\n${rows.join('\n')}`);
      assert.equal(urlOf(keyedRow), KEYED_URL, `the keyed row lost its URL: ${keyedRow}`);
      assert.equal(cellsOf(keyedRow)[5], '4.2/5', `the keyed row lost its score: ${keyedRow}`);
      assert.equal(cellsOf(keylessKept)[5], '4.0/5', `the keyless row lost its score: ${keylessKept}`);
      assert.ok(!/https?:\/\//.test(keylessKept), `the keyless row gained a URL: ${keylessKept}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}


for (const mergeOrder of ['keyed first', 'keyless first']) {
  test(`an older keyless Applied addition keeps its status (${mergeOrder})`, async () => {
    const env = makeRoot();
    try {
      const keyed = evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' });
      const applied = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'applied' });
      applied.tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
        `002\t2026-12-02\tAcme\tSolutions Architect\tApplied\t4.1/5\t❌\t[002](reports/${applied.file})\tapplied`, ''].join('\n');
      const groups = mergeOrder === 'keyed first' ? [[keyed], [applied]] : [[applied], [keyed]];
      await mergeAll(env, groups);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
      const c = cellsOf(rows[0]);
      assert.equal(c[6], 'Applied', `the Applied status was lost: ${rows[0]}`);
      assert.equal(c[2], '2026-12-03', `the keyed date is on the row: ${rows[0]}`);
      assert.equal(c[5], '4.3/5', `the keyed score is on the row: ${rows[0]}`);
      assert.ok(c[8].includes('003-acme-2026-12-03.md'), `the keyed report is on the row: ${rows[0]}`);
      assert.equal(urlOf(rows[0]), KEYED_URL, `the keyed URL is on the row: ${rows[0]}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

test('user text appended after a superseded-report marker keeps the keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('| u2 |'), `the keyless row is on the tracker:\n${before}`);
    writeFileSync(env.tracker, before.replace('| u2 |', '| u2; Superseded report [1] call recruiter back |'));
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(kept, `the keyless row with the user note was removed:\n${rows.join('\n')}`);
    assert.ok(kept.includes('call recruiter back'), `the user note was lost: ${kept}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

for (const [label, marker] of [
  ['older evaluation', 'Superseded report [1] (older evaluation, 2026-12-01, 4/5)'],
  ['downgrade', 'Superseded report [1] (was 4/5)'],
]) {
  test(`a complete corroborated superseded-report marker (${label}) still reconciles the keyless row`, async () => {
    const env = makeRoot();
    try {
      const evals = [
        null,
        evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      await mergeAll(env, [[evals[1]], [evals[2]]]);
      const before = readFileSync(env.tracker, 'utf8');
      assert.ok(before.includes('| u2 |'), `the keyless row is on the tracker:\n${before}`);
      writeFileSync(env.tracker, before.replace('| u2 |', `| u2; ${marker} |`));
      await mergeAll(env, [[evals[3]]]);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
      const c = cellsOf(rows[0]);
      assert.equal(c[2], '2026-12-03', `the keyed re-evaluation date is on the row: ${rows[0]}`);
      assert.ok(c[8].includes('003-acme-2026-12-03.md'), `the keyed re-evaluation report is on the row: ${rows[0]}`);
      assert.equal(urlOf(rows[0]), KEYED_URL, `the keyed URL is on the row: ${rows[0]}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

test('a superseded-report marker whose captured score does not match the archive keeps the keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('| u2 |'), `the keyless row is on the tracker:\n${before}`);
    writeFileSync(env.tracker, before.replace('| u2 |', '| u2; Superseded report [1] (older evaluation, 2026-12-01, 5/5) |'));
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
    const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(kept, `the keyless row was removed:\n${rows.join('\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

for (const mergeOrder of ['keyed first', 'keyless first']) {
  test(`carrying Applied keeps the older keyless application date (${mergeOrder})`, async () => {
    const env = makeRoot();
    try {
      const keyed = evaluation({ keyed: true, date: '2026-12-23', num: '001', score: '4.2/5', notes: 'keyed evaluation' });
      const applied = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.0/5', notes: 'Applied 2026-12-02' });
      applied.tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
        `002\t2026-12-02\tAcme\tSolutions Architect\tApplied\t4.0/5\t\u274c\t[002](reports/${applied.file})\tApplied 2026-12-02`, ''].join('\n');
      const groups = mergeOrder === 'keyed first' ? [[keyed], [applied]] : [[applied], [keyed]];
      await mergeAll(env, groups);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
      const c = cellsOf(rows[0]);
      assert.equal(c[6], 'Applied', `the carried status is on the row: ${rows[0]}`);
      assert.equal(c[2], '2026-12-23', `the newer evaluation date is kept: ${rows[0]}`);
      assert.ok(c[9].includes('Applied 2026-12-02'), `the application-date marker is on the row: ${rows[0]}`);
      const resolved = resolveAppliedDate({ notes: c[9], date: c[2], status: c[6] });
      assert.equal(resolved.appliedDate, '2026-12-02', `the follow-up clock uses the application date: ${rows[0]}`);
      assert.equal(resolved.appDateSource, 'notes', `the application date comes from notes: ${rows[0]}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}


for (const mergeOrder of ['keyed first', 'keyless first']) {
  test(`carrying Applied keeps this row's application date over a cited sibling date (${mergeOrder})`, async () => {
    const env = makeRoot();
    try {
      const keyed = evaluation({ keyed: true, date: '2026-12-23', num: '001', score: '4.2/5', notes: 'keyed evaluation' });
      const applied = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.0/5', notes: 'row 51 applied 2026-09-20; Applied 2026-12-02' });
      applied.tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
        `002\t2026-12-02\tAcme\tSolutions Architect\tApplied\t4.0/5\t\u274c\t[002](reports/${applied.file})\trow 51 applied 2026-09-20; Applied 2026-12-02`, ''].join('\n');
      const groups = mergeOrder === 'keyed first' ? [[keyed], [applied]] : [[applied], [keyed]];
      await mergeAll(env, groups);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
      const c = cellsOf(rows[0]);
      assert.equal(c[6], 'Applied', `the carried status is on the row: ${rows[0]}`);
      assert.equal(c[2], '2026-12-23', `the newer evaluation date is kept: ${rows[0]}`);
      // In keyless-first order the row's own Notes are the applied addition's text
      // verbatim, citation included; only a carried marker must not copy it.
      if (mergeOrder === 'keyed first') assert.ok(!c[9].includes('2026-09-20'), `the cited sibling date was carried onto the row: ${rows[0]}`);
      assert.ok(c[9].includes('Applied 2026-12-02'), `this row's application-date marker is on the row: ${rows[0]}`);
      const resolved = resolveAppliedDate({ notes: c[9], date: c[2], status: c[6] });
      assert.equal(resolved.appliedDate, '2026-12-02', `the follow-up clock uses this row's application date: ${rows[0]}`);
      assert.equal(resolved.appDateSource, 'notes', `the application date comes from notes: ${rows[0]}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

for (const mergeOrder of ['keyed first', 'keyless first']) {
  test(`carrying Applied keeps an estimated application date marked (${mergeOrder})`, async () => {
    const env = makeRoot();
    try {
      const keyed = evaluation({ keyed: true, date: '2026-12-23', num: '001', score: '4.2/5', notes: 'keyed evaluation' });
      const applied = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.0/5', notes: 'Applied ~2026-12-02' });
      applied.tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
        `002\t2026-12-02\tAcme\tSolutions Architect\tApplied\t4.0/5\t\u274c\t[002](reports/${applied.file})\tApplied ~2026-12-02`, ''].join('\n');
      const groups = mergeOrder === 'keyed first' ? [[keyed], [applied]] : [[applied], [keyed]];
      await mergeAll(env, groups);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
      const c = cellsOf(rows[0]);
      assert.equal(c[6], 'Applied', `the carried status is on the row: ${rows[0]}`);
      assert.ok(c[9].includes('Applied ~2026-12-02'), `the estimated-date marker keeps its ~: ${rows[0]}`);
      assert.equal(parseAppliedDate(c[9], { requireExactDate: true }), null, `the carried date is still estimated: ${rows[0]}`);
      const resolved = resolveAppliedDate({ notes: c[9], date: c[2], status: c[6] });
      assert.equal(resolved.appliedDate, '2026-12-02', `the follow-up clock uses the estimated date: ${rows[0]}`);
      assert.equal(resolved.appDateSource, 'notes', `the application date comes from notes: ${rows[0]}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}


const LOCATION_HEADER = '| # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes | URL |';
const LOCATION_SEP = '|---|---|---|---|---|---|---|---|---|---|---|';

for (const mergeOrder of ['keyed first', 'keyless first']) {
  test(`a keyless row with an edited Location cell is kept (${mergeOrder})`, async () => {
    const env = makeRoot(LOCATION_HEADER, LOCATION_SEP);
    try {
      const evals = [
        null,
        evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      const firstPair = mergeOrder === 'keyed first' ? [[evals[1]], [evals[2]]] : [[evals[2]], [evals[1]]];
      await mergeAll(env, firstPair);
      const before = readFileSync(env.tracker, 'utf8');
      assert.ok(before.includes('002-acme-2026-12-02.md'), `the keyless row is on the tracker:\n${before}`);
      const edited = before.split('\n').map((line) => {
        if (!line.includes('002-acme-2026-12-02.md')) return line;
        const parts = line.split('|');
        parts[5] = ' Berlin ';
        return parts.join('|');
      }).join('\n');
      assert.ok(edited.includes('| Berlin |'), `the Location cell was edited:\n${edited}`);
      writeFileSync(env.tracker, edited);
      await mergeAll(env, [[evals[3]]]);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
      assert.ok(kept, `the keyless row with the edited location was removed:\n${rows.join('\n')}`);
      assert.equal(cellsOf(kept)[5], 'Berlin', `the edited location was lost: ${kept}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

test('an unchanged generated Location cell still folds the keyless row', async () => {
  const env = makeRoot(LOCATION_HEADER, LOCATION_SEP);
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    evals[2].tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\tlocation',
      `002\t2026-12-02\tAcme\tSolutions Architect\tEvaluated\t4.1/5\t\u274c\t[002](reports/${evals[2].file})\tu2\tParis`, ''].join('\n');
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('| Paris |'), `buildRow wrote the Location cell:\n${before}`);
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

for (const [label, keyFor] of [['report number', (num) => String(num)], ['tracker number', (num) => `tracker:${num}`]]) {
  test(`a keyless row with a live PDF attached under its ${label} is kept`, async () => {
    const env = makeRoot();
    try {
      const evals = [
        null,
        evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      await mergeAll(env, [[evals[1]], [evals[2]]]);
      const keylessRow = rowsOf(env.tracker).find((r) => r.includes('002-acme-2026-12-02.md'));
      assert.ok(keylessRow, `the keyless row is on the tracker:\n${readFileSync(env.tracker, 'utf8')}`);
      const keylessNum = Number(cellsOf(keylessRow)[1]);
      mkdirSync(join(env.root, 'output'), { recursive: true });
      writeFileSync(join(env.root, 'output', 'acme-cv-2026-12-02.pdf'), '%PDF-1.4\n');
      writeFileSync(join(env.root, 'data', 'pdf-index.tsv'),
        `# report\tpdf\thtml\tformat\tdate\tkind - written by generate-pdf.mjs, do not edit\n${keyFor(keylessNum)}\toutput/acme-cv-2026-12-02.pdf\t\t\t2026-12-02\tcv\n`);
      await mergeAll(env, [[evals[3]]]);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      assert.ok(rows.some((r) => r.includes('002-acme-2026-12-02.md')), `the keyless row with the attached PDF was removed:\n${rows.join('\n')}`);
      assert.ok(rows.some((r) => r.includes('003-acme-2026-12-03.md')), `the keyed re-evaluation is missing:\n${rows.join('\n')}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}
