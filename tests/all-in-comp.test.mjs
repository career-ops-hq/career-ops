// tests/all-in-comp.test.mjs — all-in compensation from flags and the
// profile's current package. A component nobody gave is left out of the sum
// and listed, never filled with an assumed value.
//
// Run:  node --test tests/all-in-comp.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

import {
  computeAllIn, matchGap, resolvePackageConstants, readPackageConstants, currentPackage, buildResult,
} from '../all-in-comp.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'all-in-comp.mjs');

function withProfile(text, fn) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-allin-'));
  try {
    if (text != null) {
      mkdirSync(join(dataRoot, 'config'), { recursive: true });
      writeFileSync(join(dataRoot, 'config', 'profile.yml'), text);
    }
    return fn(dataRoot);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
}

function run(args, dataRoot) {
  const decoyCwd = mkdtempSync(join(tmpdir(), 'career-ops-allin-cwd-'));
  try {
    return spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: decoyCwd,
      encoding: 'utf-8',
      timeout: 60_000,
      env: { ...process.env, CAREER_OPS_DATA_DIR: dataRoot, CAREER_OPS_ROOT: '', CAREER_OPS_PROFILE: '' },
    });
  } finally {
    rmSync(decoyCwd, { recursive: true, force: true });
  }
}

const CURRENT = [
  'compensation:',
  '  current:',
  '    base: 120000',
  '    bonus_pct: 5',
  '    match_pct: 6',
  '    pto_days: 26',
  '',
].join('\n');

test('the formula sums cash, match, health, PTO and equity, less the commute', () => {
  const r = computeAllIn({ base: 100000, bonusPct: 10, matchPct: 5, health: 10000, ptoDays: 26, commuteMonthly: 100, equity: 5000 });
  assert.equal(r.cashTC, 110000);
  assert.equal(r.matchAmount, 5000);
  assert.ok(Math.abs(r.ptoValue - 11000) < 1e-6);
  assert.equal(r.commuteAnnual, 1200);
  assert.ok(Math.abs(r.allIn - 139800) < 1e-6);
});

test('a component nobody gave adds nothing and is listed', () => {
  const r = buildResult(['--base', '100000'], resolvePackageConstants(null));
  assert.equal(r.allIn, 100000);
  for (const label of ['bonus', '401k match', 'health', 'PTO', 'commute cost', 'equity']) {
    assert.ok(r.notGiven.includes(`${label}: not given, left out`), label);
  }
  assert.equal(r.current, null);
  assert.equal(r.verdict, null);
});

test('--range supplies the base as its midpoint and says so', () => {
  const r = buildResult(['--range', '$100,000 - $140,000'], resolvePackageConstants(null));
  assert.equal(r.components.base, 120000);
  assert.match(r.notGiven[0], /--range midpoint \$120,000/);
});

test('a profile without compensation.current.base gives no comparison', () => {
  const c = resolvePackageConstants({ target_range: '$150K-200K', current: { bonus_pct: 10 } });
  assert.equal(currentPackage(c), null);
});

test('a current-package figure the profile lacks is left out and listed', () => {
  const pkg = currentPackage(resolvePackageConstants({ current: { base: 90000 } }));
  assert.equal(pkg.bonusPct, 0);
  assert.equal(pkg.matchPct, 0);
  assert.ok(pkg.notGiven.includes('bonus: not in profile data, left out'));
  assert.ok(pkg.notGiven.includes('401k match: not in profile data, left out'));
  assert.ok(pkg.notGiven.includes('PTO: not in profile data, left out'));
});

test('the match baseline defaults to the current match and can be set apart', () => {
  assert.equal(resolvePackageConstants({ current: { match_pct: 6 } }).matchBaselinePct, 6);
  assert.equal(resolvePackageConstants({ current: { match_pct: 6 }, match_baseline_pct: 3 }).matchBaselinePct, 3);
  assert.equal(resolvePackageConstants(null).matchBaselinePct, null);
  assert.ok(Math.abs(matchGap(4, 190000, 6).annualGap - 3800) < 1e-6);
  assert.equal(matchGap(6, 190000, 6), null);
  assert.equal(matchGap(null, 190000, 6), null);
});

test('a missing profile is no package; a malformed one throws', () => {
  withProfile(null, (root) => {
    assert.equal(readPackageConstants(root).current.base, null);
  });
  withProfile('compensation: [unclosed\n', (root) => {
    assert.throws(() => readPackageConstants(root));
  });
});

test('the CLI reads compensation.current from the data root and compares', () => {
  withProfile(CURRENT, (root) => {
    const r = run(['--base', '130000', '--bonus', '5', '--match', '3', '--pto', '26', '--json'], root);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.current.source, 'config/profile.yml compensation.current');
    assert.equal(out.current.components.base, 120000);
    assert.equal(out.current.components.matchPct, 6);
    assert.ok(out.delta.dollars > 0);
    assert.equal(out.match401kGap.baselinePct, 6);
    assert.ok(Math.abs(out.match401kGap.annualGap - 3900) < 1e-6);
  });
});

test('the CLI refuses a run with no base and no range', () => {
  withProfile(null, (root) => {
    const r = run(['--json'], root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--base or --range is required/);
  });
});

test('--self-test passes', () => {
  withProfile(null, (root) => {
    const r = run(['--self-test'], root);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /self-test OK/);
  });
});

test('the usage header single-quotes the dollar range so the shell keeps it', () => {
  const src = readFileSync(SCRIPT, 'utf-8');
  assert.ok(src.includes("--range '$168,000 - $210,000'"));
  assert.ok(!src.includes('--range "$'));
});

test('the current package lists omitted equity in notGiven', () => {
  const pkg = currentPackage(resolvePackageConstants({ current: { base: 100000 } }));
  assert.ok(pkg.notGiven.includes('equity: not in profile data, left out'));
});

test('a zero current total keeps the dollar delta and reports no percentage', () => {
  const r = buildResult(['--base', '100000'], resolvePackageConstants({ current: { base: 0 } }));
  assert.equal(r.delta.dollars, r.allIn);
  assert.equal(r.delta.percent, null);
  assert.equal(r.verdict, null);
});

test('profile figures written as money or a percent are read, not dropped', () => {
  const c = resolvePackageConstants({
    current: { base: '$140,000', bonus_pct: '10%', match_pct: '4 %', pto_days: '20', commute_days: 2 },
    match_baseline_pct: '3%',
  });
  assert.deepEqual(c.current, { base: 140000, bonusPct: 10, matchPct: 4, ptoDays: 20, commuteDays: 2 });
  assert.equal(c.matchBaselinePct, 3);
  assert.equal(resolvePackageConstants({ current: { base: '140K', match_pct: '6%' } }).matchBaselinePct, 6);
  assert.equal(resolvePackageConstants({ current: { base: '', bonus_pct: '  ' } }).current.base, null);
});

test('a plain decimal base string reads as that number, not as period-grouped thousands', () => {
  assert.equal(resolvePackageConstants({ current: { base: '140000.000' } }).current.base, 140000);
  assert.equal(resolvePackageConstants({ current: { base: '140000.50' } }).current.base, 140000.5);
  assert.equal(resolvePackageConstants({ current: { base: ' 140000 ' } }).current.base, 140000);
});

test('a profile figure that does not read as one number throws instead of reading as missing', () => {
  for (const current of [{ base: '$11,000/month' }, { base: '$140K-160K' }, { base: 'TBD' }, { base: 140000, bonus_pct: 'ten' }, { base: 140000, bonus_pct: '%' }]) {
    assert.throws(() => resolvePackageConstants({ current }), /compensation\.current\.(base|bonus_pct) value/, JSON.stringify(current));
  }
  assert.throws(() => resolvePackageConstants({ current: { match_pct: 6 }, match_baseline_pct: '%' }), /compensation\.match_baseline_pct value/);
});

test('a base holding more than one figure throws, even where parseAmount reads one amount', () => {
  // parseAmount reads each of these as a single annual amount: a range with
  // equal ends, a bullet suffix it cuts away, a monthly salary times months.
  for (const base of ['$140K-$140K', '$140K • $20K', '$140,000 • bonus', '月薪 10k·12薪', 'between 140k and 140k']) {
    assert.throws(() => resolvePackageConstants({ current: { base } }), /compensation\.current\.base value/, base);
  }
  for (const [base, n] of [['$140,000 per year', 140000], ['Base: $140,000', 140000], ['$140K USD', 140000], ['€140.000', 140000]]) {
    assert.equal(resolvePackageConstants({ current: { base } }).current.base, n, base);
  }
});

test('a single-figure base in a grouping or digit form parseAmount reads stays one figure', () => {
  // A modifier-letter apostrophe as Swiss grouping, and full-width digits.
  for (const [base, n] of [['CHF 120\u02bc000', 120000], ['年薪 ６０ 万', 600000]]) {
    assert.equal(resolvePackageConstants({ current: { base } }).current.base, n, base);
  }
  for (const base of ['月薪 １０k·１２薪', '$１４０K-$１４０K', '月薪 10000，12薪', '月薪 １００００，１２薪', '月薪 10000\u300012薪', '月薪 10000,12薪', '月薪 10000 12薪']) {
    assert.throws(() => resolvePackageConstants({ current: { base } }), /compensation\.current\.base value/, base);
  }
});

test('the CLI compares against a current package written as money and percent strings', () => {
  const profile = ['compensation:', '  current:', '    base: "$140,000"', '    bonus_pct: "10%"', ''].join('\n');
  withProfile(profile, (root) => {
    const r = run(['--base', '150000', '--bonus', '10', '--json'], root);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.current.components.base, 140000);
    assert.equal(out.current.components.bonusPct, 10);
    assert.equal(out.current.allIn, 154000);
    assert.equal(out.delta.dollars, 11000);
  });
});

test('the CLI reports an unreadable current base as an error, not as no current package', () => {
  const profile = ['compensation:', '  current:', '    base: "$11,000/month"', ''].join('\n');
  withProfile(profile, (root) => {
    const r = run(['--base', '150000', '--summary'], root);
    assert.ok(exitedNonZero(r), describeSpawn(r, 'expected the unreadable base to be refused'));
    assert.match(r.stderr, /compensation\.current\.base value "\$11,000\/month" is not a single annual amount/);
    assert.doesNotMatch(r.stdout, /No current package/);
  });
});

const PACKAGE = resolvePackageConstants({ current: { base: 140000, bonus_pct: 10, match_pct: 4, pto_days: 20 } });
const SAME = ['--base', '140000', '--bonus', '10', '--match', '4', '--pto', '20'];

test('the same job with its health contribution given is not a clear raise', () => {
  const r = buildResult([...SAME, '--health', '14000'], PACKAGE);
  assert.equal(r.delta.dollars, 14000);
  assert.equal(r.likeForLike.dollars, 0);
  assert.deepEqual(r.likeForLike.compared, ['base', 'bonus', '401k match', 'PTO']);
  assert.deepEqual(r.likeForLike.notCompared, ['health: only given for the role']);
  assert.equal(r.verdict, 'unclear, it depends on what only one package states: health');
});

test('a higher base with no benefits stated is not a pay cut', () => {
  const r = buildResult(['--base', '150000'], PACKAGE);
  assert.ok(r.delta.percent < -5);
  assert.equal(r.likeForLike.dollars, 10000);
  assert.deepEqual(r.likeForLike.compared, ['base']);
  assert.equal(r.verdict, 'unclear, it depends on what only one package states: bonus, 401k match, PTO');
});

test('a missing component that does not change the answer leaves the verdict', () => {
  const r = buildResult(['--base', '200000', '--bonus', '10', '--match', '4', '--pto', '20', '--equity', '20000'], PACKAGE);
  assert.deepEqual(r.likeForLike.notCompared, ['equity: only given for the role']);
  assert.equal(r.verdict, 'clear raise once benefits are counted');
});

test('packages that state the same components compare as before', () => {
  const r = buildResult(['--base', '125000', '--bonus', '10', '--match', '4', '--pto', '20'], PACKAGE);
  assert.ok(Math.abs(r.likeForLike.dollars - r.delta.dollars) < 1e-6);
  assert.deepEqual(r.likeForLike.notCompared, []);
  assert.equal(r.verdict, 'pay cut once benefits are counted');
});

test('a component given as 0 is stated, so it is compared', () => {
  const r = buildResult(['--base', '140000', '--bonus', '0', '--match', '4', '--pto', '20'], PACKAGE);
  assert.deepEqual(r.likeForLike.notCompared, []);
  assert.equal(r.verdict, 'pay cut once benefits are counted');
});

test('--summary prints the like-for-like line only when something is missing', () => {
  withProfile(CURRENT, (root) => {
    const same = ['--base', '120000', '--bonus', '5', '--match', '6', '--pto', '26', '--summary'];
    const full = run(same, root);
    assert.equal(full.status, 0, full.stderr);
    assert.doesNotMatch(full.stdout, /like for like/);
    assert.match(full.stdout, /verdict: roughly flat/);
    const health = run([...same, '--health', '14000'], root);
    assert.match(health.stdout, /like for like +\$0 \(\+0\.0%\), on base, bonus, 401k match, PTO/);
    assert.match(health.stdout, /not compared: health: only given for the role/);
    assert.match(health.stdout, /verdict: unclear, it depends on what only one package states: health/);
  });
});
