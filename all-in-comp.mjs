#!/usr/bin/env node
/**
 * all-in-comp.mjs — all-in compensation for one role, compared with the
 * current package.
 *
 * Cash pay alone understates a package: an employer 401k match, a health
 * contribution, PTO, equity and the commute all move the real number. This
 * sums them so two offers, or an offer and the current job, compare on the
 * same basis. No model call; every input is a flag or a profile figure.
 *
 * Formula:
 *   cashTC        = base + bonus$             (bonus$ = base * bonus%)
 *   allIn         = cashTC + match$ + health + ptoValue + equity - commuteAnnual
 *   match$        = base * match%
 *   ptoValue      = (ptoDays / 260) * cashTC
 *   commuteAnnual = commuteMonthly * 12       (--commute-days is context only)
 *
 * The current package is config/profile.yml `compensation.current`. With no
 * `base` there, the role is reported with no comparison. A component nobody
 * gave is left out of the sum and listed in `notGiven`; it is never filled
 * with an assumed value.
 *
 * `delta` is the difference between the two sums as given, so a component one
 * side lacks counts as if that side paid nothing. `likeForLike` compares only
 * what both packages state. The verdict is given when the two agree; otherwise
 * it names the missing figures it depends on.
 *
 * Run: node all-in-comp.mjs --base 190000 --bonus 15 --match 4 --health 12000 --pto 15 --summary
 *      node all-in-comp.mjs --range '$168,000 - $210,000' --json
 */

import { readFileSync } from 'node:fs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { loadYaml } from './lib/yaml-document.mjs';
import { parseAmount } from './providers/_salary-text.mjs';
import { getProfilePath } from './path-resolver.mjs';

const USAGE = `Usage: node all-in-comp.mjs [options]

  --base <dollars>            Base salary. If omitted, the --range midpoint is used.
  --bonus <percent>           Target bonus % of base. Left out when not given.
  --match <percent>           401k match % of base. Left out when not given.
  --health <dollars>          Annual employer health contribution. Left out when not given.
  --pto <days>                PTO days per year. Left out when not given.
  --commute-days <n>          Office days per week (context only, not in the sum).
  --commute-monthly <dollars> Monthly commute cost. Left out when not given.
  --equity <dollars>          Annualized equity value. Left out when not given.
  --range '$low - $high'      Posted range; its midpoint is the base when --base is absent.
  --json                      Structured JSON output (default).
  --summary                   Human-readable breakdown.
  --self-test                 Run internal assertions and exit.

The current package comes from config/profile.yml:

  compensation:
    current:
      base: 150000
      bonus_pct: 10
      match_pct: 4
      pto_days: 20
      commute_days: 2
    match_baseline_pct: 4     # optional; defaults to current.match_pct
`;

const VALUE_FLAGS = ['--base', '--bonus', '--match', '--health', '--pto', '--commute-days',
  '--commute-monthly', '--equity', '--range'];
const KNOWN_FLAGS = [...VALUE_FLAGS, '--json', '--summary', '--self-test', '--help', '-h'];

function fail(msg) {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

function parseDollarFlag(args, flag) {
  const raw = flagValue(args, flag);
  if (raw === undefined) return { value: undefined, provided: false };
  const parsed = parseAmount(raw);
  if (parsed === null) fail(`${flag} value "${raw}" is not a valid dollar amount`);
  return { value: parsed.mid, provided: true };
}

function parseNumberFlag(args, flag) {
  const raw = flagValue(args, flag);
  if (raw === undefined) return { value: undefined, provided: false };
  const n = Number(raw);
  if (!Number.isFinite(n)) fail(`${flag} value "${raw}" is not a valid number`);
  return { value: n, provided: true };
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const absent = (v) => v == null || (typeof v === 'string' && v.trim() === '');
const CURRENT_KEYS = { base: 'base', bonus_pct: 'bonusPct', match_pct: 'matchPct', pto_days: 'ptoDays', commute_days: 'commuteDays' };
const PERCENT_KEYS = new Set(['bonus_pct', 'match_pct', 'match_baseline_pct']);

// parseAmount reads some text holding two figures as one amount: a range with
// equal ends ("$140K-$140K"), a figure before a bullet it cuts away
// ("$140K • $20K"), a monthly salary times months ("月薪 10k·12薪"). A base
// must be one figure, with only a label, currency or "per year" around it.
// The separators are the ones parseAmount groups by, and digits are counted
// after NFKC, the form its Chinese reader normalizes full-width digits to.
// NFKC also turns a full-width comma or space into one a figure groups by,
// so a month count ("10000，12薪") is checked for on its own.
const FIGURE_RE = /\d(?:[.,'’ʼ \u00a0\u2009\u202f]?\d)*/g;
const oneFigure = (text) => {
  const t = text.normalize('NFKC');
  return !t.includes('•') && !/\d\s*薪/.test(t) && (t.match(FIGURE_RE) || []).length === 1;
};

// A profile figure may be written the way the neighbouring compensation
// fields are ("$140,000", "10%"). A value that is present but still does not
// read as one number throws: treating it as missing would compare against a
// package the user never described.
function profileFigure(value, key) {
  if (absent(value)) return null;
  let n = NaN;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && key === 'base') {
    // A plain number ("140000.000") keeps its JavaScript reading; only a
    // formatted one goes to parseAmount, which would read ".000" as grouping.
    n = Number(value);
    const amount = Number.isFinite(n) || !oneFigure(value) ? null : parseAmount(value);
    if (amount && amount.min === amount.max) n = amount.mid;
  } else if (typeof value === 'string') {
    const text = value.trim();
    const figure = PERCENT_KEYS.has(key) && text.endsWith('%') ? text.slice(0, -1).trim() : text;
    if (figure !== '') n = Number(figure);
  }
  if (!Number.isFinite(n)) {
    const field = key in CURRENT_KEYS ? `compensation.current.${key}` : `compensation.${key}`;
    throw new Error(`config/profile.yml ${field} value ${JSON.stringify(value)} is not a single ${key === 'base' ? 'annual amount' : 'number'}`);
  }
  return n;
}

/** `compensation.current` and `match_baseline_pct`; a figure nobody gave is null. */
export function resolvePackageConstants(compensation) {
  const c = isObj(compensation) ? compensation : {};
  const cur = isObj(c.current) ? c.current : {};
  const current = Object.fromEntries(Object.entries(CURRENT_KEYS).map(([k, key]) => [key, profileFigure(cur[k], k)]));
  const baseline = profileFigure(c.match_baseline_pct, 'match_baseline_pct');
  return { current, matchBaselinePct: baseline ?? current.matchPct };
}

// Only a missing profile means "no current package". A malformed one throws:
// reporting no comparison would hide the user's typo.
export function readPackageConstants(root) {
  let text;
  try {
    text = readFileSync(getProfilePath(root), 'utf-8');
  } catch (err) {
    if (err.code === 'ENOENT') return resolvePackageConstants(null);
    throw err;
  }
  const doc = loadYaml(text);
  return resolvePackageConstants(isObj(doc) ? doc.compensation : null);
}

/** The current package as computeAllIn() input, or null when the profile has no base. */
export function currentPackage({ current }) {
  if (current.base == null) return null;
  const label = { bonusPct: 'bonus', matchPct: '401k match', ptoDays: 'PTO' };
  return {
    base: current.base,
    bonusPct: current.bonusPct ?? 0,
    matchPct: current.matchPct ?? 0,
    ptoDays: current.ptoDays ?? 0,
    commuteDays: current.commuteDays,
    health: 0, commuteMonthly: 0, equity: 0,
    given: Object.keys(label).filter((k) => current[k] != null),
    source: 'config/profile.yml compensation.current',
    notGiven: [
      ...Object.keys(label).filter((k) => current[k] == null).map((k) => `${label[k]}: not in profile data, left out`),
      'health: not in profile data, left out', 'commute cost: not in profile data, left out',
      'equity: not in profile data, left out',
    ],
  };
}

export function computeAllIn({ base, bonusPct, matchPct, health, ptoDays, commuteMonthly = 0, equity = 0 }) {
  const bonusAmount = base * (bonusPct / 100);
  const cashTC = base + bonusAmount;
  const matchAmount = base * (matchPct / 100);
  const ptoValue = (ptoDays / 260) * cashTC;
  const commuteAnnual = commuteMonthly * 12;
  const allIn = cashTC + matchAmount + health + ptoValue + equity - commuteAnnual;
  return {
    base, bonusPct, bonusAmount, cashTC, matchPct, matchAmount, health,
    ptoDays, ptoValue, equity, commuteMonthly, commuteAnnual, allIn,
  };
}

export function matchGap(matchPct, base, baselinePct) {
  if (matchPct == null || baselinePct == null || matchPct >= baselinePct) return null;
  return { baselinePct, roleMatchPct: matchPct, annualGap: ((baselinePct - matchPct) / 100) * base };
}

const COMPONENT_LABELS = {
  bonusPct: 'bonus', matchPct: '401k match', health: 'health', ptoDays: 'PTO',
  commuteMonthly: 'commute cost', equity: 'equity',
};

/**
 * Both packages on the same basis: a component only one side states is taken
 * out of both and named in `notCompared`. The profile has no field for health,
 * equity or commute cost, so counting them for the role alone made the same
 * job look like a raise.
 */
export function compareLikeForLike(role, current) {
  const keys = Object.keys(COMPONENT_LABELS);
  const shared = keys.filter((k) => role.given.includes(k) && current.given.includes(k));
  const onlyShared = (pkg) => computeAllIn({
    base: pkg.base, ...Object.fromEntries(keys.map((k) => [k, shared.includes(k) ? pkg[k] : 0])),
  });
  const roleAllIn = onlyShared(role).allIn;
  const currentAllIn = onlyShared(current).allIn;
  const dollars = roleAllIn - currentAllIn;
  return {
    role: roleAllIn,
    current: currentAllIn,
    dollars,
    percent: currentAllIn > 0 ? (dollars / currentAllIn) * 100 : null,
    compared: ['base', ...shared.map((k) => COMPONENT_LABELS[k])],
    notCompared: keys
      .filter((k) => role.given.includes(k) !== current.given.includes(k))
      .map((k) => `${COMPONENT_LABELS[k]}: only given for the ${role.given.includes(k) ? 'role' : 'current package'}`),
  };
}

function verdictFor(deltaPct) {
  if (deltaPct >= 5) return 'clear raise once benefits are counted';
  if (deltaPct <= -5) return 'pay cut once benefits are counted';
  return 'roughly flat vs current package once benefits are counted';
}

/** One verdict only when both readings agree; else the figures it hangs on. */
function comparisonVerdict(deltaPct, likeForLike) {
  if (deltaPct == null || likeForLike.percent == null) return null;
  const verdict = verdictFor(deltaPct);
  if (verdict === verdictFor(likeForLike.percent)) return verdict;
  const missing = likeForLike.notCompared.map((c) => c.split(':')[0]).join(', ');
  return `unclear, it depends on what only one package states: ${missing}`;
}

function parseRoleArgs(args) {
  const notGiven = [];
  const rangeRaw = flagValue(args, '--range');
  let range = null;
  if (rangeRaw !== undefined) {
    range = parseAmount(rangeRaw);
    if (range === null) fail(`--range value "${rangeRaw}" could not be parsed`);
  }

  const baseFlag = parseDollarFlag(args, '--base');
  let base = baseFlag.value;
  if (!baseFlag.provided) {
    if (!range) fail('--base or --range is required');
    base = range.mid;
    notGiven.push(`base: not given, the --range midpoint $${Math.round(base).toLocaleString('en-US')} is used`);
  }

  const read = (parse, flag, label) => {
    const r = parse(args, flag);
    if (!r.provided) notGiven.push(`${label}: not given, left out`);
    return r;
  };
  const bonus = read(parseNumberFlag, '--bonus', 'bonus');
  const match = read(parseNumberFlag, '--match', '401k match');
  const health = read(parseDollarFlag, '--health', 'health');
  const pto = read(parseNumberFlag, '--pto', 'PTO');
  const commuteMonthly = read(parseDollarFlag, '--commute-monthly', 'commute cost');
  const equity = read(parseDollarFlag, '--equity', 'equity');
  const commuteDays = parseNumberFlag(args, '--commute-days');
  const flags = { bonusPct: bonus, matchPct: match, health, ptoDays: pto, commuteMonthly, equity };

  return {
    given: Object.keys(flags).filter((k) => flags[k].provided),
    base, bonusPct: bonus.value ?? 0, matchPct: match.value ?? 0,
    health: health.value ?? 0, ptoDays: pto.value ?? 0,
    commuteMonthly: commuteMonthly.value ?? 0, equity: equity.value ?? 0,
    commuteDays: commuteDays.value ?? null,
    matchGiven: match.provided,
    range, notGiven,
  };
}

export function buildResult(args, constants = readPackageConstants()) {
  const role = parseRoleArgs(args);
  const roleComp = computeAllIn(role);
  const current = currentPackage(constants);
  const currentComp = current && computeAllIn(current);
  const deltaDollars = current ? roleComp.allIn - currentComp.allIn : null;
  const deltaPct = current && currentComp.allIn > 0 ? (deltaDollars / currentComp.allIn) * 100 : null;
  const likeForLike = current && compareLikeForLike(role, current);

  return {
    components: { ...roleComp, commuteDays: role.commuteDays },
    allIn: roleComp.allIn,
    current: current && {
      components: { ...currentComp, commuteDays: current.commuteDays },
      allIn: currentComp.allIn,
      source: current.source,
      notGiven: current.notGiven,
    },
    delta: current && { dollars: deltaDollars, percent: deltaPct },
    likeForLike,
    verdict: current ? comparisonVerdict(deltaPct, likeForLike) : null,
    match401kGap: matchGap(role.matchGiven ? role.matchPct : null, role.base, constants.matchBaselinePct),
    notGiven: role.notGiven,
    range: role.range,
  };
}

const fmtUSD = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const fmtPct = (p) => `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`;

function printSummary(result) {
  const c = result.components;
  console.log('\nALL-IN COMPENSATION\n');
  if (result.range) {
    console.log(`  Posted range: ${fmtUSD(result.range.min)} - ${fmtUSD(result.range.max)} (midpoint ${fmtUSD(result.range.mid)})`);
  }
  console.log('  Role:');
  console.log(`      base                 ${fmtUSD(c.base)}`);
  console.log(`      bonus (${c.bonusPct}%)         ${fmtUSD(c.bonusAmount)}`);
  console.log(`      cash TC              ${fmtUSD(c.cashTC)}`);
  console.log(`      401k match (${c.matchPct}%)     ${fmtUSD(c.matchAmount)}`);
  console.log(`      health               ${fmtUSD(c.health)}`);
  console.log(`      PTO value (${c.ptoDays}d)      ${fmtUSD(c.ptoValue)}`);
  console.log(`      equity               ${fmtUSD(c.equity)}`);
  console.log(`      commute              -${fmtUSD(c.commuteAnnual)}${c.commuteDays !== null ? ` (${c.commuteDays}d/week)` : ''}`);
  console.log(`      ALL-IN               ${fmtUSD(c.allIn)}`);

  if (result.notGiven.length) {
    console.log('\n  Not given (left out of the sum):');
    for (const a of result.notGiven) console.log(`      - ${a}`);
  }

  if (!result.current) {
    console.log('\n  No current package: set compensation.current.base in config/profile.yml to compare.');
  } else {
    const cur = result.current.components;
    console.log(`\n  Current package (source: ${result.current.source}):`);
    console.log(`      base ${fmtUSD(cur.base)}, bonus ${cur.bonusPct}%, match ${cur.matchPct}%, PTO ${cur.ptoDays}d`);
    console.log(`      ALL-IN               ${fmtUSD(cur.allIn)}`);
    for (const a of result.current.notGiven) console.log(`      - ${a}`);
    console.log('\n  Comparison:');
    console.log(`      role all-in          ${fmtUSD(result.allIn)}`);
    console.log(`      current all-in       ${fmtUSD(result.current.allIn)}`);
    console.log(`      delta                ${fmtUSD(result.delta.dollars)} (${result.delta.percent == null ? 'percent unavailable' : fmtPct(result.delta.percent)})`);
    const same = result.likeForLike;
    if (same.notCompared.length) {
      console.log(`      like for like        ${fmtUSD(same.dollars)} (${same.percent == null ? 'percent unavailable' : fmtPct(same.percent)}), on ${same.compared.join(', ')}`);
      for (const a of same.notCompared) console.log(`      - not compared: ${a}`);
    }
    if (result.verdict) console.log(`      verdict: ${result.verdict}`);
  }

  if (result.match401kGap) {
    console.log(`\n  401k match ${result.match401kGap.roleMatchPct}% is below the ${result.match401kGap.baselinePct}% baseline:`);
    console.log(`      annual gap: ${fmtUSD(result.match401kGap.annualGap)}`);
  }
  console.log('');
}

function selfTest() {
  const assert = (cond, msg) => { if (!cond) throw new Error(`self-test failed: ${msg}`); };
  const r = computeAllIn({ base: 100000, bonusPct: 10, matchPct: 5, health: 10000, ptoDays: 26, commuteMonthly: 100, equity: 5000 });
  assert(r.bonusAmount === 10000, 'bonus $');
  assert(r.cashTC === 110000, 'cash TC');
  assert(r.matchAmount === 5000, '401k match $');
  assert(Math.abs(r.ptoValue - 11000) < 1e-6, 'PTO value');
  assert(r.commuteAnnual === 1200, 'commute annual');
  assert(Math.abs(r.allIn - (110000 + 5000 + 10000 + 11000 + 5000 - 1200)) < 1e-6, 'all-in total');
  const gap = matchGap(4, 190000, 6);
  assert(gap && Math.abs(gap.annualGap - 3800) < 1e-6, '401k gap');
  assert(matchGap(6, 190000, 6) === null, 'no gap at the baseline match');
  console.log('all-in-comp self-test OK (formula + match gap)');
}

function main() {
  const args = process.argv.slice(2);
  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });
  if (hasFlag(args, '--self-test')) { selfTest(); return; }
  let result;
  try {
    result = buildResult(args);
  } catch (err) {
    fail(err.message);
  }
  if (hasFlag(args, '--summary')) printSummary(result);
  else console.log(JSON.stringify(result, null, 2));
}

if (isMainModule(import.meta.url)) {
  main();
}
