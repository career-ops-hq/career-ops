// tests/verify-pipeline-indented-header-columns.test.mjs — an indented tracker
// with a column of the user's own must be read with that column map.
//
// verify-pipeline reads indented rows on purpose: set-status and merge-tracker
// write them (#9269), so a row indented by two spaces is a live application.
// Its column map came from resolveColumns(lines) without the same allowance,
// so an indented header was never found, the fixed nine-column order took over,
// and with a Location column every field after Role shifted by one. The row was
// read and its columns were not: a perfectly good row was reported as
// `Invalid score format: "Berlin"` - the Location cell read as the Score cell -
// with advice to fix the row by hand.
//
// Run: node --test tests/verify-pipeline-indented-header-columns.test.mjs

import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pass, fail, ROOT, NODE, rmSync } from './helpers.mjs';

console.log('\nverify-pipeline — an indented header keeps its own column map');

const tmp = mkdtempSync(join(tmpdir(), 'co-vp-indented-'));
try {
  const reports = join(tmp, 'reports');
  mkdirSync(reports, { recursive: true });
  const tracker = join(tmp, 'applications.md');

  const INDENTED = '# Applications Tracker\n\n'
    + '  | # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes |\n'
    + '  |---|---|---|---|---|---|---|---|---|---|\n'
    + '  | 1 | 2026-12-01 | Acme Corp | Senior Engineer | Berlin | 4.2/5 | Applied | ❌ | — | note |\n';
  const FLUSH = '# Applications Tracker\n\n'
    + '| # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes |\n'
    + '|---|---|---|---|---|---|---|---|---|---|\n'
    + '| 1 | 2026-12-01 | Acme Corp | Senior Engineer | Berlin | 4.2/5 | Applied | ❌ | — | note |\n';

  const run = (table) => {
    writeFileSync(tracker, table, 'utf-8');
    const env = { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_REPORTS: reports };
    try {
      const stdout = execFileSync(NODE, [join(ROOT, 'verify-pipeline.mjs')], {
        cwd: ROOT, env, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000,
      });
      return { status: 0, stdout };
    } catch (err) {
      return { status: err.status ?? 1, stdout: `${err.stdout ?? ''}${err.stderr ?? ''}` };
    }
  };

  // Control: the same table written flush left is read correctly today, so any
  // failure below is about the indentation and not about the fixture.
  const flush = run(FLUSH);
  if (/Invalid score format/.test(flush.stdout)) {
    fail('the flush-left control reports a bad score', flush.stdout.split('\n').filter(l => l.includes('❌')).join(' | '));
  } else {
    pass('the flush-left control reads Score from the Score column');
  }

  const indented = run(INDENTED);
  const bad = indented.stdout.split('\n').filter(l => /Invalid score format|columns are shifted/.test(l));
  if (bad.length > 0) {
    fail('an indented tracker with a Location column is read with the wrong columns', bad.join(' | '));
  } else {
    pass('an indented tracker with a Location column reads Score from the Score column');
  }

  const rowErrors = indented.stdout.split('\n').filter(l => l.startsWith('❌ #1'));
  if (rowErrors.length > 0) {
    fail('row 1 raises an error although it is valid', rowErrors.join(' | '));
  } else {
    pass('row 1 of the indented tracker raises no error');
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
