// tests/merge-tracker-legacy-row-layout.test.mjs: set-status, close-stale and
// followup-cadence read indented and tab-separated tracker rows as live
// applications, but merge-tracker and verify-pipeline only saw rows that start
// with `|` and split on `|`. A re-evaluation of such a row was added as a
// second row, the sort stopped at it, and verify-pipeline called its report an
// orphan (#9269).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const HEAD = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
];
const ROW1 = '| 1 | 2026-11-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](../reports/001-acme-2026-11-01.md) | referral |';
const INDENTED_ROW2 = '  | 2 | 2026-11-03 | Globex | Data Engineer | 3.8/5 | Applied | ❌ | [2](../reports/002-globex-2026-11-03.md) | indented row |';
const TAB_ROW2 = '|2\t2026-11-03\tGlobex\tData Engineer\t3.8/5\tApplied\t❌\t[2](../reports/002-globex-2026-11-03.md)\ttab row|';
const ROW4 = '| 4 | 2026-11-05 | Initech | Platform Engineer | 3.5/5 | Applied | ❌ | [4](../reports/004-initech-2026-11-05.md) | |';
const TSV_HEADER = 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes';

function workspace({ rows, additions }) {
  const dir = mkdtempSync(join(tmpdir(), 'merge-legacy-row-'));
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'reports'), { recursive: true });
  mkdirSync(join(dir, 'batch', 'tracker-additions'), { recursive: true });
  const apps = join(dir, 'data', 'applications.md');
  writeFileSync(apps, [...HEAD, ...rows, ''].join('\n'));
  const reports = {
    '001-acme-2026-11-01.md': 'https://jobs.example/acme/1',
    '002-globex-2026-11-03.md': 'https://jobs.lever.co/globex/abc',
    '003-globex-2026-12-14.md': 'https://jobs.lever.co/globex/abc',
    '004-initech-2026-11-05.md': 'https://jobs.example/initech/4',
    '006-umbrella-2026-12-14.md': 'https://jobs.example/umbrella/6',
  };
  for (const [name, url] of Object.entries(reports)) {
    writeFileSync(join(dir, 'reports', name), `# Report\n\n**URL:** ${url}\n`);
  }
  for (const [name, line] of Object.entries(additions)) {
    writeFileSync(join(dir, 'batch', 'tracker-additions', name), `${TSV_HEADER}\n${line}\n`);
  }
  return { dir, apps };
}

function run(dir, script) {
  // Pin every data path to the workspace: an exported CAREER_OPS_TRACKER (or
  // the checkout's batch state) would otherwise leak the developer's data in.
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: dir,
    CAREER_OPS_TRACKER: join(dir, 'data', 'applications.md'),
    CAREER_OPS_ADDITIONS: join(dir, 'batch', 'tracker-additions'),
    CAREER_OPS_BATCH_STATE: join(dir, 'batch', 'batch-state.tsv'),
    CAREER_OPS_PDF_INDEX: join(dir, 'data', 'pdf-index.tsv'),
    CAREER_OPS_TRACKER_LOCK: '',
  };
  delete env.CAREER_OPS_DATA_DIR;
  delete env.CAREER_OPS_CODE_ROOT;
  return spawnSync(process.execPath, [join(ROOT, script)], { cwd: dir, encoding: 'utf-8', timeout: 60_000, env });
}

function merge(dir) {
  const r = run(dir, 'merge-tracker.mjs');
  assert.equal(r.status, 0, describeSpawn(r, `merge-tracker exited ${r.status}\n\n`));
  return r;
}

const dataRows = (text) => text.split('\n').filter(l => /^\|\s*\d/.test(l));

const REEVAL = { '003-globex.tsv': '3\t2026-12-14\tGlobex\tData Engineer\tEvaluated\t4.0/5\t❌\t[3](reports/003-globex-2026-12-14.md)\tre-eval' };

for (const [label, row2] of [['indented', INDENTED_ROW2], ['tab-separated', TAB_ROW2]]) {
  test(`a re-evaluation of an ${label} row updates that row instead of adding a second one`, () => {
    const { dir, apps } = workspace({ rows: [ROW1, row2], additions: REEVAL });
    try {
      const r = merge(dir);
      assert.match(r.stdout, /\+0 added, 🔄1 updated/);
      const rows = dataRows(readFileSync(apps, 'utf-8'));
      assert.equal(rows.length, 2, rows.join('\n'));
      const globex = rows.filter(l => l.includes('Globex'));
      assert.equal(globex.length, 1, globex.join('\n'));
      assert.match(globex[0], /^\| 2 \| 2026-12-14 \| Globex \| Data Engineer \| 4\.0\/5 \| Applied \|/);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
}

test('an indented custom header is rewritten with its rows, so re-evaluations keep its column order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'merge-legacy-row-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(join(dir, 'reports'), { recursive: true });
    mkdirSync(join(dir, 'batch', 'tracker-additions'), { recursive: true });
    const apps = join(dir, 'data', 'applications.md');
    writeFileSync(apps, [
      '# Applications Tracker',
      '',
      '  | # | Date | Company | Score | Role | Status | PDF | Report | Notes |',
      '  |---|------|---------|-------|------|--------|-----|--------|-------|',
      '  | 2 | 2026-11-03 | Globex | 3.8/5 | Data Engineer | Applied | ❌ | [2](../reports/002-globex-2026-11-03.md) | indented |',
      '',
    ].join('\n'));
    for (const [name, url] of [['002-globex-2026-11-03.md', 'https://jobs.lever.co/globex/abc'], ['003-globex-2026-12-14.md', 'https://jobs.lever.co/globex/abc']]) {
      writeFileSync(join(dir, 'reports', name), `# Report\n\n**URL:** ${url}\n`);
    }
    for (const [name, line] of Object.entries(REEVAL)) {
      writeFileSync(join(dir, 'batch', 'tracker-additions', name), `${TSV_HEADER}\n${line}\n`);
    }
    const r = merge(dir);
    assert.match(r.stdout, /\+0 added, 🔄1 updated/);
    const text = readFileSync(apps, 'utf-8');
    assert.match(text, /^\| # \| Date \| Company \| Score \| Role \|/m, text);
    const rows = dataRows(text);
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0], /^\| 2 \| 2026-12-14 \| Globex \| 4\.0\/5 \| Data Engineer \| Applied \|/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('the sort covers rows after an indented row', () => {
  const additions = { '006-umbrella.tsv': '6\t2026-12-14\tUmbrella\tSRE\tEvaluated\t4.1/5\t❌\t[6](reports/006-umbrella-2026-12-14.md)\tnew' };
  const { dir, apps } = workspace({ rows: [ROW1, INDENTED_ROW2, ROW4], additions });
  try {
    merge(dir);
    const nums = dataRows(readFileSync(apps, 'utf-8')).map(l => parseInt(l.split('|')[1], 10));
    assert.deepEqual(nums, [1, 2, 4, 6]);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('an indented table above the tracker keeps its separator, so the tracker is still sorted', () => {
  const additions = { '006-umbrella.tsv': '6\t2026-12-14\tUmbrella\tSRE\tEvaluated\t4.1/5\t❌\t[6](reports/006-umbrella-2026-12-14.md)\tnew' };
  const { dir, apps } = workspace({ rows: [ROW4, ROW1], additions });
  try {
    const [title, blank, ...tracker] = readFileSync(apps, 'utf-8').split('\n');
    writeFileSync(apps, [title, blank, '  | key | value |', '  |---|---|', '  | owner | local |', '', ...tracker].join('\n'));
    merge(dir);
    const text = readFileSync(apps, 'utf-8');
    assert.match(text, /\n {2}\|---\|---\|\n/);
    const nums = dataRows(text).map(l => parseInt(l.split('|')[1], 10));
    assert.deepEqual(nums, [1, 4, 6]);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('sorting a merged tracker leaves a preamble table untouched', () => {
  const additions = { '006-umbrella.tsv': '6\t2026-12-14\tUmbrella\tSRE\tEvaluated\t4.1/5\t❌\t[6](reports/006-umbrella-2026-12-14.md)\tnew' };
  const { dir, apps } = workspace({ rows: [ROW1, ROW4], additions });
  try {
    const preamble = ['## Targets', '', '| Priority | Goal |', '|---|---|', '| 3 | Land a staff role |', '| 1 | Keep weekly cadence |', '', ''].join('\n');
    writeFileSync(apps, preamble + readFileSync(apps, 'utf-8'));
    merge(dir);
    const text = readFileSync(apps, 'utf-8');
    assert.equal(text.slice(0, text.indexOf('# Applications Tracker')), preamble);
    const nums = dataRows(text.slice(text.indexOf('# Applications Tracker'))).map(l => parseInt(l.split('|')[1], 10));
    assert.deepEqual(nums, [1, 4, 6]);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('verify-pipeline reads an indented row: no orphan report for it', () => {
  const { dir } = workspace({ rows: [ROW1, INDENTED_ROW2], additions: {} });
  try {
    const r = run(dir, 'verify-pipeline.mjs');
    const out = `${r.stdout}\n${r.stderr}`;
    assert.equal(r.error, undefined, describeSpawn(r));
    assert.equal(r.signal, null, describeSpawn(r));
    assert.match(r.stdout, /Checking 2 entries in applications\.md/, out);
    assert.match(r.stdout, /Pipeline Health: \d+ errors, \d+ warnings/, out);
    assert.doesNotMatch(out, /Orphan report — no tracker row references #2/, out);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
