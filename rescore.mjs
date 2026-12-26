#!/usr/bin/env node
// rescore.mjs — deterministic, LLM-free decision-tree re-scorer.
//
// Reads data/features.json (produced by build-features.mjs) and computes a fresh
// fit score for each role with a transparent decision tree. The tree is code;
// every weight and rule it applies is the user's, from config/profile.yml
// `scoring:` (lib/scoring-profile.mjs).
//
// No network, no LLM. Deterministic: same features -> same score.
//
// Usage:
//   node rescore.mjs --summary [--top N]   # ranked table (new score, delta, company, role, top reason)
//   node rescore.mjs --json    [--top N]   # structured JSON
//   node rescore.mjs           [--top N]   # same as --summary

import fs from 'node:fs';
import path from 'node:path';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { fxRate, readProfileTarget } from './lib/comp-fields.mjs';
import { clearsFloor } from './lib/pay-record.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { flagValue, hasFlag } from './lib/cli-flags.mjs';
import { companyTypeOf, readScoringRules, readScoringWeights } from './lib/scoring-profile.mjs';

// features.json is USER-layer derived data (data/*): resolve at the DATA root
// (== code root when CAREER_OPS_DATA_DIR is unset, so unchanged single-user).
const FEATURES_PATH = path.join(getCareerOpsRoot(), 'data', 'features.json');

let weightsCache = null;
function loadWeights() {
  if (!weightsCache) weightsCache = readScoringWeights();
  return weightsCache;
}

let rulesCache = null;
function loadRules() {
  if (!rulesCache) rulesCache = readScoringRules();
  return rulesCache;
}

// ---------------------------------------------------------------------------
// Classifiers
// ---------------------------------------------------------------------------

function classifyArchetype(archetype, rules) {
  const a = archetype || '';
  if (rules.archetype_excluded.test(a)) return 'excluded';
  if (rules.archetype_target.test(a)) {
    return rules.archetype_weak.test(a) ? 'qualified' : 'strong';
  }
  return 'none';
}

function classifySeniority(row, rules) {
  const title = row.role || '';
  const discard = (row.discard_reasons || []).join(' ');
  const hardStops = (row.hard_stops || []).join(' \n ');
  if (/seniority_mismatch|downlevel/i.test(discard) || rules.below_floor_signal.test(hardStops)) return 'belowFloorGrind';
  if (rules.senior_title.test(title)) return 'seniorOrLead';
  if (rules.below_floor_title.test(title)) return 'belowFloorGrind';
  return 'unknown';
}

let profileCache = null;
function loadProfile() {
  if (!profileCache) profileCache = readProfileTarget();
  return profileCache;
}

/** Midpoint the "above target" bucket asks for: middle of the target range, else floor x 1.2. */
export function compTargetLine(profile) {
  if (profile?.targetMin != null && profile?.targetMax != null && profile.targetMax >= profile.targetMin) {
    return (profile.targetMin + profile.targetMax) / 2;
  }
  return profile?.floor != null ? profile.floor * 1.2 : null;
}

// clearsFloor() reads the pay_usd_* bounds against the floor. The floor is in
// the profile currency, so those bounds carry the posted pay in that currency
// (the profile's fx_rates first, as normalizeSalary does).
function payInProfileCurrency(row, profile) {
  const cur = row.pay_currency;
  const home = profile.currency || 'USD';
  const rate = !cur ? null : cur === home ? 1 : (profile.fxRates?.[cur] ?? fxRate(cur, home));
  const conv = (n) => (n == null || rate == null ? null : Math.round(n * rate));
  return { ...row, pay_usd_min: conv(row.pay_min), pay_usd_max: conv(row.pay_max), pay_usd_mid: row.pay_min == null || row.pay_max == null ? conv(row.pay_mid) : conv((row.pay_min + row.pay_max) / 2) };
}

/** Posted midpoint under the active profile's conversion; else the stored comp_mid. */
export function compMidpoint(row, profile = loadProfile()) {
  return row.pay_source ? payInProfileCurrency(row, profile).pay_usd_mid : (row.comp_mid ?? null);
}

// Comp bucket vs the profile floor. Uses band reach: only dock when
// the top of band cannot reach the floor; reward only when the midpoint
// reaches the target line. comp_* here is already annual, in the profile
// currency (build-features.mjs normalises it).
export function classifyComp(row, profile = loadProfile()) {
  if (profile?.floor == null) return 'noTarget';
  // Posted pay is judged on its top (pay_max), anything else on pay_mid (lib/pay-record.mjs).
  // The stored comp_* may be null when the profile had no fx rate at build time, so the
  // posted record is converted first and comp_* only serves the fallback.
  const posted = row.pay_source ? payInProfileCurrency(row, profile) : null;
  if (!posted && (row.comp_mid == null || row.comp_high == null)) return 'unknown';
  const clears = posted ? clearsFloor(posted, profile.floor) : row.comp_high >= profile.floor;
  if (clears === null) return 'unknown';
  if (clears === false) return 'belowFloor';
  const line = compTargetLine(profile);
  const mid = posted ? posted.pay_usd_mid : row.comp_mid;
  if (line != null && mid != null && mid >= line) return 'aboveTarget';
  return 'meetsFloor';
}

/**
 * Score delta for a comp bucket. Only posted pay reaches a bucket other than
 * unknown/noTarget: an estimate is no pay value (lib/comp-fields.mjs), so it
 * scores as unknown.
 */
export function compDeltaFor(bucket, row, WEIGHTS = loadWeights()) {
  if (row?.comp_source === 'estimate') return WEIGHTS.comp.unknown;
  return WEIGHTS.comp[bucket];
}

// IC-technical bonus only for the user's technical-IC titles.
function classifyIcMgmt(row, rules) {
  const icm = row.ic_vs_mgmt;
  if (icm === 'management') return 'management';
  if (icm === 'ic' && rules.ic_technical_title.test(row.role || '')) return 'icTechnical';
  if (icm === 'ic') return 'ic';
  if (icm === 'mixed') return 'mixed';
  return 'unknown';
}

function isExcludedRole(row, rules) {
  return rules.excludedRole.some((x) => x.company.test(row.company || '')
    && (x.role.test(row.role || '') || x.archetype.test(row.archetype || '')));
}

// ---------------------------------------------------------------------------
// Scorer
// ---------------------------------------------------------------------------

export function scoreRow(row, WEIGHTS = loadWeights(), rules = loadRules()) {
  const reasons = [];

  // Hard override.
  if (isExcludedRole(row, rules)) {
    return {
      ...row,
      new_score: 0.0,
      decision: 'SKIP',
      delta: row.existing_score != null ? +(0.0 - row.existing_score).toFixed(1) : null,
      reasons: ['excluded role (scoring.rules.excluded_role) -> hard 0'],
    };
  }

  let score = WEIGHTS.base_start;

  // Base: archetype fit.
  const arch = classifyArchetype(row.archetype, rules);
  const archDelta = WEIGHTS.archetype[arch];
  score += archDelta;
  if (archDelta !== 0) reasons.push(`archetype ${arch} ${fmt(archDelta)}`);

  // Base: seniority floor.
  const sen = classifySeniority(row, rules);
  const senDelta = WEIGHTS.seniority[sen];
  score += senDelta;
  if (senDelta !== 0) reasons.push(`seniority ${sen} ${fmt(senDelta)}`);

  // Comp fit.
  const compBucket = classifyComp(row);
  const compDelta = compDeltaFor(compBucket, row, WEIGHTS);
  score += compDelta;
  if (compDelta !== 0) reasons.push(`comp ${compBucket} ${fmt(compDelta)}`);

  // Company type.
  const companyType = companyTypeOf(row.company, rules);
  const ctDelta = WEIGHTS.companyType[companyType] ?? 0;
  score += ctDelta;
  if (ctDelta !== 0) reasons.push(`${companyType} ${fmt(ctDelta)}`);

  const preferredEmployer = rules.preferred_employer.test(row.company || '');
  if (preferredEmployer) {
    score += WEIGHTS.preferred_employer;
    reasons.push(`preferred employer ${fmt(WEIGHTS.preferred_employer)}`);
  }

  // People-mgmt vs IC-technical.
  const icm = classifyIcMgmt(row, rules);
  const icmDelta = WEIGHTS.icVsMgmt[icm] ?? 0;
  score += icmDelta;
  if (icmDelta !== 0) reasons.push(`${icm} ${fmt(icmDelta)}`);

  if (rules.docked_role.test(row.role || '')) {
    score += WEIGHTS.docked_role;
    reasons.push(`docked role ${fmt(WEIGHTS.docked_role)}`);
  }

  // Clamp + round.
  score = Math.max(0, Math.min(5, score));
  const new_score = +score.toFixed(1);

  // Sort reasons by absolute magnitude so the "top reason" is the largest mover.
  // The delta is the last signed number: a label such as "web3.0" carries digits of its own.
  const size = (reason) => Math.abs(parseFloat(reason.match(/[+-]\d+\.\d+/g)?.at(-1) ?? 0));
  reasons.sort((a, b) => size(b) - size(a));

  return {
    ...row,
    company_type: companyType,
    preferred_employer: preferredEmployer,
    new_score,
    decision: new_score >= WEIGHTS.apply_bar ? 'PURSUE' : 'SKIP',
    delta: row.existing_score != null ? +(new_score - row.existing_score).toFixed(1) : null,
    reasons,
  };
}

function fmt(n) {
  return (n >= 0 ? '+' : '') + n.toFixed(1);
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

/** Score every feature row, best first (new score, then the larger gain over the report's score). */
export function rescoreAll(features, weights = loadWeights(), rules = loadRules()) {
  return features
    .map((r) => scoreRow(r, weights, rules))
    .sort((a, b) => b.new_score - a.new_score || (b.delta ?? 0) - (a.delta ?? 0));
}

export function loadFeatures() {
  if (!fs.existsSync(FEATURES_PATH)) {
    console.error(`Missing ${FEATURES_PATH}. Run: node build-features.mjs`);
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(FEATURES_PATH, 'utf8'));
}

function printSummary(rows) {
  const header = [
    'new'.padStart(4),
    'Δexist'.padStart(6),
    'dec'.padEnd(7),
    '#'.padStart(4),
    'company'.padEnd(24),
    'role'.slice(0, 34).padEnd(34),
    'top reason',
  ].join('  ');
  console.log(header);
  console.log('-'.repeat(header.length));
  for (const r of rows) {
    console.log([
      r.new_score.toFixed(1).padStart(4),
      (r.delta == null ? ' - ' : fmt(r.delta)).padStart(6),
      r.decision.padEnd(7),
      String(r.report_num ?? '?').padStart(4),
      String(r.company ?? '?').slice(0, 24).padEnd(24),
      String(r.role ?? '?').slice(0, 34).padEnd(34),
      r.reasons[0] || '',
    ].join('  '));
  }
}

function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const topRaw = flagValue(args, '--top');
  let topN = null;
  if (hasFlag(args, '--top')) {
    topN = Number(topRaw);
    if (topRaw === undefined || !Number.isInteger(topN) || topN <= 0) {
      console.error(`--top value "${topRaw ?? ''}" is not a valid positive integer`);
      process.exit(1);
    }
  }

  let scored = rescoreAll(loadFeatures());
  if (topN) scored = scored.slice(0, topN);

  if (asJson) {
    const out = scored.map((r) => ({
      report_num: r.report_num,
      company: r.company,
      role: r.role,
      company_type: r.company_type,
      preferred_employer: r.preferred_employer,
      ic_vs_mgmt: r.ic_vs_mgmt,
      comp_mid: compMidpoint(r),
      pay_min: r.pay_min ?? null,
      pay_max: r.pay_max ?? null,
      pay_currency: r.pay_currency || null,
      existing_score: r.existing_score,
      new_score: r.new_score,
      delta: r.delta,
      decision: r.decision,
      reasons: r.reasons,
    }));
    console.log(JSON.stringify(out, null, 2));
  } else {
    printSummary(scored);
  }
}

if (isMainModule(import.meta.url)) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Usage:\n  node rescore.mjs --summary [--top N]   # ranked table\n  node rescore.mjs --json    [--top N]   # structured JSON\n  node rescore.mjs           [--top N]   # same as --summary');
  } else {
    main();
  }
}
