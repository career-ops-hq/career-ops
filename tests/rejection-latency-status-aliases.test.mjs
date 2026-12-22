// tests/rejection-latency-status-aliases.test.mjs: a tracker row whose Status
// cell carries a legacy date (`Interview 2026-09-10`) or a states.yml alias
// (`Entrevista`, `Mülakat`) is still in the Interview state, so its
// post-interview silence must be checked like a plain `Interview` row.
//
// Run:  node --test tests/rejection-latency-status-aliases.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseTrackerInterviewRows, placeholderInterviewRows } from '../rejection-latency.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'rejection-latency.mjs');

const row = (n, company, status) =>
  `| ${n} | 2026-08-0${n} | ${company} | Data Analyst | 4.1/5 | ${status} | ✅ | [${n}](r${n}.md) | n |`;

const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|---|---|---|---|---|---|---|---|',
  row(1, 'Acme', 'Interview 2026-09-10'),
  row(2, 'Beta', 'Entrevista'),
  row(3, 'Gamma', 'Interview'),
  row(4, 'Delta', '**Interview** (2026-09-10)'),
  row(5, 'Epsilon', 'Mülakat'),
  row(6, 'Zeta', 'Rejected 2026-10-01'),
  '',
].join('\n');

const INTERVIEWS = [
  '# Active Interviews',
  '',
  '| Company | Role | Round | Date/Time | Interviewer | Status | Notes |',
  '|---|---|---|---|---|---|---|',
  ...['Acme', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'].map(
    (c) => `| ${c} | Data Analyst | Hiring manager | 2026-09-15 11:00 | Panel | Done | |`,
  ),
  '',
].join('\n');

function cleanEnv(extra) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('CAREER_OPS_')) delete env[key];
  return { ...env, ...extra };
}

test('dated and alias Interview cells are read as Interview rows', () => {
  assert.deepEqual(
    [...parseTrackerInterviewRows(TRACKER).keys()].sort(),
    ['acme', 'beta', 'delta', 'epsilon', 'gamma'],
  );
});

test('a dated or alias Interview row with no employer is still reported as excluded', () => {
  const tracker = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    row(1, '?', 'Interview 2026-09-10'),
    row(2, '?', 'Entrevista'),
    row(3, '?', 'Rejected'),
  ].join('\n');
  assert.equal(placeholderInterviewRows(tracker).length, 2);
});

test('the CLI flags overdue companies whose Status cell is dated or an alias', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-status-alias-'));
  try {
    writeFileSync(join(dir, 'applications.md'), TRACKER);
    writeFileSync(join(dir, 'active-interviews.md'), INTERVIEWS);
    const r = spawnSync(process.execPath, [
      SCRIPT,
      '--tracker', join(dir, 'applications.md'),
      '--file', join(dir, 'active-interviews.md'),
      '--today', '2026-12-01',
    ], { encoding: 'utf-8', env: cleanEnv({ CAREER_OPS_ROOT: dir }) });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(
      out.flags.map((f) => [f.company, f.daysSinceLastInterview]).sort(),
      [['Acme', 77], ['Beta', 77], ['Delta', 77], ['Epsilon', 77], ['Gamma', 77]],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
