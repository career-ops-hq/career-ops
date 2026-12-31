// tests/role-matcher-internship.test.mjs — "Internship" and "Jnr" are seniority
// words. The tokenizer drops both, so an internship looked the same as the
// full-time job with that title and merge-tracker folded it into that row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, rmSync } from './helpers.mjs';
import { roleFuzzyMatch, senioritiesAgree } from '../role-matcher.mjs';

const both = (a, b) => [roleFuzzyMatch(a, b), roleFuzzyMatch(b, a)];

test('an internship is not the full-time job with the same title', () => {
  for (const other of ['Mechanical Engineer', 'Senior Mechanical Engineer', 'Junior Mechanical Engineer']) {
    assert.deepEqual(both('Mechanical Engineer Internship', other), [false, false], other);
  }
  assert.deepEqual(both('Growth Marketing Internship', 'Growth Marketing Manager'), [false, false]);
});

test('Internship and Intern are the same level', () => {
  assert.deepEqual(both('Mechanical Engineer Internship', 'Mechanical Engineer Intern'), [true, true]);
  assert.deepEqual(both('Mechanical Engineer Internship', 'Mechanical Engineer Internship (Remote)'), [true, true]);
  assert.equal(senioritiesAgree('Mechanical Engineer Internship', 'Mechanical Engineer Intern'), true);
});

test('a job that runs internships is not an internship', () => {
  assert.deepEqual(both('Internship Program Director', 'Program Director Intern'), [false, false]);
  assert.deepEqual(both('Internship Program Coordinator', 'Program Coordinator Internship'), [false, false]);
  // The same posting with and without the word is one opening.
  assert.deepEqual(both('Program Manager, Internship Programs', 'Program Manager, Programs'), [true, true]);
  assert.deepEqual(both('University Relations Internship Coordinator', 'University Relations Coordinator'), [true, true]);
  // Named after the level, the other job is not what is being hired.
  assert.deepEqual(both('Product Design Internship, Director of Product Office', 'Product Design, Director of Product Office'), [false, false]);
  assert.deepEqual(both('Growth Marketing Manager Internship', 'Growth Marketing Manager Intern'), [true, true]);
});

test('Jnr is Junior', () => {
  assert.deepEqual(both('Jnr Data Engineer', 'Data Engineer'), [false, false]);
  assert.deepEqual(both('Jnr Data Engineer', 'Senior Data Engineer'), [false, false]);
  assert.deepEqual(both('Jnr Data Engineer', 'Jr. Data Engineer'), [true, true]);
});

test('merge-tracker keeps an internship and the full-time job as two rows', () => {
  const work = mkdtempSync(join(tmpdir(), 'co-role-internship-'));
  try {
    const tracker = join(work, 'applications.md');
    const additions = join(work, 'additions');
    mkdirSync(additions);
    writeFileSync(tracker, [
      '# Applications Tracker',
      '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|------|---------|------|-------|--------|-----|--------|-------|',
      '| 101 | 2026-12-01 | Example Corp | Mechanical Engineer Internship | 3.2/5 | Evaluated | ❌ | [101](../reports/101-internship.md) | summer |',
      '',
    ].join('\n'));
    writeFileSync(join(additions, '102-example.tsv'), [
      'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
      '102\t2026-12-20\tExample Corp\tMechanical Engineer\tEvaluated\t4.4/5\t❌\t[102](reports/102-engineer.md)\tfull time',
      '',
    ].join('\n'));

    execFileSync(process.execPath, [join(ROOT, 'merge-tracker.mjs')], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CAREER_OPS_ROOT: work,
        CAREER_OPS_TRACKER: tracker,
        CAREER_OPS_ADDITIONS: additions,
        CAREER_OPS_BATCH_STATE: join(work, 'batch-state.tsv'),
      },
    });

    const rows = readFileSync(tracker, 'utf8').split('\n').filter((line) => /^\|\s*\d+\s*\|/.test(line));
    assert.equal(rows.length, 2, rows.join('\n'));
    assert.ok(rows.some((line) => line.includes('Mechanical Engineer Internship') && line.includes('3.2/5')), rows.join('\n'));
    assert.ok(rows.some((line) => line.includes('| Mechanical Engineer |') && line.includes('4.4/5')), rows.join('\n'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
