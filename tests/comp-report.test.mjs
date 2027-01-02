// tests/comp-report.test.mjs — comp-report.mjs rolls data/features.json up by
// segment and lists high-fit roles whose best-case pay misses the floor. No
// network, no model call.
//
// Run:  node --test tests/comp-report.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'comp-report.mjs');

const ROWS = [
  { report_num: 1, company: 'Northwind Labs', role: 'Staff Engineer', archetype: 'Platform', company_type: 'startup', ic_vs_mgmt: 'ic', preferred_employer: true, comp_mid: 200000, comp_high: 220000, existing_score: 4.2, final_decision: 'Apply' },
  { report_num: 2, company: 'Contoso', role: 'Engineer', archetype: 'Platform', company_type: 'enterprise', ic_vs_mgmt: 'ic', preferred_employer: false, comp_mid: 100000, comp_high: 110000, existing_score: 4.5, final_decision: 'Apply' },
  { report_num: 3, company: 'Fabrikam', role: 'Analyst', archetype: 'Data', company_type: 'enterprise', ic_vs_mgmt: 'ic', preferred_employer: false, comp_mid: null, comp_high: null, existing_score: 2.0, final_decision: 'Skip' },
];

function run(rows, floor, extra = []) {
  const root = mkdtempSync(join(tmpdir(), 'comp-report-'));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'data', 'features.json'), JSON.stringify(rows));
  writeFileSync(join(root, 'config', 'profile.yml'), `compensation:\n  minimum: "$${floor.toLocaleString('en-US')}"\n`);
  const r = spawnSync(process.execPath, [SCRIPT, ...extra], { env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PROFILE: '' }, encoding: 'utf8' });
  const docs = join(root, 'output');
  return { ...r, written: existsSync(docs) ? readdirSync(docs) : [] };
}

test('--json aggregates posted pay only and flags the fit-yes / comp-no role', () => {
  const r = run(ROWS, 150000, ['--json']);
  assert.equal(r.status, 0, r.stderr);
  const a = JSON.parse(r.stdout);
  assert.equal(a.total, 3);
  assert.equal(a.withCompCount, 2);
  assert.equal(a.floor, 150000);
  assert.equal(a.overallMedian, 150000);
  assert.deepEqual(a.fitYesCompNo.map((x) => x.report_num), [2]);
});

test('--json writes no file', () => {
  assert.deepEqual(run(ROWS, 150000, ['--json']).written, []);
});

test('without --json it writes one dated report', () => {
  const r = run(ROWS, 150000);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.written.length, 1);
  assert.match(r.written[0], /^comp-market-analysis-\d{4}-\d{2}-\d{2}\.md$/);
});

test('a role with no posted pay is never listed as under the floor', () => {
  const r = run([ROWS[2]], 150000, ['--json']);
  assert.deepEqual(JSON.parse(r.stdout).fitYesCompNo, []);
});

function runProfile(rows, profile, extra = ['--json'], override = '') {
  const root = mkdtempSync(join(tmpdir(), 'comp-report-'));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'data', 'features.json'), JSON.stringify(rows));
  writeFileSync(join(root, 'config', 'profile.yml'), profile);
  const over = join(root, 'override.yml');
  if (override) writeFileSync(over, override);
  const r = spawnSync(process.execPath, [SCRIPT, ...extra], { env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PROFILE: override ? over : '' }, encoding: 'utf8' });
  return { ...r, root };
}

test('CAREER_OPS_PROFILE sets the floor', () => {
  const r = runProfile(ROWS, 'compensation:\n  minimum: "$150,000"\n', ['--json'], 'compensation:\n  minimum: "$250,000"\n');
  assert.equal(JSON.parse(r.stdout).floor, 250000);
});

test('a numeric minimum wins over target_range', () => {
  const r = runProfile(ROWS, 'compensation:\n  minimum: 150000\n  target_range: "$170K-$200K"\n');
  assert.equal(JSON.parse(r.stdout).floor, 150000);
});

test('posted pay is converted under the active profile, unknown currency is not compared', () => {
  const base = { role: 'Engineer', final_decision: 'Apply', pay_source: 'posted range in the JD', pay_min: 100000, pay_max: 100000, pay_mid: 100000, comp_mid: 130000, comp_high: 130000 };
  const r = runProfile([{ ...base, report_num: 1, pay_currency: 'GBP' }, { ...base, report_num: 2, pay_currency: '' }],
    'compensation:\n  minimum: 125000\n  currency: USD\n  fx_rates:\n    GBP: 1.2\n');
  const a = JSON.parse(r.stdout);
  assert.equal(a.overallMedian, 120000);
  assert.deepEqual(a.fitYesCompNo.map((x) => x.report_num), [1]);
});

test('amounts carry the profile currency', () => {
  const r = runProfile(ROWS, 'compensation:\n  minimum: 150000\n  currency: GBP\n', []);
  assert.doesNotMatch(r.stdout, /\$\d/);
  assert.match(r.stdout, /£150,000/);
});

test('an empty watchlist does not claim unknown pay clears the floor', () => {
  const r = runProfile([{ ...ROWS[2], final_decision: 'Apply' }], 'compensation:\n  minimum: 150000\n', []);
  const docs = join(r.root, 'output');
  const md = readFileSync(join(docs, readdirSync(docs)[0]), 'utf8');
  assert.doesNotMatch(md, /every high-fit role clears/);
  assert.match(md, /no high-fit role is confirmed below/);
});

test('importing the module writes nothing and does not exit', () => {
  const root = mkdtempSync(join(tmpdir(), 'comp-report-import-'));
  const code = `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)}); process.stdout.write('imported');`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PROFILE: '' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'imported');
  assert.equal(existsSync(join(root, 'output')), false);
});

test('the report names both sources of the floor', () => {
  const root = mkdtempSync(join(tmpdir(), 'comp-report-floor-'));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'data', 'features.json'), JSON.stringify(ROWS));
  writeFileSync(join(root, 'config', 'profile.yml'), 'compensation:\n  target_range: "$150,000 - $180,000"\n');
  const r = spawnSync(process.execPath, [SCRIPT], { env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PROFILE: '' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [file] = readdirSync(join(root, 'output'));
  assert.match(readFileSync(join(root, 'output', file), 'utf8'), /`compensation\.minimum`, else the low end of `compensation\.target_range`/);
  assert.match(r.stdout, /^Floor \(minimum or target_range\):/m);
});

test('--help and -h print usage and write no report', () => {
  for (const flag of ['--help', '-h']) {
    const root = mkdtempSync(join(tmpdir(), 'comp-report-help-'));
    const r = spawnSync(process.execPath, [SCRIPT, flag], { env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PROFILE: '' }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Usage:/m);
    assert.equal(existsSync(join(root, 'output')), false);
  }
});

test('the report stays out of documents/, which intake reads as the user sources', () => {
  const r = run(ROWS, 150000);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.written.length, 1);
  assert.match(r.stdout, /Wrote output[\\/]comp-market-analysis-/);
});
