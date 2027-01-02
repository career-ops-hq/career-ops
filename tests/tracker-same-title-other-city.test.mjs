// One employer, one title, two cities, no posting URL (a pasted description or a
// recruiter's email). merge-tracker.mjs folded the second evaluation into the
// first row, so an Applied row in Berlin took the score, date and report of the
// Munich job, and dedup-tracker.mjs deleted one of two such rows. Both now read
// two stated, different cities as two openings, and everything less certain as
// unknown, which merges as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolatedBatchStatePath } from './helpers.mjs';
import { namesDifferentCities, trackerRowLocation } from '../lib/location-normalize.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const LOCATION_HEADER = '| # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes |';
const FIRST = '001-example-2026-12-01.md';
const SECOND = '002-example-2026-12-02.md';

function workspace(t, header, rows) {
  const base = mkdtempSync(join(tmpdir(), 'tracker-other-city-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  for (const dir of ['data', 'reports', 'additions']) mkdirSync(join(base, dir));
  const separator = `|${'---|'.repeat(header.split('|').length - 2)}`;
  writeFileSync(join(base, 'data', 'applications.md'), ['# Applications Tracker', '', header, separator, ...rows, ''].join('\n'));
  return base;
}

function report(base, name, { location, url = 'N/A' }) {
  writeFileSync(join(base, 'reports', name), [
    '# Evaluation: Example — Software Engineer', '', `**URL:** ${url}`, '', '## Machine Summary', '',
    '```yaml', 'company: "Example"', 'role: "Software Engineer"', `posting_location: ${JSON.stringify(location)}`, '```', '',
  ].join('\n'));
}

function run(base, script) {
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: base,
    CAREER_OPS_TRACKER: join(base, 'data', 'applications.md'),
    CAREER_OPS_ADDITIONS: join(base, 'additions'),
    CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(join(base, 'additions')),
    CAREER_OPS_FOLLOWUPS: '',
    CAREER_OPS_REPORTS_DIR: '',
    CAREER_OPS_PDF_INDEX: '',
  };
  delete env.CAREER_OPS_DATA_DIR;
  delete env.CAREER_OPS_CODE_ROOT;
  const result = spawnSync(process.execPath, [join(ROOT, script)], { encoding: 'utf-8', env });
  assert.equal(result.error, undefined);
  return result;
}

const rowsOf = (base) => readFileSync(join(base, 'data', 'applications.md'), 'utf-8').split('\n').filter((l) => /^\|\s*\d+\s*\|/.test(l));

/** Merge one evaluation of the same title into a tracker that holds `row`. */
function merge(t, { header = HEADER, row, first, second, num = 2 }) {
  const base = workspace(t, header, [row]);
  report(base, FIRST, first);
  report(base, SECOND, second);
  writeFileSync(join(base, 'additions', '2.tsv'),
    `num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n${num}\t2026-12-02\tExample\tSoftware Engineer\tEvaluated\t4.0/5\t❌\t[2](reports/${SECOND})\tonsite\n`);
  const result = run(base, 'merge-tracker.mjs');
  assert.equal(result.status, 0, result.stderr);
  return rowsOf(base);
}

const APPLIED = `| 1 | 2026-12-01 | Example | Software Engineer | 4.2/5 | Applied | ✅ | [1](../reports/${FIRST}) | sent; Location: Berlin |`;

test('merge-tracker keeps an Applied row and adds the same title in another city', (t) => {
  const rows = merge(t, { row: APPLIED, first: { location: 'Berlin' }, second: { location: 'Munich' } });
  assert.equal(rows.length, 2);
  assert.ok(rows.includes(APPLIED), rows.join('\n'));
  assert.match(rows.find((r) => r !== APPLIED), /\| 4\.0\/5 \| Evaluated \|.*Location: Munich/);
});

test('merge-tracker reads the city from the Location cell or the row\'s own report', (t) => {
  const cell = `| 1 | 2026-12-01 | Example | Software Engineer | Berlin | 4.2/5 | Applied | ✅ | [1](../reports/${FIRST}) | sent |`;
  assert.equal(merge(t, { header: LOCATION_HEADER, row: cell, first: { location: null }, second: { location: 'Munich' } }).length, 2);
  const bare = APPLIED.replace('; Location: Berlin', '');
  assert.equal(merge(t, { row: bare, first: { location: 'Berlin' }, second: { location: 'Munich' } }).length, 2);
});

test('merge-tracker does not let an equal entry number fold two cities', (t) => {
  assert.equal(merge(t, { row: APPLIED, first: { location: 'Berlin' }, second: { location: 'Munich' }, num: 1 }).length, 2);
});

test('merge-tracker still updates the row for a re-evaluation', (t) => {
  for (const location of ['Berlin, Germany', 'Berlin (Hybrid)', 'Berlin; Munich', 'Remote', null]) {
    const rows = merge(t, { row: APPLIED, first: { location: 'Berlin' }, second: { location } });
    assert.equal(rows.length, 1, `${location}: ${rows.join('\n')}`);
  }
});

test('merge-tracker still updates the row when the URL shows one posting', (t) => {
  const url = 'https://jobs.example.com/1';
  assert.equal(merge(t, { row: APPLIED, first: { location: 'Berlin', url }, second: { location: 'Munich', url } }).length, 1);
});

const evaluated = (num, notes, file = '—') => `| ${num} | 2026-12-0${num} | Example | Software Engineer | 4.${num}/5 | Evaluated | ❌ | ${file} | ${notes} |`;

test('dedup-tracker keeps one title in two cities, and verify-pipeline does not call it a duplicate', (t) => {
  const rows = [evaluated(1, 'a; Location: Berlin'), evaluated(2, 'b; Location: Munich')];
  const base = workspace(t, HEADER, rows);
  assert.doesNotMatch(run(base, 'verify-pipeline.mjs').stdout, /Possible duplicates/);
  assert.equal(run(base, 'dedup-tracker.mjs').status, 0);
  assert.deepEqual(rowsOf(base), rows);
});

test('dedup-tracker reads the city from the report when the row states none', (t) => {
  const rows = [evaluated(1, 'a', `[1](../reports/${FIRST})`), evaluated(2, 'b', `[2](../reports/${SECOND})`)];
  const base = workspace(t, HEADER, rows);
  report(base, FIRST, { location: 'Berlin' });
  report(base, SECOND, { location: 'Munich' });
  assert.equal(run(base, 'dedup-tracker.mjs').status, 0);
  assert.deepEqual(rowsOf(base), rows);
});

test('dedup-tracker still merges one city, an unknown city, and one shared report', (t) => {
  const shared = `[1](../reports/${FIRST})`;
  for (const rows of [
    [evaluated(1, 'a; Location: Berlin'), evaluated(2, 'b; Location: Berlin, Germany')],
    [evaluated(1, 'a; Location: Berlin'), evaluated(2, 'b')],
    [evaluated(1, 'a; Location: Berlin', shared), evaluated(2, 'b; Location: Munich', shared)],
  ]) {
    const base = workspace(t, HEADER, rows);
    report(base, FIRST, { location: null });
    assert.equal(run(base, 'dedup-tracker.mjs').status, 0);
    assert.equal(rowsOf(base).length, 1, rows.join('\n'));
  }
});

test('namesDifferentCities needs two stated cities that differ', () => {
  for (const [a, b] of [
    ['Berlin', 'Munich'], ['Berlin, Germany', 'Munich, Germany'], ['San Francisco, CA', 'San Jose, CA'],
    ['New York, NY', 'New Orleans, LA'], ['Toronto, Ontario, Canada', 'Ottawa, Ontario, Canada'],
    ['Berlin; Munich', 'Hamburg'], ['Hybrid - Boston, MA', 'Austin, TX (On-site)'], ['Αθήνα', 'Θεσσαλονίκη'], ['東京', '大阪'],
  ]) {
    assert.ok(namesDifferentCities(a, b) && namesDifferentCities(b, a), `${a} / ${b}`);
  }
  for (const [a, b] of [
    ['', 'Berlin'], [null, 'Berlin'], ['—', 'Berlin'], ['Remote', 'Berlin'], ['Remote (Germany)', 'Berlin'],
    ['Germany', 'Berlin'], ['EMEA', 'Berlin'], ['3 Locations', 'Berlin'], ['New York', 'Buffalo, NY'],
    ['Berlin', 'Berlin, Germany'], ['Berlin (Hybrid)', 'berlin'], ['Berlin office, 3 days a week', 'Berlin'],
    ['München', 'Munich, Germany'], ['Zürich', 'Zurich, Switzerland'], ['St. Louis, MO', 'Saint Louis'], ['東京', '東京都'],
    ['Berlin; Munich', 'Munich'], ['Berlin, Munich', 'Munich'], ['Berlin or Munich', 'Munich'], ['Austin, TX', 'Round Rock, TX'],
  ]) {
    assert.ok(!namesDifferentCities(a, b) && !namesDifferentCities(b, a), `${a} / ${b}`);
  }
});

test('trackerRowLocation reads the cell first, then the Notes label up to its semicolon', () => {
  assert.equal(trackerRowLocation({ location: 'Berlin', notes: 'Location: Munich' }), 'Berlin');
  assert.equal(trackerRowLocation({ location: '—', notes: 'fit; Location: Washington, D.C.; Re-eval 2026-12-02' }), 'Washington, D.C.');
  assert.equal(trackerRowLocation({ notes: 'relocation: paid' }), '');
});
