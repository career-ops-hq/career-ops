// tests/find-live-pdf.test.mjs — find.mjs lists only a CV that is on disk.
//
// A data/pdf-index.tsv row records that a PDF was generated, not that it still
// exists (#4777). attach-pdf.mjs --missing already decides presence with
// livePdfIndex(); find.mjs read the raw manifest, so after output/ was cleared
// it printed a CV path that no longer existed while attach-pdf, in the same
// workspace, listed the same row as having no CV on disk.
//
// Run:  node --test tests/find-live-pdf.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'find.mjs');

const TRACKER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-12-01 | Northwind Grocers | Data Analyst | 4.2/5 | Evaluated | ✅ | [001](../reports/001-northwind-grocers-2026-12-01.md) | |',
  '',
].join('\n');

function makeRoot(indexLines, pdfsOnDisk = []) {
  const root = mkdtempSync(join(tmpdir(), 'find-live-pdf-test-'));
  for (const dir of ['data', 'reports', 'output']) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'), TRACKER);
  writeFileSync(join(root, 'reports', '001-northwind-grocers-2026-12-01.md'), '# r\n');
  writeFileSync(join(root, 'data', 'pdf-index.tsv'), `${indexLines.join('\n')}\n`);
  for (const rel of pdfsOnDisk) writeFileSync(join(root, rel), '%PDF-1.4\n% fictional test file\n');
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function find(root, args) {
  const env = { ...process.env, CAREER_OPS_ROOT: root };
  for (const key of Object.keys(env)) {
    if (key.startsWith('CAREER_OPS_') && key !== 'CAREER_OPS_ROOT') delete env[key];
  }
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
}

function onlyMatch(root) {
  const res = find(root, ['1', '--json']);
  assert.equal(res.status, 0, res.stderr);
  const matches = JSON.parse(res.stdout);
  assert.equal(matches.length, 1, res.stdout);
  return matches[0];
}

test('a manifest row whose PDF was deleted is not listed as the CV', () => {
  const fx = makeRoot(['001\toutput/cv-northwind-2026-12-01.pdf']);
  try {
    assert.equal(onlyMatch(fx.root).pdfPath, null);
    const table = find(fx.root, ['Northwind']);
    assert.equal(table.status, 0, table.stderr);
    assert.doesNotMatch(table.stdout, /cv-northwind-2026-12-01\.pdf/);
  } finally {
    fx.cleanup();
  }
});

test('a manifest row whose PDF is on disk is still listed', () => {
  const fx = makeRoot(['001\toutput/cv-northwind-2026-12-01.pdf'], ['output/cv-northwind-2026-12-01.pdf']);
  try {
    assert.equal(onlyMatch(fx.root).pdfPath, 'output/cv-northwind-2026-12-01.pdf');
  } finally {
    fx.cleanup();
  }
});

test('a deleted report PDF falls through to an attached CV that is on disk', () => {
  const fx = makeRoot(
    ['001\toutput/cv-northwind-2026-12-01.pdf', 'tracker:1\toutput/northwind-attached.pdf\t\t\t2026-12-02\tcv'],
    ['output/northwind-attached.pdf'],
  );
  try {
    assert.equal(onlyMatch(fx.root).pdfPath, 'output/northwind-attached.pdf');
  } finally {
    fx.cleanup();
  }
});
