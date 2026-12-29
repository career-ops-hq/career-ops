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

test('a Unicode dash reads like a hyphen in a counted cadence', () => {
  // U+2010 hyphen, U+2011 non-breaking hyphen, U+2012 figure dash,
  // U+2013 en dash, U+2014 em dash, U+2212 minus sign.
  for (const d of ['\u2010', '\u2011', '\u2012', '\u2013', '\u2014', '\u2212']) {
    assert.equal(per(`It ran semi${d}monthly.`), 24, `semi U+${d.codePointAt(0).toString(16)} monthly`);
    assert.equal(per(`It ran semi${d}annually.`), 2, `semi U+${d.codePointAt(0).toString(16)} annually`);
    assert.equal(per(`It ran half${d}yearly.`), 2, `half U+${d.codePointAt(0).toString(16)} yearly`);
    assert.equal(per(`It ran bi${d}weekly.`), 26, `bi U+${d.codePointAt(0).toString(16)} weekly`);
    assert.equal(per(`It ran bi${d}monthly.`), null, `bi U+${d.codePointAt(0).toString(16)} monthly`);
  }
});

test('every spelled-out count in front of a cadence is a count', () => {
  const words = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'fifteen', 'twenty', 'thirty', 'hundred', 'couple', 'few', 'several', 'multiple', 'many', 'numerous', 'dozen'];
  for (const w of words) {
    for (const c of ['daily', 'weekly', 'monthly', 'quarterly', 'annually', 'yearly']) {
      assert.equal(per(`It ran ${w} times ${c}.`), null, `${w} times ${c}`);
    }
  }
  assert.equal(per('It ran a couple of times weekly.'), null);
  assert.equal(per('It ran dozens of times daily.'), null);
  // "times" as a noun is not a count: the cadence still reads.
  assert.equal(per('We review response times weekly.'), 52);
  assert.equal(per('Lead times monthly went down.'), 12);
});

test('the count check covers every form of a cadence', () => {
  const counted = [
    'It ran twice every week.', 'It ran two times each week.', 'It ran five times every day.',
    'It ran three times each day.', 'It ran twice every month.', 'It ran four times each month.',
    'It ran twice every quarter.', 'It ran three times every year.', 'It ran 3 times every week.',
    'It ran twice every six months.', 'It ran three times every two weeks.', 'It ran twice every other week.',
  ];
  for (const t of counted) assert.equal(per(t), null, t);
  // A counted form leaves the CLI count in charge.
  assert.equal(resolveFrequency('It ran two times each week.', { occurrencesPerYear: 104 }).occurrencesPerYear, 104);
  assert.equal(resolveFrequency('It ran twice every six months.', { occurrencesPerYear: 4 }).occurrencesPerYear, 4);
  // The uncounted forms keep their rates.
  const bare = { 'It ran every day.': 260, 'It ran each week.': 52, 'It ran every month.': 12, 'It ran every quarter.': 4, 'It ran every year.': 1, 'It ran once a year.': 1, 'It ran every six months.': 2, 'It ran every other week.': 26 };
  for (const [t, n] of Object.entries(bare)) assert.equal(per(t), n, t);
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

// A story that named more than one cadence took whichever came first in the
// pattern table, not the cadence of the task that was sped up: "weekly payroll
// reconciliation" plus "our daily standup" read as daily (260 a year), and the
// story text beat an explicit --frequency weekly.
const MIXED_CADENCE_STORY = 'The weekly payroll reconciliation was manual. I cut it from 8 hours to 2 hours. I demoed it in our daily standup.';

test('a story naming two different cadences is not read as either', () => {
  assert.equal(resolveFrequency(MIXED_CADENCE_STORY, {}), null);
  assert.equal(resolveFrequency(MIXED_CADENCE_STORY, { frequency: 'weekly' }).occurrencesPerYear, 52);
  assert.equal(resolveFrequency(MIXED_CADENCE_STORY, { occurrencesPerYear: 50 }).occurrencesPerYear, 50);
  // One cadence named twice still reads.
  assert.equal(per('It ran weekly. Every week the team reviewed it.'), 52);
});

function runMixedCadence(extraArgs) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-roi-mixed-'));
  try {
    mkdirSync(join(dataRoot, 'interview-prep'));
    writeFileSync(join(dataRoot, 'cv.md'), '# Test\n- Automated payroll reconciliation, cutting it from 8 hours to 2 hours.\n');
    writeFileSync(join(dataRoot, 'interview-prep', 'story-bank.md'), [
      '# Story Bank', '',
      '### [Process Improvement] Automated the payroll reconciliation', '',
      '**Source:** Acme Corp, 2025', '',
      '**S (Situation):** The weekly payroll reconciliation was manual.', '',
      '**T (Task):** Reduce the manual processing time.', '',
      '**A (Action):** I built a script that cut the reconciliation from 8 hours to 2 hours.', '',
      '**R (Result):** I demoed it in our daily standup and the team adopted it.', '',
      '**Reflection:** N/A', '',
      '**Best for questions about:** automation', '',
    ].join('\n'));
    const r = spawnSync(process.execPath, [join(ROOT, 'negotiation-roi.mjs'), '--wage', '50', ...extraArgs], {
      cwd: ROOT, encoding: 'utf-8',
      env: { ...process.env, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: '' },
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
}

test('a real run with two cadences in the story uses --frequency', () => {
  const out = runMixedCadence(['--frequency', 'weekly']);
  assert.equal(out.calculable.length, 1);
  const calc = out.calculable[0].calculation;
  assert.equal(calc.occurrencesPerYear, 52);
  assert.equal(calc.annualValue, 6 * 50 * 52);
});

test('a real run with two cadences and no flag leaves the claim uncalculable', () => {
  const out = runMixedCadence([]);
  assert.equal(out.calculable.length, 0);
  assert.equal(out.uncalculable.length, 1);
  assert.match(out.uncalculable[0].reason, /several cadences \(daily, weekly\)/);
  assert.match(out.uncalculable[0].reason, /--frequency/);
});
