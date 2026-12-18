// Companies applied to in the last 90 days are flagged, never skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAppliedRows, recentlyApplied, recentlyAppliedLabel } from '../lib/recently-applied.mjs';
import { buildRow } from '../build-features.mjs';
import { resolveRules } from '../lib/scoring-profile.mjs';

const TRACKER = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-09-01 | Acme Inc | Analyst | 4.0/5 | Applied | ✅ | [001](../reports/001-acme-2026-09-01.md) | sent |
| 2 | 2026-10-20 | Globex | Lead | 4.2/5 | Evaluated | ❌ | [002](../reports/002-globex-2026-10-20.md) | not sent |
| 3 | 2026-06-01 | Initech | Lead | 4.2/5 | Rejected | ✅ | [003](../reports/003-initech-2026-06-01.md) | old |
| 4 | 2026-10-25 | Umbrella | Lead | 4.2/5 | Interview | ✅ | [004](../reports/004-umbrella-2026-10-25.md) | in flight |
`;

function rows() {
  const root = mkdtempSync(join(tmpdir(), 'recent-applied-'));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'applications.md'), TRACKER);
  return loadAppliedRows(root);
}

const NOW = new Date('2026-11-05T00:00:00Z');

test('an application inside 90 days flags the company, ignoring corporate form', () => {
  const hit = recentlyApplied('Acme', rows(), { now: NOW });
  assert.equal(hit.num, 1);
  assert.equal(hit.days_ago, 65);
  assert.equal(recentlyAppliedLabel(hit), 'applied 65d ago (#1, Applied)');
});

test('a later status still counts as applied', () => {
  assert.equal(recentlyApplied('Umbrella', rows(), { now: NOW }).status, 'Interview');
});

test('Evaluated rows, rows past 90 days, and other companies do not flag', () => {
  const r = rows();
  assert.equal(recentlyApplied('Globex', r, { now: NOW }), null);
  assert.equal(recentlyApplied('Initech', r, { now: NOW }), null);
  assert.equal(recentlyApplied('Nobody', r, { now: NOW }), null);
  assert.equal(recentlyApplied(null, r, { now: NOW }), null);
  assert.equal(recentlyAppliedLabel(null), '');
});

test('the window is configurable', () => {
  assert.equal(recentlyApplied('Acme', rows(), { now: NOW, days: 30 }), null);
});

const REPORT = [
  '# Evaluation: Fixture', '', '**URL:** https://jobs.example.com/1', '', '## Machine Summary', '', '```yaml',
  'company: Acme', 'role: Analyst', 'score: 3.8', 'final_decision: Apply', 'advertised_comp: "Not stated"', 'comp_source: none',
  '```', '',
].join('\n');
const PROFILE = { currency: 'USD', fxRates: {}, floor: 150000, targetMin: 170000, targetMax: 200000 };

test('buildRow carries the recent application and leaves the decision alone', () => {
  const applied = rows();
  const opts = { profile: PROFILE, rules: resolveRules(undefined) };
  const row = buildRow('/x/reports/001-acme.md', REPORT, { ...opts, applied: [{ ...applied[0], date: new Date() }] });
  assert.equal(row.recently_applied.num, 1);
  assert.equal(row.final_decision, 'Apply');
  assert.equal(buildRow('/x/reports/001-acme.md', REPORT, opts).recently_applied, null);
});
