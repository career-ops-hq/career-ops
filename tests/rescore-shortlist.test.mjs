// tests/rescore-shortlist.test.mjs — build-features.mjs turns report Machine
// Summaries into data/features.json, and shortlist.mjs ranks those rows with
// rescore.mjs. No network and no model call anywhere in the chain.
//
// Run:  node --test tests/rescore-shortlist.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRow } from '../build-features.mjs';
import { resolveRules, resolveWeights } from '../lib/scoring-profile.mjs';
import { compVerdict } from '../shortlist.mjs';
import { classifyComp, compMidpoint, compTargetLine, scoreRow } from '../rescore.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function report(summary, url = 'https://jobs.example.com/1') {
  return [
    '# Evaluation: Fixture', '', `**URL:** ${url}`, '', '## Machine Summary', '', '```yaml',
    ...summary, '```', '',
  ].join('\n');
}

const POSTED = report([
  'company: Northwind Labs',
  'role: Staff Platform Engineer',
  'score: 3.8',
  'archetype: Platform',
  'final_decision: Apply',
  'advertised_comp: "$180,000 - $220,000 per year"',
  'comp_min: 180000',
  'comp_max: 220000',
  'comp_currency: USD',
  'comp_period: year',
  'comp_type: base',
  'comp_source: jd_stated',
]);

const UNPOSTED = report([
  'company: Contoso Staffing',
  'role: Platform Engineer',
  'score: 3.1',
  'final_decision: Skip',
  'advertised_comp: "Not stated"',
  'comp_source: none',
], 'https://jobs.example.com/2');

const PROFILE = { currency: 'USD', fxRates: {}, floor: 150000, targetMin: 170000, targetMax: 200000 };

test('buildRow: posted pay becomes annual comp_* figures in the profile currency', () => {
  const row = buildRow('/x/reports/007-northwind.md', POSTED, { profile: PROFILE, rules: resolveRules(undefined) });
  assert.equal(row.report_num, 7);
  assert.equal(row.company, 'Northwind Labs');
  assert.equal(row.url, 'https://jobs.example.com/1');
  assert.equal(row.existing_score, 3.8);
  assert.equal(row.comp_low, 180000);
  assert.equal(row.comp_high, 220000);
  assert.equal(row.comp_mid, 200000);
  assert.equal(row.salary_posted, true);
  assert.equal(row.ic_vs_mgmt, 'ic');
  assert.equal(row.company_type, 'other');
});

test('buildRow: pay that is not posted stays null, never estimated', () => {
  const row = buildRow('/x/reports/008-contoso.md', UNPOSTED, { profile: PROFILE, rules: resolveRules(undefined) });
  assert.equal(row.comp_low, null);
  assert.equal(row.comp_mid, null);
  assert.equal(row.salary_posted, false);
});

test('buildRow: a posted advertised_comp outranks a stale none marker', () => {
  const stale = report([
    'company: Northwind Labs', 'role: Staff Platform Engineer', 'score: 3.8',
    'advertised_comp: "$180,000 - $220,000 per year"', 'comp_source: none',
  ]);
  const row = buildRow('/x/reports/009-northwind.md', stale, { profile: PROFILE, rules: resolveRules(undefined) });
  assert.equal(row.comp_low, 180000);
  assert.equal(row.comp_high, 220000);
  assert.equal(row.comp_source, 'jd_stated');
  const unposted = buildRow('/x/reports/010-contoso.md', UNPOSTED, { profile: PROFILE, rules: resolveRules(undefined) });
  assert.equal(unposted.comp_high, null);
});

test('buildRow: a report with no Machine Summary is skipped', () => {
  const row = buildRow('/x/reports/009-x.md', '# Evaluation\n\nNo summary here.\n', { profile: PROFILE, rules: resolveRules(undefined) });
  assert.equal(row.skipped, true);
});

test('buildRow: company_type and preferred_employer come from scoring.rules', () => {
  const rules = resolveRules({ rules: { preferred_employer: 'northwind', company_type: [{ type: 'startup', match: '\\blabs\\b' }] } });
  const row = buildRow('/x/reports/007-northwind.md', POSTED, { profile: PROFILE, rules });
  assert.equal(row.preferred_employer, true);
  assert.equal(row.company_type, 'startup');
});

test('compVerdict: posted pay is judged against the floor and target; unposted pay says so', () => {
  const posted = { advertised_comp: '$180,000 - $220,000', comp_source: 'jd_stated', comp_mid: 200000, comp_high: 220000 };
  assert.equal(compVerdict(posted, PROFILE).bucket, 'aboveTarget');
  assert.equal(compVerdict({ ...posted, comp_mid: 120000, comp_high: 140000 }, PROFILE).status, 'below');
  assert.equal(compVerdict({ advertised_comp: 'Not stated', comp_source: 'none' }, PROFILE).label, 'pay not posted');
});

test('compTargetLine: a single-value target is the line, the floor fallback only applies with no target', () => {
  assert.equal(compTargetLine({ floor: 150000, targetMin: 200000, targetMax: 200000 }), 200000);
  assert.equal(compTargetLine({ floor: 150000, targetMin: 170000, targetMax: 200000 }), 185000);
  assert.equal(compTargetLine({ floor: 150000, targetMin: null, targetMax: null }), 180000);
});

function gbpReport(range) {
  return report([
    'company: Northwind Labs', 'role: Staff Platform Engineer', 'score: 3.8',
    `advertised_comp: "${range}"`, 'comp_currency: GBP', 'comp_period: year', 'comp_type: base', 'comp_source: jd_stated',
    ...(range.startsWith('From') ? ['comp_min: 100000'] : ['comp_min: 85000', 'comp_max: 90000']),
  ]);
}

test('classifyComp: the floor and posted pay are compared in one currency, with fx overrides', () => {
  const rules = resolveRules(undefined);
  const gbp = { currency: 'GBP', fxRates: {}, floor: 100000, targetMin: 120000, targetMax: 140000 };
  const row = buildRow('/x/reports/011.md', gbpReport('GBP 85,000 - 90,000 per year'), { profile: gbp, rules });
  assert.equal(classifyComp(row, gbp), 'belowFloor');
  const usd = { currency: 'USD', fxRates: { GBP: 1.5 }, floor: 130000, targetMin: 150000, targetMax: 170000 };
  const over = buildRow('/x/reports/012.md', gbpReport('GBP 85,000 - 90,000 per year'), { profile: usd, rules });
  assert.equal(classifyComp(over, usd), 'meetsFloor');
});

test('classifyComp: same-currency pay ignores an fx override for that currency', () => {
  const rules = resolveRules(undefined);
  const gbp = { currency: 'GBP', fxRates: { GBP: 1.5 }, floor: 130000, targetMin: 150000, targetMax: 170000 };
  const row = buildRow('/x/reports/015.md', gbpReport('GBP 85,000 - 90,000 per year'), { profile: gbp, rules });
  assert.equal(classifyComp(row, gbp), 'belowFloor');
});

test('classifyComp: the target line is compared on the active profile conversion, not the stored midpoint', () => {
  const rules = resolveRules(undefined);
  const gbp = { currency: 'GBP', fxRates: {}, floor: 100000, targetMin: 120000, targetMax: 140000 };
  const row = buildRow('/x/reports/016.md', gbpReport('GBP 110,000 - 120,000 per year').replace('comp_min: 85000', 'comp_min: 110000').replace('comp_max: 90000', 'comp_max: 120000'), { profile: gbp, rules });
  const usd = { currency: 'USD', fxRates: { GBP: 1.5 }, floor: 130000, targetMin: 150000, targetMax: 170000 };
  assert.equal(classifyComp(row, usd), 'aboveTarget');
});

test('compVerdict: open-ended pay that cannot be judged is not blamed on a missing period or currency', () => {
  const rules = resolveRules(undefined);
  const profile = { currency: 'GBP', fxRates: {}, floor: 150000, targetMin: 170000, targetMax: 200000 };
  const row = buildRow('/x/reports/017.md', gbpReport('From GBP 100,000 per year'), { profile, rules });
  const v = compVerdict(row, profile);
  assert.equal(v.bucket, 'unknown');
  assert.doesNotMatch(v.label, /period or currency/);
});

test('compVerdict: a "from X" posting under the floor says the pay is open-ended', () => {
  const rules = resolveRules(undefined);
  const profile = { currency: 'GBP', fxRates: {}, floor: 150000, targetMin: 170000, targetMax: 200000 };
  const row = buildRow('/x/reports/018.md', gbpReport('From GBP 100,000 per year'), { profile, rules });
  const v = compVerdict(row, profile);
  assert.equal(v.bucket, 'unknown');
  assert.match(v.label, /posted pay is open-ended \(from 100,?000\)/);
});

test('compVerdict: an "up to Y" posting is judged on its top, so it is never labelled open-ended', () => {
  const rules = resolveRules(undefined);
  const profile = { currency: 'GBP', fxRates: {}, floor: 150000, targetMin: 170000, targetMax: 200000 };
  const row = buildRow('/x/reports/019.md', gbpReport('Up to GBP 100,000 per year').replace('comp_min: 85000', 'comp_max: 100000').replace('comp_max: 90000', 'comp_min: 100000'), { profile, rules });
  const v = compVerdict(row, profile);
  assert.equal(v.bucket, 'belowFloor');
  assert.doesNotMatch(v.label, /open-ended/);
});

test('classifyComp: an open-ended posting that may or may not clear the floor stays unknown', () => {
  const rules = resolveRules(undefined);
  const profile = { currency: 'GBP', fxRates: {}, floor: 150000, targetMin: 170000, targetMax: 200000 };
  const below = buildRow('/x/reports/013.md', gbpReport('From GBP 100,000 per year'), { profile, rules });
  assert.equal(classifyComp(below, profile), 'unknown');
  const above = buildRow('/x/reports/014.md', gbpReport('From GBP 160,000 per year').replace('comp_min: 100000', 'comp_min: 160000'), { profile, rules });
  assert.equal(classifyComp(above, profile), 'meetsFloor');
});

function withDataRoot(fn) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-rescore-'));
  try {
    mkdirSync(join(dataRoot, 'config'), { recursive: true });
    mkdirSync(join(dataRoot, 'reports'), { recursive: true });
    writeFileSync(join(dataRoot, 'config', 'profile.yml'),
      'compensation:\n  currency: "USD"\n  minimum: "$150K"\n  target_range: "$170K-$200K"\nscoring:\n  apply_bar: 2.0\n');
    writeFileSync(join(dataRoot, 'reports', '001-northwind.md'), POSTED);
    writeFileSync(join(dataRoot, 'reports', '002-contoso.md'), UNPOSTED);
    return fn(dataRoot);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
}

function run(dataRoot, script, args) {
  return spawnSync(process.execPath, [join(ROOT, script), ...args], {
    cwd: dataRoot, encoding: 'utf-8', timeout: 60_000,
    env: { ...process.env, CAREER_OPS_DATA_DIR: dataRoot, CAREER_OPS_ROOT: '', CAREER_OPS_PROFILE: '' },
  });
}

test('build-features then shortlist: ranked rows, and a report that decided Skip is left out', () => {
  withDataRoot((dataRoot) => {
    const built = run(dataRoot, 'build-features.mjs', []);
    assert.equal(built.status, 0, built.stderr);
    const features = JSON.parse(readFileSync(join(dataRoot, 'data', 'features.json'), 'utf-8'));
    assert.deepEqual(features.map((r) => r.report_num), [1, 2]);

    const listed = run(dataRoot, 'shortlist.mjs', ['--json']);
    assert.equal(listed.status, 0, listed.stderr);
    const out = JSON.parse(listed.stdout);
    assert.equal(out.minFit, 2);
    assert.deepEqual(out.rows.map((r) => r.report_num), [1]);
    assert.equal(out.skippedByReport, 1);
    assert.equal(out.rows[0].comp_bucket, 'aboveTarget');

    const all = JSON.parse(run(dataRoot, 'shortlist.mjs', ['--json', '--include-skipped']).stdout);
    assert.deepEqual(all.rows.map((r) => r.report_num), [1, 2]);
    assert.equal(all.rows[1].comp_label, 'pay not posted');
  });
});

test('CAREER_OPS_PROFILE redirects the scoring bar and the pay floor', () => {
  withDataRoot((dataRoot) => {
    const override = join(dataRoot, 'alt-profile.yml');
    writeFileSync(override, 'compensation:\n  currency: "USD"\n  minimum: "$250K"\n  target_range: "$260K-$300K"\nscoring:\n  apply_bar: 1.5\n');
    const env = { ...process.env, CAREER_OPS_DATA_DIR: dataRoot, CAREER_OPS_ROOT: '', CAREER_OPS_PROFILE: override };
    const go = (script, args) => spawnSync(process.execPath, [join(ROOT, script), ...args], { cwd: dataRoot, encoding: 'utf-8', timeout: 60_000, env });
    assert.equal(go('build-features.mjs', []).status, 0);
    const out = JSON.parse(go('shortlist.mjs', ['--json', '--include-skipped']).stdout);
    assert.equal(out.minFit, 1.5);
    assert.equal(out.rows.find((r) => r.report_num === 1).comp_bucket, 'belowFloor');
  });
});

test('build-features --help prints usage and writes nothing', () => {
  withDataRoot((dataRoot) => {
    const r = run(dataRoot, 'build-features.mjs', ['--help']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Usage:/m);
    assert.equal(existsSync(join(dataRoot, 'data', 'features.json')), false);
  });
});

test('rescore and shortlist without features.json name the command that builds it', () => {
  withDataRoot((dataRoot) => {
    for (const script of ['rescore.mjs', 'shortlist.mjs']) {
      const r = run(dataRoot, script, ['--json']);
      assert.equal(r.status, 1, `${script}: ${r.stdout}`);
      assert.match(r.stderr, /node build-features\.mjs/);
    }
  });
});

test('rescore --top reads both "--top N" and "--top=N"', () => {
  withDataRoot((dataRoot) => {
    assert.equal(run(dataRoot, 'build-features.mjs', []).status, 0);
    const rows = (args) => JSON.parse(run(dataRoot, 'rescore.mjs', ['--json', ...args]).stdout).length;
    assert.equal(rows([]), 2);
    assert.equal(rows(['--top', '1']), 1);
    assert.equal(rows(['--top=1']), 1);
  });
});

test('rescore --top rejects zero, negative, and non-numeric limits', () => {
  withDataRoot((dataRoot) => {
    assert.equal(run(dataRoot, 'build-features.mjs', []).status, 0);
    for (const args of [['--top=-1'], ['--top', '0'], ['--top=abc'], ['--top']]) {
      const r = run(dataRoot, 'rescore.mjs', ['--json', ...args]);
      assert.equal(r.status, 1, `${args.join(' ')}: ${r.stdout}`);
      assert.match(r.stderr, /--top/);
    }
  });
});

test('scoreRow: company rules are applied to the company at rescore time, not read from stored features', () => {
  const stale = buildRow('/x/reports/020.md', UNPOSTED, { profile: PROFILE, rules: resolveRules(undefined) });
  const row = { ...stale, company: 'Acme Labs', company_type: 'other', preferred_employer: false };
  const rules = resolveRules({ rules: { preferred_employer: 'acme', company_type: [{ type: 'startup', match: '\\blabs\\b' }] } });
  const weights = resolveWeights({ company_type: { startup: 1.0 }, preferred_employer: 0.5 });
  assert.equal(scoreRow(row, weights, rules).new_score, 4.0);
  assert.equal(scoreRow(row, weights, resolveRules(undefined)).new_score, 2.5);
});

test('classifyComp: posted pay is converted under the active fx_rates even when the stored comp_* are null', () => {
  const stored = report([
    'company: Acme', 'role: Engineer', 'score: 3.8', 'advertised_comp: "USD 80,000 - 90,000 per year"',
    'comp_min: 80000', 'comp_max: 90000', 'comp_currency: USD', 'comp_period: year', 'comp_type: base', 'comp_source: jd_stated',
  ]);
  const krwNoFx = { currency: 'KRW', fxRates: {}, floor: 140000000, targetMin: null, targetMax: null };
  const row = buildRow('/x/reports/021.md', stored, { profile: krwNoFx, rules: resolveRules(undefined) });
  assert.equal(row.comp_mid, null);
  assert.equal(classifyComp(row, krwNoFx), 'unknown');
  assert.equal(classifyComp(row, { ...krwNoFx, fxRates: { USD: 1400 } }), 'belowFloor');
  assert.equal(classifyComp({ ...row, pay_source: '' }, { ...krwNoFx, fxRates: { USD: 1400 } }), 'unknown');
});

test('compVerdict: structured ATS pay with no advertised_comp text is still posted pay', () => {
  const ats = { advertised_comp: null, comp_source: 'jd_stated', comp_min: 180000, comp_max: 220000, comp_currency: 'USD', comp_mid: 200000, comp_high: 220000 };
  const v = compVerdict(ats, PROFILE);
  assert.equal(v.bucket, 'aboveTarget');
  assert.doesNotMatch(v.label, /pay not posted/);
  assert.match(v.label, /180,?000.*220,?000/);
  assert.equal(compVerdict({ ...ats, comp_source: 'none', comp_mid: null, comp_high: null }, PROFILE).label, 'pay not posted');
});

test('shortlist --top rejects a fractional limit', () => {
  withDataRoot((dataRoot) => {
    assert.equal(run(dataRoot, 'build-features.mjs', []).status, 0);
    const r = run(dataRoot, 'shortlist.mjs', ['--json', '--top', '0.5']);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /--top/);
    assert.equal(run(dataRoot, 'shortlist.mjs', ['--json', '--top', '1']).status, 0);
  });
});

test('compVerdict: structured pay names its period in all three forms', () => {
  const base = { advertised_comp: null, comp_source: 'jd_stated', comp_currency: 'USD', comp_period: 'hour' };
  assert.match(compVerdict({ ...base, comp_min: 80, comp_max: 100 }, PROFILE).label, /USD 80 - 100 per hour/);
  assert.match(compVerdict({ ...base, comp_min: 80 }, PROFILE).label, /USD from 80 per hour/);
  assert.match(compVerdict({ ...base, comp_max: 100 }, PROFILE).label, /USD up to 100 per hour/);
  // No period on the record: nothing is invented.
  const none = compVerdict({ ...base, comp_period: null, comp_min: 80, comp_max: 100 }, PROFILE).label;
  assert.match(none, /USD 80 - 100 \(/);
});

test('scoreRow: returns the company flags it scored with, not the stored ones', () => {
  const stale = buildRow('/x/reports/022.md', UNPOSTED, { profile: PROFILE, rules: resolveRules(undefined) });
  const row = { ...stale, company: 'Acme Labs', company_type: 'other', preferred_employer: false };
  const rules = resolveRules({ rules: { preferred_employer: 'acme', company_type: [{ type: 'startup', match: '\\blabs\\b' }] } });
  const scored = scoreRow(row, resolveWeights({ company_type: { startup: 1.0 }, preferred_employer: 0.5 }), rules);
  assert.equal(scored.company_type, 'startup');
  assert.equal(scored.preferred_employer, true);
  const plain = scoreRow(row, resolveWeights(undefined), resolveRules(undefined));
  assert.equal(plain.company_type, 'other');
  assert.equal(plain.preferred_employer, false);
});

// prlimit ships with util-linux; a host without it skips this test instead of failing on ENOENT.
const prlimitSkip = process.platform !== 'linux'
  ? 'prlimit is Linux only'
  : (spawnSync('prlimit', ['--version']).error?.code === 'ENOENT' && 'prlimit is not installed');

test('build-features keeps the previous features.json when the new write fails', { skip: prlimitSkip }, () => {
  withDataRoot((dataRoot) => {
    const out = join(dataRoot, 'data', 'features.json');
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, '[]\n');
    // A 1 KiB file-size limit fails the write of the larger new cache (EFBIG).
    const r = spawnSync('prlimit', ['--fsize=1024', process.execPath, join(ROOT, 'build-features.mjs')], {
      cwd: dataRoot, encoding: 'utf-8', timeout: 60_000,
      env: { ...process.env, CAREER_OPS_DATA_DIR: dataRoot, CAREER_OPS_ROOT: '', CAREER_OPS_PROFILE: '' },
    });
    assert.ok(exitedNonZero(r), describeSpawn(r, 'the write under the size limit fails'));
    assert.match(r.stderr, /\bEFBIG\b/, describeSpawn(r, 'the failure is the size limit, not an earlier error'));
    assert.equal(readFileSync(out, 'utf-8'), '[]\n', 'the previous cache is left whole');
  });
});

test('build-features writes features.json owner-only, since it copies report details', { skip: process.platform === 'win32' && 'POSIX file modes' }, () => {
  withDataRoot((dataRoot) => {
    const out = join(dataRoot, 'data', 'features.json');
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, '[]\n', { mode: 0o644 });
    const r = spawnSync(process.execPath, [join(ROOT, 'build-features.mjs')], {
      cwd: dataRoot, encoding: 'utf-8', timeout: 60_000,
      env: { ...process.env, CAREER_OPS_DATA_DIR: dataRoot, CAREER_OPS_ROOT: '', CAREER_OPS_PROFILE: '' },
    });
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(statSync(out).mode & 0o777, 0o600);
  });
});

const payReport = (company, decision, currency, lo, hi) => report([
  `company: ${company}`, 'role: Platform Engineer', 'score: 3.8', `final_decision: ${decision}`,
  `advertised_comp: "${currency} ${lo} - ${hi} per year"`,
  `comp_min: ${lo}`, `comp_max: ${hi}`, `comp_currency: ${currency}`, 'comp_period: year', 'comp_type: base', 'comp_source: jd_stated',
]);

function replaceReports(dataRoot, files) {
  rmSync(join(dataRoot, 'reports'), { recursive: true, force: true });
  mkdirSync(join(dataRoot, 'reports'), { recursive: true });
  for (const [name, md] of Object.entries(files)) writeFileSync(join(dataRoot, 'reports', name), md);
}

test('shortlist keeps each unnumbered report on its own row', () => {
  withDataRoot((dataRoot) => {
    replaceReports(dataRoot, {
      'acme.md': payReport('Acme', 'Skip', 'USD', 180000, 220000),
      'globex.md': payReport('Globex', 'Apply', 'USD', 230000, 250000),
    });
    assert.equal(run(dataRoot, 'build-features.mjs', []).status, 0);
    const out = JSON.parse(run(dataRoot, 'shortlist.mjs', ['--json', '--min', '0']).stdout);
    assert.deepEqual(out.rows.map((r) => r.company), ['Globex']);
    const all = JSON.parse(run(dataRoot, 'shortlist.mjs', ['--json', '--min', '0', '--include-skipped']).stdout);
    const acme = all.rows.find((r) => r.company === 'Acme');
    assert.match(acme.advertised_comp, /180000/);
  });
});

test('shortlist breaks a fit tie on pay converted under the active fx_rates', () => {
  withDataRoot((dataRoot) => {
    const profile = join(dataRoot, 'config', 'profile.yml');
    const base = readFileSync(profile, 'utf-8');
    writeFileSync(profile, base.replace('compensation:\n', 'compensation:\n  fx_rates:\n    GBP: 1.28\n'));
    replaceReports(dataRoot, {
      '001-acme.md': payReport('Acme', 'Apply', 'USD', 160000, 160000),
      '002-globex.md': payReport('Globex', 'Apply', 'GBP', 110000, 120000),
    });
    assert.equal(run(dataRoot, 'build-features.mjs', []).status, 0);
    writeFileSync(profile, base.replace('compensation:\n', 'compensation:\n  fx_rates:\n    GBP: 1.5\n'));
    const out = JSON.parse(run(dataRoot, 'shortlist.mjs', ['--json', '--min', '0', '--top', '1']).stdout);
    assert.equal(out.rows[0].company, 'Globex');
    assert.equal(out.rows[0].comp_mid, 172500);
    const rescored = JSON.parse(run(dataRoot, 'rescore.mjs', ['--json']).stdout);
    assert.equal((rescored.rows ?? rescored).find((r) => r.company === 'Globex').comp_mid, 172500);
  });
});

test('scoreRow: reasons sort by their delta, not by a number inside the label', () => {
  const base = buildRow('/x/reports/023.md', UNPOSTED, { profile: PROFILE, rules: resolveRules(undefined) });
  const row = { ...base, company: 'Acme Labs' };
  const rules = resolveRules({ rules: { preferred_employer: 'acme', company_type: [{ type: 'web3.0', match: 'acme' }] } });
  const weights = resolveWeights({ company_type: { 'web3.0': 0.1 }, preferred_employer: 0.5 });
  const { reasons } = scoreRow(row, weights, rules);
  const [first, second] = [reasons.indexOf('preferred employer +0.5'), reasons.indexOf('web3.0 +0.1')];
  assert.ok(first >= 0 && second > first, reasons.join('; '));
});

test('the converted midpoint comes from the converted bounds', () => {
  const row = { pay_source: 'posted range in the JD', pay_currency: 'USD', pay_min: 80000, pay_max: 80001, pay_mid: 80001 };
  assert.equal(compMidpoint(row, { currency: 'KRW', fxRates: { USD: 1400 } }), 112000700);
});

test('rescore --json keeps the posted bounds and currency', () => {
  withDataRoot((dataRoot) => {
    replaceReports(dataRoot, {
      '001-acme.md': payReport('Acme', 'Apply', 'USD', 150000, 180000),
      '002-globex.md': payReport('Globex', 'Apply', 'GBP', 110000, 110000),
    });
    assert.equal(run(dataRoot, 'build-features.mjs', []).status, 0);
    const out = JSON.parse(run(dataRoot, 'rescore.mjs', ['--json']).stdout);
    const rows = out.rows ?? out;
    const bounds = (company) => {
      const r = rows.find((row) => row.company === company);
      return [r.pay_min, r.pay_max, r.pay_currency];
    };
    assert.deepEqual(bounds('Acme'), [150000, 180000, 'USD']);
    assert.deepEqual(bounds('Globex'), [110000, 110000, 'GBP']);
    assert.notDeepEqual(bounds('Acme'), bounds('Globex'));
  });
});

const fixtureRow = (lines) => buildRow('001-x.md', report(['company: Contoso', 'score: 4.0', ...lines]), { profile: { currency: 'USD', fxRates: {} }, rules: resolveRules({}) });

test('people-management evidence keeps a Lead Engineer out of ic', () => {
  assert.equal(fixtureRow(['role: Lead Engineer', 'hard_stops:', '  - Requires people management of six direct reports']).ic_vs_mgmt, 'mixed');
  assert.equal(fixtureRow(['role: Lead Engineer']).ic_vs_mgmt, 'ic');
});

test('posted pay with no currency has no comparable comp_* figure', () => {
  const row = fixtureRow(['role: Engineer', 'advertised_comp: "115000-130000 per year"', 'comp_min: 115000', 'comp_max: 130000', 'comp_period: year', 'comp_type: base', 'comp_source: jd_stated']);
  assert.deepEqual([row.comp_low, row.comp_high, row.comp_mid], [null, null, null]);
  assert.deepEqual([row.pay_min, row.pay_max], [115000, 130000]);
});

test('a floor-only or up-to posting states one bound and no midpoint', () => {
  const lines = (text, k) => ['role: Engineer', `advertised_comp: "${text}"`, `${k}: 100000`, 'comp_currency: USD', 'comp_period: year', 'comp_type: base', 'comp_source: jd_stated'];
  const from = fixtureRow(lines('From USD 100,000 per year', 'comp_min'));
  assert.deepEqual([from.comp_low, from.comp_high, from.comp_mid], [100000, null, null]);
  const upTo = fixtureRow(lines('Up to USD 100,000 per year', 'comp_max'));
  assert.deepEqual([upTo.comp_low, upTo.comp_high, upTo.comp_mid], [null, 100000, null]);
});
