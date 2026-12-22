// tests/pdf-index-tracker-key.test.mjs — every core reader of data/pdf-index.tsv
// handles a `tracker:<#>` row, the key attach-pdf.mjs writes for a tracker row
// with no report.
//
// Such a row must never be read as report <#>: report numbers and tracker
// numbers are different counters, so in the fixture report 2 belongs to tracker
// row #1 while tracker row #2 has no report and an attached CV. Readers:
//   - find.mjs: parsePdfIndex(), findMatches() (lists the attached CV)
//   - merge-tracker.mjs, sync-pdf-flags.mjs: livePdfIndex(parsePdfIndex());
//     sync-pdf-flags.mjs also runs end to end below, sync and --prune
//   - outcome.mjs: parsePdfIndex() by report number, then the pdf column by path
//   - generate-pdf.mjs, merge-tracker.mjs re-key: applyManifestRow()
// The web readers are covered in web/tests/lib/pdf-index-tracker-key.test.mjs,
// the dashboard in dashboard/internal/data/pdf_tracker_key_test.go.
//
// Run:  node --test tests/pdf-index-tracker-key.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { findMatches, livePdfIndex, parsePdfIndex, parseTrackerRows } from '../find.mjs';
import { applyManifestRow } from '../generate-pdf.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const GENERATED = 'output/cv-jane-doe-002-northwind-2026-06-01.pdf';
const ATTACHED = 'output/larkspur-analytics-cv-jane-doe-2026-05-12.pdf';
const REPORT_ROW = `002\t${GENERATED}\toutput/cv-jane-doe-002-northwind-2026-06-01.html\ta4\t2026-06-01\tcv`;
const ATTACHED_ROW = `tracker:2\t${ATTACHED}\t\t\t2026-05-12\tcv`;
const HEADER = '# report\tpdf\thtml\tformat\tdate\tkind - written by generate-pdf.mjs, do not edit';
// Both orders: a reader that took `tracker:2` for report 2 would let whichever
// row it keeps (first or last) win.
const INDEXES = {
  'attached row last': [HEADER, REPORT_ROW, ATTACHED_ROW, ''].join('\n'),
  'attached row first': [HEADER, ATTACHED_ROW, REPORT_ROW, ''].join('\n'),
};
const TRACKER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-06-01 | Northwind Grocers | Data Analyst | 4.2/5 | Applied | ❌ | [2](reports/002-northwind-grocers-2026-06-01.md) | |',
  '| 2 | 2026-05-12 | Larkspur Analytics | Analytics Engineer | N/A | Applied | ❌ | — | imported |',
  '',
].join('\n');

function workspace(index) {
  const root = mkdtempSync(join(tmpdir(), 'cops-tracker-key-'));
  mkdirSync(join(root, 'output'));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  writeFileSync(join(root, 'reports', '002-northwind-grocers-2026-06-01.md'), '# r\n');
  writeFileSync(join(root, 'data', 'applications.md'), TRACKER);
  writeFileSync(join(root, 'data', 'pdf-index.tsv'), index);
  for (const rel of [GENERATED, ATTACHED]) writeFileSync(join(root, rel), '%PDF-1.4\n');
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function runSync(root, args) {
  return spawnSync(process.execPath, [join(ROOT, 'sync-pdf-flags.mjs'), ...args], {
    cwd: root,
    encoding: 'utf-8',
    timeout: 30000,
    env: {
      ...process.env,
      CAREER_OPS_ROOT: root,
      CAREER_OPS_TRACKER: join(root, 'data', 'applications.md'),
      CAREER_OPS_PDF_INDEX: join(root, 'data', 'pdf-index.tsv'),
    },
  });
}

for (const [order, index] of Object.entries(INDEXES)) {
  test(`find.mjs keeps report 2 and tracker:2 apart (${order})`, () => {
    const map = parsePdfIndex(index);
    assert.equal(map.get('2'), GENERATED);
    assert.equal(map.get('tracker:2'), ATTACHED);
    const rows = parseTrackerRows(TRACKER);
    assert.equal(findMatches(rows, 'Northwind', map)[0].pdfPath, GENERATED);
    assert.equal(findMatches(rows, 'Larkspur', map)[0].pdfPath, ATTACHED);
  });

  test(`livePdfIndex keeps a tracker:<#> row whose file exists, under its own key (${order})`, () => {
    const { root, cleanup } = workspace(index);
    try {
      const warnings = [];
      const live = livePdfIndex(parsePdfIndex(index), root, (message) => warnings.push(message));
      assert.deepEqual([...live.keys()].sort(), ['2', 'tracker:2']);
      assert.deepEqual(warnings, []);
    } finally {
      cleanup();
    }
  });

  test(`sync-pdf-flags.mjs flags only the row whose report is indexed (${order})`, () => {
    const { root, cleanup } = workspace(index);
    try {
      const result = runSync(root, []);
      assert.equal(result.status, 0, result.stderr);
      const lines = readFileSync(join(root, 'data', 'applications.md'), 'utf-8').split('\n');
      assert.match(lines.find((line) => line.includes('Northwind')), /\|\s*✅\s*\|\s*\[2\]/);
      // Tracker row #2 has no report, so this report-keyed sync leaves its flag alone.
      assert.match(lines.find((line) => line.includes('Larkspur')), /\|\s*❌\s*\|\s*—/);
    } finally {
      cleanup();
    }
  });

  test(`sync-pdf-flags.mjs --prune treats a tracker:<#> row like any other (${order})`, () => {
    const { root, cleanup } = workspace(index);
    try {
      const kept = runSync(root, ['--prune', '--json']);
      assert.equal(kept.status, 0, kept.stderr);
      assert.equal(JSON.parse(kept.stdout).pruned, 0);
      rmSync(join(root, ATTACHED));
      const gone = runSync(root, ['--prune', '--write', '--json']);
      assert.equal(gone.status, 0, gone.stderr);
      assert.equal(JSON.parse(gone.stdout).pruned, 1);
      const after = readFileSync(join(root, 'data', 'pdf-index.tsv'), 'utf-8');
      assert.ok(after.includes(REPORT_ROW));
      assert.ok(!after.includes('tracker:2'));
    } finally {
      cleanup();
    }
  });

  test(`applyManifestRow replaces only the row with the same key (${order})`, () => {
    const lines = index.split('\n');
    const regenerated = applyManifestRow(lines, {
      reportNum: '2', pdf: 'output/cv-jane-doe-002-northwind-2026-07-01.pdf', html: 'output/cv-jane-doe-002-northwind-2026-07-01.html', format: 'a4', date: '2026-07-01', kind: 'cv',
    });
    assert.ok(regenerated.includes(ATTACHED_ROW));
    assert.ok(!regenerated.includes(REPORT_ROW));
    const reattached = applyManifestRow(lines, {
      reportNum: 'tracker:2', pdf: 'output/larkspur-analytics-cv-jane-doe-2026-05-20.pdf', html: '', format: '', date: '2026-05-20', kind: 'cv',
    });
    assert.ok(reattached.includes(REPORT_ROW));
    assert.ok(!reattached.includes(ATTACHED_ROW));
  });
}
