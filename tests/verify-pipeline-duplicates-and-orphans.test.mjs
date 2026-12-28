// verify-pipeline.mjs, the checks that compare rows and reports with each other:
// duplicate rows (Check 2), duplicate and orphan report files (Checks 9 and 10,
// #1425), cross-channel duplicates (Check 11) and duplicate tracker numbers
// (Check 12, #1704), in Latin and non-Latin scripts (#2393).
//
// Every run gets its own data root, so nothing here reads the checkout's
// tracker or reports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const SCRIPT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'verify-pipeline.mjs');
const OVERRIDES = ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_TRACKER', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_SCAN_HISTORY', 'CAREER_OPS_PORTALS', 'CAREER_OPS_PROFILE', 'CAREER_OPS_FOLLOWUPS', 'CAREER_OPS_REPORTS', 'CAREER_OPS_CV', 'CAREER_OPS_JDS', 'CAREER_OPS_ADDITIONS'];
const HEADER = [
  '| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|-----|------|-------|--------|-----|--------|-------|',
];

const row = (num, company, role, { report = '—', via = '—' } = {}) =>
  `| ${num} | 2026-01-04 | ${company} | ${via} | ${role} | 4.0/5 | Evaluated | ❌ | ${report} | ok |`;
const link = (file) => `[${parseInt(file, 10)}](../reports/${file})`;

/** Runs verify-pipeline on `rows` and `reports` ({ file: [company, role] }); returns its status and line filters. */
function verify(t, rows, reports = {}) {
  const root = mkdtempSync(join(tmpdir(), 'verify-pipeline-duplicates-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  writeFileSync(join(root, 'data', 'applications.md'), ['# Applications Tracker', '', ...HEADER, ...rows, ''].join('\n'));
  for (const [file, [company, role]] of Object.entries(reports)) {
    writeFileSync(join(root, 'reports', file), `# Evaluación: ${company} — ${role}\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: "${company}"\nrole: "${role}"\nscore: 4.0\n\`\`\`\n`);
  }
  const env = { ...process.env, CAREER_OPS_ROOT: root };
  for (const key of OVERRIDES) env[key] = '';
  const result = spawnSync(process.execPath, [SCRIPT, '--no-hints'], { cwd: root, encoding: 'utf8', timeout: 30000, env });
  const lines = (text) => result.stdout.split('\n').filter((line) => line.includes(text));
  return {
    result,
    lines,
    /** The row numbers of each "Possible duplicates" warning. */
    duplicateRows: lines('Possible duplicates').map((line) => line.match(/#\d+/g).join(' ')),
    /** The report files of each "Duplicate reports" warning. */
    duplicateReports: lines('Duplicate reports for same company+role').map((line) => line.match(/\d+-\S+?\.md/g).join(' ')),
    orphans: lines('Orphan report').map((line) => line.match(/#(\d+)/)[1]),
  };
}

test('two reports for one role, and a report no row links, are warnings', (t) => {
  // Two workers evaluated the same Acme role; the tracker kept report 1 only.
  const out = verify(t, [
    row(1, 'Acme', 'Staff AI Engineer', { report: link('001-acme-2026-01-04.md') }),
    row(2, 'Acme', 'Platform Engineer', { report: link('002-acme-2026-01-05.md') }),
  ], {
    '001-acme-2026-01-04.md': ['Acme', 'Staff AI Engineer'],
    '002-acme-2026-01-05.md': ['Acme', 'Platform Engineer'],
    '003-acme-2026-01-05.md': ['Acme', 'Staff AI Engineer'],
  });
  assert.deepEqual(out.duplicateReports, ['001-acme-2026-01-04.md 003-acme-2026-01-05.md']);
  assert.deepEqual(out.orphans, ['3']);
  assert.equal(out.result.status, 0, describeSpawn(out.result, 'warnings must not fail the run'));
});

test('a clean tracker passes the duplicate and orphan checks', (t) => {
  const out = verify(t, [
    row(1, 'Acme', 'Staff AI Engineer', { report: link('001-acme-2026-01-04.md') }),
    row(2, 'Acme', 'Platform Engineer', { report: link('002-acme-2026-01-05.md') }),
  ], {
    '001-acme-2026-01-04.md': ['Acme', 'Staff AI Engineer'],
    '002-acme-2026-01-05.md': ['Acme', 'Platform Engineer'],
  });
  for (const message of ['No exact duplicates found', 'No duplicate reports for the same company+role', 'No orphan reports', 'No duplicate tracker numbers']) {
    assert.equal(out.lines(message).length, 1, describeSpawn(out.result, `missing "${message}"`));
  }
  assert.equal(out.result.status, 0, describeSpawn(out.result));
});

test('a report is referenced by any link in the cell, and by the row number only when there is no link', (t) => {
  const out = verify(t, [
    // One posting evaluated twice, with both reports on record.
    row(900, 'Acme', 'Director of Platform', { report: `${link('901-acme-2026-02-01.md')} / ${link('902-acme-2026-02-09.md')}` }),
    // Row and report numbers are separate counters (#1733): this row says nothing about report 950.
    row(950, 'Initech', 'Test Lead', { report: link('955-initech-2026-03-05.md') }),
    row(970, 'Hooli', 'Release Manager'),
  ], {
    '901-acme-2026-02-01.md': ['Acme', 'Director of Platform'],
    '902-acme-2026-02-09.md': ['Acme', 'Director of Platform'],
    '950-globex-2026-03-02.md': ['Globex', 'QA Manager'],
    '955-initech-2026-03-05.md': ['Initech', 'Test Lead'],
    '970-hooli-2026-03-06.md': ['Hooli', 'Release Manager'],
  });
  assert.deepEqual(out.orphans, ['950'], describeSpawn(out.result));
});

test('a tracker number used by two rows is an error that names both', (t) => {
  const out = verify(t, [
    row(698, 'University of Alberta', 'Curriculum Coordinator'),
    row(698, 'Esri Canada', 'Manager Talent and Organizational Development'),
    row(700, 'Shopify', 'Staff Engineer'),
  ]);
  const flagged = out.lines('Duplicate tracker number #');
  assert.equal(flagged.length, 1, describeSpawn(out.result));
  assert.match(flagged[0], /#698 .*University of Alberta.*Esri Canada/);
  assert.equal(out.result.status, 1, describeSpawn(out.result));
});

test('non-Latin names are compared letter by letter, not erased', (t) => {
  // An [a-z0-9] key is empty for all of these, which made every row a duplicate
  // of every other and every agency a direct application.
  const out = verify(t, [
    // Two companies with one role, one company with two roles, then a real duplicate.
    row(1, '株式会社アカネ', 'プロダクトエンジニア（サーバサイド/フロントエンド両面）'),
    row(2, '株式会社コガネ', 'プロダクトエンジニア（サーバサイド/フロントエンド両面）'),
    row(3, '株式会社ヤマブキ', 'データアナリスト'),
    row(4, '株式会社ヤマブキ', 'バックエンドエンジニア（アプリ基盤）'),
    row(5, '株式会社ミドリ', 'フルスタックエンジニア'),
    row(6, '株式会社ミドリ', 'フルスタックエンジニア'),
    row(7, '株式会社アオゾラ', '会計プロダクトエンジニア', { via: 'リクルート' }),
    row(8, '株式会社アオゾラ', '会計プロダクトエンジニア', { via: 'パーソル' }),
    // Devanagari vowel signs are combining marks with no precomposed form.
    row(9, 'कंपनी सॉफ्टवेयर', 'बैकएंड इंजीनियर'),
    row(10, 'कपनी सफटवयर', 'बकएड इजीनियर'),
  ], {
    '001-yamabuki-2026-01-04.md': ['株式会社ヤマブキ', 'データアナリスト'],
    '002-yamabuki-2026-01-05.md': ['株式会社ヤマブキ', 'バックエンドエンジニア（アプリ基盤）'],
    '003-kogane-2026-01-06.md': ['株式会社コガネ', 'プロダクトエンジニア'],
    '004-kogane-2026-01-07.md': ['株式会社コガネ', 'プロダクトエンジニア'],
  });
  assert.deepEqual(out.duplicateRows, ['#5 #6', '#7 #8']);
  assert.deepEqual(out.duplicateReports, ['003-kogane-2026-01-06.md 004-kogane-2026-01-07.md']);
  const channels = out.lines('Cross-channel duplicate');
  assert.equal(channels.length, 1, describeSpawn(out.result));
  assert.match(channels[0], /リクルート AND パーソル/);
});

test('a Turkish dotted capital I and a plain I are the same company', (t) => {
  // 'İ'.toLowerCase() is "i" plus a combining dot. normalizeTextKey drops that
  // dot; without it these two rows are not reported and nothing says why.
  // Its cases are in tests/fixtures/company-key-corpus.json, shared with web/.
  const out = verify(t, [
    row(1, 'İstanbul Tekstil', 'Yazılım Mühendisi', { report: link('001-istanbul-2026-02-01.md') }),
    row(2, 'Istanbul Tekstil', 'Yazılım Mühendisi', { report: link('002-istanbul-2026-02-02.md') }),
    row(3, 'İzmir Yazılım', 'Veri Analisti'),
    row(4, 'İzmir Yazılım', 'Veri Analisti'),
  ], {
    '001-istanbul-2026-02-01.md': ['İstanbul Tekstil', 'Yazılım Mühendisi'],
    '002-istanbul-2026-02-02.md': ['Istanbul Tekstil', 'Yazılım Mühendisi'],
  });
  assert.deepEqual(out.duplicateRows, ['#1 #2', '#3 #4']);
  assert.deepEqual(out.duplicateReports, ['001-istanbul-2026-02-01.md 002-istanbul-2026-02-02.md']);
});
