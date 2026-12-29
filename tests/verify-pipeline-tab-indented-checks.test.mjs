// tests/verify-pipeline-tab-indented-checks.test.mjs — Check 5 (row format)
// and Check 16 (control bytes) must recognize the same indented and
// tab-separated tracker rows that the entry parser at L189-190 reads (#9269).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE, rmSync } from './helpers.mjs';

const HEADER = '# Applications Tracker\n\n'
  + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
  + '|---|------|---------|------|-------|--------|-----|--------|-------|\n';

function runVerify(table) {
  const tmp = mkdtempSync(join(tmpdir(), 'co-vp-tab-ind-'));
  try {
    const reports = join(tmp, 'reports');
    mkdirSync(reports, { recursive: true });
    const tracker = join(tmp, 'applications.md');
    writeFileSync(tracker, table, 'utf-8');
    const env = {
      ...process.env,
      CAREER_OPS_TRACKER: tracker,
      CAREER_OPS_REPORTS: reports,
      CAREER_OPS_PORTALS: join(tmp, 'no-portals.yml'),
    };
    try {
      const stdout = execFileSync(NODE, [join(ROOT, 'verify-pipeline.mjs')], {
        cwd: ROOT, env, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000,
      });
      return { status: 0, stdout };
    } catch (err) {
      return { status: err.status ?? 1, stdout: `${err.stdout ?? ''}${err.stderr ?? ''}` };
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test('Check 5 accepts valid indented and tab-separated rows', () => {
  const tabRow = '| 1\t2026-12-01\tAcme Co\tSenior Engineer\t4.5/5\tApplied\t❌\t—\tseeded |\n';
  const indentedTabRow = '  | 2\t2026-12-02\tBeta Ltd\tStaff Engineer\t4.2/5\tApplied\t❌\t—\tseeded |\n';
  const { status, stdout } = runVerify(HEADER + tabRow + indentedTabRow);
  assert.equal(status, 0, stdout);
  assert.match(stdout, /All rows properly formatted/);
  assert.match(stdout, /No control characters in tracker cells/);
});

test('Check 5 matches tracker-parse width guard on tab rows with or without closing pipe', () => {
  const shortWithPipe = '| 1\t2026-12-01\tAcme Co\tEngineer\t4.5/5\tApplied\t❌\t— |\n';
  const r1 = runVerify(HEADER + shortWithPipe);
  assert.equal(r1.status, 1, r1.stdout);
  assert.match(r1.stdout, /Row with too few columns/);

  const fullWithoutPipe = '| 1\t2026-12-01\tAcme Co\tEngineer\t4.5/5\tApplied\t❌\t—\tseeded\n';
  const r2 = runVerify(HEADER + fullWithoutPipe);
  assert.equal(r2.status, 0, r2.stdout);
  assert.match(r2.stdout, /All rows properly formatted/);

  const shortWithoutPipe = '| 1\t2026-12-01\tAcme Co\tEngineer\t4.5/5\tApplied\t❌\t—\n';
  const r3 = runVerify(HEADER + shortWithoutPipe);
  assert.equal(r3.status, 1, r3.stdout);
  assert.match(r3.stdout, /Row with too few columns/);
});

test('Check 5 flags an indented row with too few columns', () => {
  const shortIndentedRow = '  | 1 | 2026-12-01 | Acme Co |\n';
  const { status, stdout } = runVerify(HEADER + shortIndentedRow);
  assert.equal(status, 1);
  assert.match(stdout, /Row with too few columns/);
});

test('Check 5 still skips indented header and separator rows', () => {
  const indentedTable = '# Applications Tracker\n\n'
    + '  | # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
    + '  |---|------|---------|------|-------|--------|-----|--------|-------|\n'
    + '  | 1 | 2026-12-01 | Acme Co | Senior Engineer | 4.5/5 | Applied | ❌ | — | seeded |\n';
  const { status, stdout } = runVerify(indentedTable);
  assert.equal(status, 0, stdout);
  assert.match(stdout, /All rows properly formatted/);
});

test('Check 16 catches control bytes inside an indented tracker row', () => {
  const dirtyIndented = '  | 1 | 2026-12-01 | Acme Co | Senior\x01 Engineer | 4.5/5 | Applied | ❌ | — | seeded |\n';
  const { status, stdout } = runVerify(HEADER + dirtyIndented);
  assert.equal(status, 1);
  assert.match(stdout, /control character\(s\)\s+U\+0001/);
});

test('Check 16 catches control bytes inside an indented tab-separated tracker row', () => {
  const dirtyIndentedTab = '  | 1\t2026-12-01\tAcme Co\tSenior\x01 Engineer\t4.5/5\tApplied\t❌\t—\tseeded |\n';
  const { status, stdout } = runVerify(HEADER + dirtyIndentedTab);
  assert.equal(status, 1);
  assert.match(stdout, /control character\(s\)\s+U\+0001/);
});
