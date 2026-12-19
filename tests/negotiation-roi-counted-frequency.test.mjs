// negotiation-roi.mjs read a cadence word with a count in front as the bare
// cadence: "semi-monthly" as monthly (12 a year, not 24), "semi-annually" as
// annually (1, not 2), "twice weekly" as weekly. The story text wins over
// --occurrences, so the user could not correct the annual value from the CLI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveFrequency } from '../negotiation-roi.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const per = (text) => resolveFrequency(text, {})?.occurrencesPerYear ?? null;

test('semi-monthly and twice-a-month tasks run 24 times a year', () => {
  for (const t of ['It ran semi-monthly.', 'It ran semimonthly.', 'It ran twice a month.', 'It ran twice monthly.']) {
    assert.equal(per(t), 24, t);
  }
});

test('semi-annual and half-yearly tasks run twice a year', () => {
  for (const t of ['It ran semi-annually.', 'It ran biannually.', 'It ran half-yearly.', 'It ran twice a year.', 'It ran every six months.']) {
    assert.equal(per(t), 2, t);
  }
});

test('a counted cadence with no single reading is not guessed', () => {
  for (const t of ['It ran bi-monthly.', 'It ran twice weekly.', 'It ran 3 times weekly.', 'It ran twice daily.']) {
    assert.equal(per(t), null, t);
  }
  // With nothing read from the story, the CLI count applies.
  assert.equal(resolveFrequency('It ran twice weekly.', { occurrencesPerYear: 104 }).occurrencesPerYear, 104);
});

test('the bare cadences keep their rates', () => {
  const cases = { 'It ran daily.': 260, 'It ran weekly.': 52, 'It ran bi-weekly.': 26, 'It ran monthly.': 12, 'It ran once a month.': 12, 'It ran quarterly.': 4, 'It ran annually.': 1, 'It ran yearly.': 1 };
  for (const [t, n] of Object.entries(cases)) assert.equal(per(t), n, t);
});

test('a real run annualizes a semi-monthly task at 24 a year', () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-roi-freq-'));
  try {
    mkdirSync(join(dataRoot, 'interview-prep'));
    writeFileSync(join(dataRoot, 'cv.md'), '# Test\n- Cut payroll reconciliation from 8 hours to 2 hours per pay run.\n');
    writeFileSync(join(dataRoot, 'interview-prep', 'story-bank.md'), [
      '# Story Bank', '',
      '### [Payroll] Payroll reconciliation', '',
      '**Source:** Acme Corp, 2025', '',
      '**S (Situation):** Reconciliation ran semi-monthly, on every pay run.', '',
      '**T (Task):** Speed it up.', '',
      '**A (Action):** I cut payroll reconciliation from 8 hours to 2 hours.', '',
      '**R (Result):** Faster close.', '',
      '**Reflection:** N/A', '',
      '**Best for questions about:** efficiency', '',
    ].join('\n'));
    const r = spawnSync(process.execPath, [join(ROOT, 'negotiation-roi.mjs'), '--wage', '50'], {
      cwd: ROOT, encoding: 'utf-8',
      env: { ...process.env, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: '' },
    });
    assert.equal(r.status, 0, r.stderr);
    const calc = JSON.parse(r.stdout).calculable[0].calculation;
    assert.equal(calc.occurrencesPerYear, 24);
    assert.equal(calc.annualValue, 6 * 50 * 24);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});
