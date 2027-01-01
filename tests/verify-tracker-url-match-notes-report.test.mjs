// tests/verify-tracker-url-match-notes-report.test.mjs — verify-tracker-url-match.mjs
// A customized tracker with no Report column (or an empty Report cell) keeps
// its report link in Notes as merge-tracker.mjs writes it:
// `Report: [N](reports/...).` — the layout merge-tracker, set-status and dedup
// already read from. verify-tracker-url-match used to read only the Report
// cell, so every row of that layout was skipped as 'no-report-link' and its
// URL was never compared with the report's **URL:** header.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownRootEnv } from './helpers.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const NOTES_HEADER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Notes | URL |',
  '|---|------|---------|------|-------|--------|-----|-------|-----|',
  '',
].join('\n');

const REPORT_FILE = 'reports/001-acme-engineer-2026-10-27.md';

function workspace(t, { notes, reportUrl, rowUrl = 'https://ats.example.com/jobs/111' }) {
  const root = mkdtempSync(join(tmpdir(), 'cops-urlmatch-notes-'));
  t.after(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ } });
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'reports'), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'),
    NOTES_HEADER.replace(/\n$/, `\n| 1 | 2026-10-27 | Acme | Engineer | 4.0/5 | Evaluated | \u274c | ${notes} | ${rowUrl} |\n`));
  writeFileSync(join(root, REPORT_FILE),
    `# Acme \u2014 Engineer\n\n**Score:** 4.0/5 | **URL:** ${reportUrl} | **PDF:** \u274c\n`);
  return root;
}

function runCheck(root) {
  const res = spawnSync(process.execPath, [join(ROOT, 'verify-tracker-url-match.mjs'), '--json'], {
    encoding: 'utf-8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
    env: ownRootEnv({ CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '', CAREER_OPS_ADDITIONS: '' }),
  });
  return { code: res.status, out: String(res.stdout ?? ''), err: String(res.stderr ?? '') };
}

test('CLI: a Notes-only Report: link is compared and a mismatch exits 1', (t) => {
  const root = workspace(t, {
    notes: 'Report: [1](reports/001-acme-engineer-2026-10-27.md).',
    reportUrl: 'https://ats.example.com/jobs/222',
  });
  const { code, out } = runCheck(root);
  assert.equal(code, 1, `expected exit 1, got ${code}: ${out}`);
  const json = JSON.parse(out);
  assert.equal(json.mismatches.length, 1);
  assert.equal(json.mismatches[0].num, 1);
  assert.equal(json.mismatches[0].reportFile, '001-acme-engineer-2026-10-27.md');
});

test('CLI: a Notes-only Report: link that agrees counts as matched (exit 0)', (t) => {
  const root = workspace(t, {
    notes: 'notes; Report: [1](reports/001-acme-engineer-2026-10-27.md). Applied.',
    reportUrl: 'https://ats.example.com/jobs/111?utm_source=mail',
  });
  const { code, out } = runCheck(root);
  assert.equal(code, 0, `expected exit 0, got ${code}: ${out}`);
  const json = JSON.parse(out);
  assert.equal(json.checked, 1);
  assert.equal(json.matched, 1);
  assert.equal(json.mismatches.length, 0);
});

test('CLI: a plain markdown link in Notes without the Report: marker is still skipped', (t) => {
  const root = workspace(t, {
    notes: 'see [posting](https://ats.example.com/jobs/222)',
    reportUrl: 'https://ats.example.com/jobs/222',
  });
  const { code, out } = runCheck(root);
  assert.equal(code, 0, `expected exit 0, got ${code}: ${out}`);
  const json = JSON.parse(out);
  assert.equal(json.mismatches.length, 0);
  assert.ok((json.skipped['no-report-link'] ?? 0) >= 1, `expected no-report-link skip, got ${JSON.stringify(json.skipped)}`);
});
