// Companies applied to in the last 90 days are flagged, never skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAppliedRows, recentlyApplied, recentlyAppliedLabel } from '../lib/recently-applied.mjs';
import { buildRow } from '../build-features.mjs';
import { localToday } from '../lib/local-today.mjs';
import { resolveRules } from '../lib/scoring-profile.mjs';

const TRACKER = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-09-01 | Acme Inc | Analyst | 4.0/5 | Applied | ✅ | [001](../reports/001-acme-2026-09-01.md) | sent |
| 2 | 2026-10-20 | Globex | Lead | 4.2/5 | Evaluated | ❌ | [002](../reports/002-globex-2026-10-20.md) | not sent |
| 3 | 2026-06-01 | Initech | Lead | 4.2/5 | Rejected | ✅ | [003](../reports/003-initech-2026-06-01.md) | old |
| 4 | 2026-10-25 | Umbrella | Lead | 4.2/5 | Interview | ✅ | [004](../reports/004-umbrella-2026-10-25.md) | in flight |
`;

function rows(tracker = TRACKER, statusLog = null) {
  const root = mkdtempSync(join(tmpdir(), 'recent-applied-'));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'applications.md'), tracker);
  if (statusLog) writeFileSync(join(root, 'data', 'status-log.tsv'), statusLog);
  // An exported CAREER_OPS_TRACKER outranks the fixture root.
  const saved = process.env.CAREER_OPS_TRACKER;
  delete process.env.CAREER_OPS_TRACKER;
  try {
    return loadAppliedRows(root);
  } finally {
    if (saved !== undefined) process.env.CAREER_OPS_TRACKER = saved;
  }
}

const NOW = new Date(2026, 10, 5, 12); // local noon: the same calendar day in every zone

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
  const row = buildRow('/x/reports/001-acme.md', REPORT, { ...opts, applied: [{ ...applied[0], date: new Date(localToday()) }] });
  assert.equal(row.recently_applied.num, 1);
  assert.equal(row.final_decision, 'Apply');
  assert.equal(buildRow('/x/reports/001-acme.md', REPORT, opts).recently_applied, null);
});

test('tab-separated and indented tracker rows count', () => {
  const tabbed = TRACKER.replace('| 1 | 2026-09-01 | Acme Inc | Analyst | 4.0/5 | Applied |', '|\t1\t|\t2026-09-01\t|\tAcme Inc\t|\tAnalyst\t|\t4.0/5\t|\tApplied\t|')
    .replace('| 4 | 2026-10-25', '  | 4 | 2026-10-25');
  const r = rows(tabbed);
  assert.equal(recentlyApplied('Acme', r, { now: NOW })?.num, 1);
  assert.equal(recentlyApplied('Umbrella', r, { now: NOW })?.num, 4);
});

test('the status log date is used before the evaluation date', () => {
  const r = rows(TRACKER, '1\t2026-10-30\tEvaluated\tApplied\tset-status\n');
  assert.equal(recentlyApplied('Acme', r, { now: NOW }).applied_date, '2026-10-30');
});

test('an application dated today counts just after local midnight east of UTC', () => {
  const saved = process.env.TZ;
  process.env.TZ = 'Pacific/Auckland';
  try {
    const r = rows(TRACKER.replace('2026-10-25', '2026-11-06'));
    assert.equal(recentlyApplied('Umbrella', r, { now: new Date('2026-11-06T00:30:00+13:00') })?.days_ago, 0);
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
});

test('two companies with no usable name do not match each other', () => {
  const r = rows(TRACKER.replace('| Acme Inc |', '| ? |'));
  assert.equal(recentlyApplied('?', r, { now: NOW }), null);
});
