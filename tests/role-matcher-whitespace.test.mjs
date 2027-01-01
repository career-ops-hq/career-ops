import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { roleFuzzyMatch } from '../role-matcher.mjs';
import { isolatedBatchStatePath, rmSync } from './helpers.mjs';

const MERGE = join(dirname(fileURLToPath(import.meta.url)), '..', 'merge-tracker.mjs');

// The exact-title check is the only match for a title made of generic words
// ("Software Engineer"): the token tiers need a non-baseline word. Spacing must
// not decide it, or merge-tracker adds a second row for the same posting.
test('extra spaces between words are the same title', () => {
  assert.equal(roleFuzzyMatch('Product Manager', 'Product  Manager'), true);
  assert.equal(roleFuzzyMatch('Software Engineer', 'Software   Engineer'), true);
  assert.equal(roleFuzzyMatch('Senior Software Engineer', 'Senior  Software Engineer'), true);
});

test('a tab, a line break or a non-breaking space is the same title', () => {
  assert.equal(roleFuzzyMatch('Software Engineer', 'Software\tEngineer'), true);
  assert.equal(roleFuzzyMatch('Software Engineer', 'Software\nEngineer'), true);
  assert.equal(roleFuzzyMatch('Software Engineer', 'Software\u00a0Engineer'), true);
  assert.equal(roleFuzzyMatch('Product Manager', 'Product\u202fManager'), true);
});

test('spacing next to a pipe still matches the stored slash', () => {
  assert.equal(roleFuzzyMatch('VP | Platform  Engineering', 'VP / Platform Engineering'), true);
});

test('spacing is collapsed, never removed', () => {
  assert.equal(roleFuzzyMatch('Product Manager', 'ProductManager'), false);
  assert.equal(roleFuzzyMatch('Software Engineer', 'Software-Engineer'), false);
  assert.equal(roleFuzzyMatch('   ', '\t'), false);
});

// The visible symptom: a re-evaluation whose title differs only in spacing
// appended a second tracker row instead of updating the first.
test('merge-tracker updates the row when the title differs only in spacing', () => {
  for (const role of ['Product  Manager', 'Product\u00a0Manager']) {
    const base = mkdtempSync(join(tmpdir(), 'role-whitespace-'));
    try {
      const tracker = join(base, 'data', 'applications.md');
      const additions = join(base, 'additions');
      mkdirSync(dirname(tracker), { recursive: true });
      mkdirSync(additions);
      writeFileSync(tracker, [
        '# Applications Tracker', '',
        '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
        '|---|---|---|---|---|---|---|---|---|',
        '| 1 | 2026-06-01 | Acme | Product Manager | 4.0/5 | Applied | ❌ | [1](reports/1-a.md) | first |', '',
      ].join('\n'));
      writeFileSync(join(additions, '2-acme.tsv'), [
        'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
        `2\t2026-06-03\tAcme\t${role}\tEvaluated\t4.2/5\t❌\t[2](reports/2-b.md)\tsecond`,
      ].join('\n'));
      execFileSync(process.execPath, [MERGE], {
        encoding: 'utf-8',
        // Blank the follow-up ledger override: merge-tracker reads it for report
        // numbers already in use, and this fixture must not read a real one.
        env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_ADDITIONS: additions, CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(additions), CAREER_OPS_FOLLOWUPS: '' },
      });
      const rows = readFileSync(tracker, 'utf-8').split('\n').filter((line) => /^\| \d+ \|/.test(line));
      assert.equal(rows.length, 1, `${JSON.stringify(role)}: expected the row to be updated, got ${rows.length} rows`);
      assert.match(rows[0], /\| Product Manager \| 4\.2\/5 \| Applied \|/);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});
