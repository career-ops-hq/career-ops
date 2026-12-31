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
// Exact identity - the same posting URL or the same report number - still
// updates the existing row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeTracker } from '../merge-tracker.mjs';
import { trackerTsvLine } from '../lib/tracker-addition.mjs';

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';
const SEP = '|---|---|---|---|---|---|---|---|---|---|';
const KEYED_URL = 'https://careers.acme.example/jobs/1001';
const REPORT = (url) => `# Evaluation: Acme\n\n**Score:** 4.0/5 | **URL:** ${url} | **PDF:** not generated\n\n## A. Summary\nA fictional evaluation.\n\n## Job Description (archived verbatim)\nA fictional posting about enterprise software; no candidate data.\n`;
const quiet = { log() {}, warn() {}, error() {} };

function evaluation({ keyed, older }) {
  const date = older ? '2026-12-01' : '2026-12-02';
  const num = older ? '001' : '002';
  const file = `${num}-acme-${date}.md`;
  const url = keyed ? KEYED_URL : '';
  return {
    file,
    md: REPORT(keyed ? KEYED_URL : 'N/A'),
    tsv: trackerTsvLine({
      num, today: date, company: 'Acme', role: 'Solutions Architect',
      score: keyed ? '4.2/5' : '4.0/5', url, notes: keyed ? 'keyed evaluation' : 'keyless evaluation',
      reportFile: file,
    }),
  };
}

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'merge-url-order-'));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  mkdirSync(join(root, 'batch', 'tracker-additions'), { recursive: true });
  const tracker = join(root, 'data', 'applications.md');
  writeFileSync(tracker, [HEADER, SEP, ''].join('\n'));
  return { root, tracker };
}

function stage(env, ev) {
  writeFileSync(join(env.root, 'reports', ev.file), ev.md);
  writeFileSync(join(env.root, 'batch', 'tracker-additions', `${ev.file.replace(/\.md$/, '')}.tsv`), ev.tsv);
}

function rowsOf(tracker) {
  return readFileSync(tracker, 'utf8').split('\n').filter((l) => /^\|\s*\d+\s*\|/.test(l));
}

async function mergeAll(env, groups) {
  for (const group of groups) {
    for (const ev of group) stage(env, ev);
    assert.equal(await mergeTracker({ appsFile: env.tracker, dataRoot: env.root, logger: quiet }), 0, 'merge succeeds');
  }
}

function cellsOf(row) {
  return row.split('|').map((s) => s.trim());
}

function assertOneKeyedRow(rows) {
  assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
  const c = cellsOf(rows[0]);
  assert.equal(c[2], '2026-12-02', `the newer date is on the row: ${rows[0]}`);
  assert.equal(c[5], '4.2/5', `the keyed score is on the row: ${rows[0]}`);
  assert.ok(c[8].includes('002-acme-2026-12-02.md'), `the keyed report is on the row: ${rows[0]}`);
  assert.ok(rows[0].includes(KEYED_URL), `the keyed URL is on the row: ${rows[0]}`);
}

function assertTwoRows(rows, keyed, keyless) {
  assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
  const keyedRow = rows.find((r) => r.includes(keyed.file));
  const keylessRow = rows.find((r) => r.includes(keyless.file));
  assert.ok(keyedRow, `the row for the keyed evaluation is missing:\n${rows.join('\n')}`);
  assert.ok(keylessRow, `the row for the keyless evaluation is missing:\n${rows.join('\n')}`);
  assert.ok(keyedRow.includes(KEYED_URL), `the keyed row lost its URL: ${keyedRow}`);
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

test('the same report number still updates a row that has no URL', async () => {
  const env = makeRoot();
  try {
    const keyless = evaluation({ keyed: false, older: true });
    stage(env, keyless);
    await mergeTracker({ appsFile: env.tracker, dataRoot: env.root, logger: quiet });
    // Same report [1], now naming the posting: the report-number tier is identity.
    writeFileSync(join(env.root, 'reports', keyless.file), REPORT(KEYED_URL));
    writeFileSync(join(env.root, 'batch', 'tracker-additions', '001-acme-2026-12-01.tsv'), trackerTsvLine({
      num: '001', today: '2026-12-01', company: 'Acme', role: 'Solutions Architect', score: '4.2/5',
      url: KEYED_URL, notes: 'keyed evaluation', reportFile: keyless.file,
    }));
    await mergeTracker({ appsFile: env.tracker, dataRoot: env.root, logger: quiet });
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
    assert.ok(rows[0].includes(KEYED_URL), `the URL was not applied: ${rows[0]}`);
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
    assert.ok(rows[0].includes(KEYED_URL), `the row lost its URL: ${rows[0]}`);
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
