// tests/scoring-profile.test.mjs — build-features, rescore and shortlist read
// their weights and rules from config/profile.yml `scoring:`.
// The code itself favours no employer, role family or pay figure.
//
// Run:  node --test tests/scoring-profile.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { companyTypeOf, readScoringRules, resolveRules, resolveWeights } from '../lib/scoring-profile.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test('with no scoring block only posted pay carries a weight, and unposted pay is neutral', () => {
  const w = resolveWeights(undefined);
  for (const group of ['archetype', 'seniority', 'companyType', 'icVsMgmt']) {
    assert.ok(Object.values(w[group]).every((v) => v === 0), group);
  }
  assert.equal(w.preferred_employer, 0);
  assert.equal(w.docked_role, 0);
  assert.equal(w.apply_bar, 4);
  assert.deepEqual(w.comp, { aboveTarget: 0.2, meetsFloor: 0, belowFloor: -0.5, unknown: 0, noTarget: 0 });
  assert.equal(resolveWeights({ comp: { unknown: -0.2 } }).comp.unknown, -0.2);
  const rules = resolveRules(undefined);
  assert.equal(companyTypeOf('Any Bank', rules), 'other');
  assert.equal(rules.preferred_employer.test('Any Bank'), false);
});

test('overrides apply; non-numeric and unknown keys are ignored', () => {
  const w = resolveWeights({
    apply_bar: 3, company_type: { agency: 1.5, startup: 'x' }, archetype: { bogus: 9 },
    seniority: { senior_or_lead: 0.9 }, ic_vs_mgmt: { ic_technical: 0.1 },
  });
  assert.equal(w.apply_bar, 3);
  assert.deepEqual(w.companyType, { agency: 1.5 });
  assert.equal('bogus' in w.archetype, false);
  assert.equal(w.seniority.seniorOrLead, 0.9);
  assert.equal(w.icVsMgmt.icTechnical, 0.1);
  assert.equal(w.base_start, 2.5);
});

test('company_type rules: the first match wins, and a bad pattern is an error', () => {
  const rules = resolveRules({ rules: { company_type: [{ type: 'agency', match: 'staff' }, { type: 'startup', match: 'acme' }] } });
  assert.equal(companyTypeOf('ACME Staffing', rules), 'agency');
  assert.equal(companyTypeOf('Acme', rules), 'startup');
  assert.throws(() => resolveRules({ rules: { docked_role: '(' } }), /scoring\.rules\.docked_role/);
});

function runWith(profileYaml, script, args, features) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-scoring-'));
  try {
    mkdirSync(join(dataRoot, 'config'), { recursive: true });
    mkdirSync(join(dataRoot, 'data'), { recursive: true });
    mkdirSync(join(dataRoot, 'modes'), { recursive: true });
    writeFileSync(join(dataRoot, 'config', 'profile.yml'), profileYaml);
    if (features) writeFileSync(join(dataRoot, 'data', 'features.json'), JSON.stringify(features));
    const r = spawnSync(process.execPath, [join(ROOT, script), ...args], {
      cwd: dataRoot, encoding: 'utf-8', timeout: 60_000,
      env: { ...process.env, CAREER_OPS_DATA_DIR: dataRoot, CAREER_OPS_ROOT: '', CAREER_OPS_PROFILE: '' },
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
}

const FEATURES = [{
  report_num: 1, company: 'Acme Labs', role: 'Lead Platform Engineer', archetype: 'Platform',
  company_type: 'startup', preferred_employer: true, ic_vs_mgmt: 'ic', comp_mid: 200000, comp_high: 220000, existing_score: 3,
}];

const SCORING = `scoring:
  base_start: 1.0
  apply_bar: 3.0
  preferred_employer: 0.4
  docked_role: -0.2
  archetype: { strong: 1.0 }
  seniority: { senior_or_lead: 0.3 }
  company_type: { startup: 0.1 }
  ic_vs_mgmt: { ic_technical: 0.3 }
  rules:
    archetype_target: Platform
    senior_title: '\\bLead\\b'
    ic_technical_title: Engineer
    preferred_employer: acme
    company_type:
      - { type: startup, match: acme }
`;

test('rescore: neutral without a scoring block, scored by the profile with one', () => {
  const neutral = runWith('name: x\n', 'rescore.mjs', ['--json'], FEATURES);
  assert.equal(neutral[0].new_score, 2.5);
  const own = runWith(SCORING, 'rescore.mjs', ['--json'], FEATURES);
  // 1.0 + 1.0 + 0.3 + 0.1 + 0.4 + 0.3 = 3.1
  assert.equal(own[0].new_score, 3.1);
  assert.equal(own[0].decision, 'PURSUE');
  const docked = runWith(`${SCORING}    docked_role: platform\n`, 'rescore.mjs', ['--json'], FEATURES);
  assert.equal(docked[0].new_score, 2.9);
});

test('rescore: an excluded role scores 0 by company and role or archetype', () => {
  const zero = runWith(`${SCORING}    excluded_role:\n      - { company: acme, role: nothing, archetype: ^platform }\n`, 'rescore.mjs', ['--json'], FEATURES);
  assert.equal(zero[0].new_score, 0);
  assert.equal(zero[0].decision, 'SKIP');
  const other = runWith(`${SCORING}    excluded_role:\n      - { company: other, role: lead }\n`, 'rescore.mjs', ['--json'], FEATURES);
  assert.equal(other[0].new_score, 3.1);
});

test('shortlist: --min defaults to scoring.apply_bar', () => {
  const rows = [{ ...FEATURES[0], comp_mid: null, comp_high: null }];
  const base = runWith('name: x\n', 'shortlist.mjs', ['--json'], rows);
  assert.equal(base.minFit, 4);
  const over = runWith('scoring:\n  apply_bar: 4.5\n', 'shortlist.mjs', ['--json'], rows);
  assert.equal(over.minFit, 4.5);
});

test('shortlist ignores a CAREER_OPS_PROFILE exported in the developer shell', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-profile-env-'));
  const prev = process.env.CAREER_OPS_PROFILE;
  try {
    writeFileSync(join(dir, 'other.yml'), 'scoring:\n  apply_bar: 4.5\n');
    process.env.CAREER_OPS_PROFILE = join(dir, 'other.yml');
    const out = runWith('scoring:\n  apply_bar: 4\n', 'shortlist.mjs', ['--json'], [{ ...FEATURES[0], comp_mid: null, comp_high: null }]);
    assert.equal(out.minFit, 4);
  } finally {
    if (prev === undefined) delete process.env.CAREER_OPS_PROFILE; else process.env.CAREER_OPS_PROFILE = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('saved companies in portals.yml count as preferred employers, beside the profile rule', () => {
  const root = mkdtempSync(join(tmpdir(), 'co-scoring-tracked-'));
  const saved = process.env.CAREER_OPS_PORTALS;
  delete process.env.CAREER_OPS_PORTALS;
  try {
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'config', 'profile.yml'), 'scoring:\n  prefer_tracked_companies: true\n  rules:\n    preferred_employer: Globex\n');
    writeFileSync(join(root, 'portals.yml'), [
      'tracked_companies:',
      '  - name: Acme Labs',
      '    careers_url: https://jobs.example.test/acme',
      '  - name: Initech',
      '    enabled: false',
      '',
    ].join('\n'));
    const rules = readScoringRules(root);
    assert.equal(rules.preferred_employer.test('Acme Labs'), true);
    assert.equal(rules.preferred_employer.test('  acme   labs '), true);
    assert.equal(rules.preferred_employer.test('Globex Corp'), true);
    // Matched the way the tracker matches names: accents and punctuation aside.
    assert.equal(rules.preferred_employer.test('Ácme-Labs'), true);
    // Inverse case: a disabled saved company is rejected.
    assert.equal(rules.preferred_employer.test('Initech'), false);
    assert.equal(rules.preferred_employer.test('Umbrella'), false);
    assert.equal(rules.preferred_employer.test(''), false);
  } finally {
    if (saved === undefined) delete process.env.CAREER_OPS_PORTALS;
    else process.env.CAREER_OPS_PORTALS = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test('with no portals.yml the preferred employer rule is the profile rule alone', () => {
  const root = mkdtempSync(join(tmpdir(), 'co-scoring-no-portals-'));
  const saved = process.env.CAREER_OPS_PORTALS;
  delete process.env.CAREER_OPS_PORTALS;
  try {
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'config', 'profile.yml'), 'scoring:\n  prefer_tracked_companies: true\n  rules:\n    preferred_employer: Globex\n');
    const rules = readScoringRules(root);
    assert.equal(rules.preferred_employer.test('Globex'), true);
    assert.equal(rules.preferred_employer.test('Acme Labs'), false);
  } finally {
    if (saved !== undefined) process.env.CAREER_OPS_PORTALS = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test('readScoringRules with no root reads portals.yml from the data root', () => {
  const root = mkdtempSync(join(tmpdir(), 'co-scoring-default-root-'));
  try {
    writeFileSync(join(root, 'portals.yml'), 'tracked_companies:\n  - name: Acme Labs\n');
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'config', 'profile.yml'), 'scoring:\n  prefer_tracked_companies: true\n');
    const url = new URL('../lib/scoring-profile.mjs', import.meta.url).href;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e',
      `const { readScoringRules } = await import(${JSON.stringify(url)}); process.stdout.write(String(readScoringRules().preferred_employer.test('Acme Labs')));`], {
      encoding: 'utf-8', timeout: 60_000,
      env: { ...process.env, CAREER_OPS_DATA_DIR: root, CAREER_OPS_ROOT: '', CAREER_OPS_PROFILE: '', CAREER_OPS_PORTALS: '' },
    });
    assert.equal(r.stdout, 'true', r.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('saved companies are not preferred until scoring.prefer_tracked_companies is true', () => {
  const root = mkdtempSync(join(tmpdir(), 'co-scoring-optin-'));
  const saved = process.env.CAREER_OPS_PORTALS;
  delete process.env.CAREER_OPS_PORTALS;
  try {
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'config', 'profile.yml'), 'name: x\n');
    writeFileSync(join(root, 'portals.yml'), 'tracked_companies:\n  - name: Acme Labs\n');
    assert.equal(readScoringRules(root).preferred_employer.test('Acme Labs'), false);
  } finally {
    if (saved !== undefined) process.env.CAREER_OPS_PORTALS = saved;
    rmSync(root, { recursive: true, force: true });
  }
});
