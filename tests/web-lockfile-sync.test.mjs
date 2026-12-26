// tests/web-lockfile-sync.test.mjs
//
// web/package-lock.json must match web/package.json. Web CI's `npm ci` catches
// a mismatch, but Web CI is informative and not a required check, so a hand
// edit to web/package.json without `npm install` can reach main. #4481 fixed
// one: `npm ci` failed with EUSAGE on main, and so did Web CI on every web PR.
//
// The lockfile's root entry restates every declared dependency range, so a
// range edited in package.json and not in the lock shows up here. Each declared
// dependency also needs an installed entry, or `npm ci` has nothing to install.
// Transitive ranges are checked too: next 16.5.1 requires sharp ^0.35.6 while
// the lock still pinned sharp 0.35.5 (#9748), which left the root entry intact
// and only `npm ci` noticed.

import { readFileSync } from 'fs';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\n🔎 web/package-lock.json matches web/package.json');

const ok = (cond, msg) => (cond ? pass(msg) : fail(msg));
const read = (rel) => JSON.parse(readFileSync(join(ROOT, 'web', rel), 'utf8'));

const pkg = read('package.json');
const lock = read('package-lock.json');
const root = lock.packages?.[''];

ok(root !== undefined, 'web/package-lock.json has a root entry (packages[""])');

const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

for (const field of FIELDS) {
  const declared = pkg[field] ?? {};
  const locked = root?.[field] ?? {};

  for (const [name, range] of Object.entries(declared)) {
    ok(locked[name] === range,
      `${field}.${name}: package.json "${range}", lock ${JSON.stringify(locked[name])}`);
    // npm ci skips a missing optional or peer dependency, so only the two it
    // always installs need an entry.
    if (field === 'dependencies' || field === 'devDependencies') {
      ok(lock.packages?.[`node_modules/${name}`] !== undefined,
        `${name} has an installed entry in web/package-lock.json`);
    }
  }

  for (const name of Object.keys(locked)) {
    if (!(name in declared)) fail(`${field}.${name} is in web/package-lock.json but not in web/package.json`);
  }
}

// ── Transitive ranges ────────────────────────────────────────────────
// Every installed entry must satisfy the ranges its dependents declare in the
// lock. A name in package.json's overrides replaces the range for every
// dependent (next asks for postcss 8.5.23, the override pins ^8.5.34), so the
// installed version is compared against the override's range instead.

const parseVersion = (value) => {
  // Anchored: trailing text ("1.2.3foo") is not a version, so the entry reads
  // as unreadable instead of silently passing as 1.2.3. Build metadata is fine.
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim());
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)], pre: m[4] ?? null };
};

// Semver precedence for prerelease identifiers: dot-separated, numeric ones
// compared as numbers (beta.2 < beta.10), numeric before alphanumeric, and a
// shorter set is lower when all its identifiers match ("beta" < "beta.1").
const cmpPre = (a, b) => {
  const x = a.split('.');
  const y = b.split('.');
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (i === x.length) return -1;
    if (i === y.length) return 1;
    const nx = /^\d+$/.test(x[i]);
    const ny = /^\d+$/.test(y[i]);
    if (nx && ny) {
      if (Number(x[i]) !== Number(y[i])) return Number(x[i]) < Number(y[i]) ? -1 : 1;
    } else if (nx !== ny) {
      return nx ? -1 : 1;
    } else if (x[i] !== y[i]) {
      return x[i] < y[i] ? -1 : 1;
    }
  }
  return 0;
};

const cmpVersion = (a, b) => {
  for (let i = 0; i < 3; i++) if (a.nums[i] !== b.nums[i]) return a.nums[i] < b.nums[i] ? -1 : 1;
  if (a.pre === b.pre) return 0;
  if (a.pre === null) return 1;
  if (b.pre === null) return -1;
  return cmpPre(a.pre, b.pre);
};

// One comparator: true / false, or null for a form this does not read ("1.2.3 - 2.0.0").
const compareOne = (v, comparator) => {
  const m = /^(>=|<=|>|<|=|\^|~)?v?(\d+|x|X|\*)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(comparator);
  if (!m) return null;
  const op = m[1] ?? '';
  const wild = (s) => s === undefined || /^[xX*]$/.test(s);
  // A strict bound on a wildcard (">*", "<x") admits no version at all.
  if (wild(m[2])) return op !== '>' && op !== '<';
  const major = Number(m[2]);
  const minor = wild(m[3]) ? null : Number(m[3]);
  const patch = wild(m[4]) ? null : Number(m[4]);
  const base = { nums: [major, minor ?? 0, patch ?? 0], pre: m[5] ?? null };
  if (op === '^' || op === '~') {
    if (cmpVersion(v, base) < 0) return false;
    const upper = op === '~'
      ? (minor === null ? [major + 1, 0, 0] : [major, minor + 1, 0])
      : major > 0 ? [major + 1, 0, 0]
        : minor !== null && minor > 0 ? [0, minor + 1, 0]
          // ^0.0 and ^0.0.x are >=0.0.0 <0.1.0; only an explicit patch
          // (^0.0.84) stops at the next patch.
          : minor !== null ? (patch === null ? [0, 1, 0] : [0, 0, patch + 1]) : [1, 0, 0];
    // npm's exclusive upper bound is a "-0" prerelease ("<2.0.0-0"): the
    // boundary itself and a prerelease of it are outside the range.
    return cmpVersion(v, { nums: upper, pre: '0' }) < 0;
  }
  if (op === '' || op === '=') {
    // An x-range is two npm bounds: "1.2" is ">=1.2.0 <1.3.0-0" and "1" is
    // ">=1.0.0 <2.0.0-0". So a prerelease below the lower bound is outside it
    // even when another comparator in the set names that prerelease.
    if (minor === null) {
      return cmpVersion(v, { nums: [major, 0, 0], pre: null }) >= 0
        && cmpVersion(v, { nums: [major + 1, 0, 0], pre: '0' }) < 0;
    }
    if (patch === null) {
      return cmpVersion(v, { nums: [major, minor, 0], pre: null }) >= 0
        && cmpVersion(v, { nums: [major, minor + 1, 0], pre: '0' }) < 0;
    }
    return cmpVersion(v, base) === 0;
  }
  // A partial bound stops where the named part stops: ">1.2" is ">=1.3.0" and
  // "<=1.2" is "<1.3.0"; ">1" is ">=2.0.0" and "<=1" is "<2.0.0".
  // "<1.2" is npm's "<1.2.0-0" and "<1" is "<1.0.0-0": the boundary and its
  // prereleases are outside the range.
  if (patch === null && op === '<') return cmpVersion(v, { nums: [major, minor ?? 0, 0], pre: '0' }) < 0;
  if (patch === null && (op === '>' || op === '<=')) {
    const nums = minor === null ? [major + 1, 0, 0] : [major, minor + 1, 0];
    // ">1" starts at 2.0.0. "<=1" is npm's "<2.0.0-0": the boundary and its
    // prereleases are outside it, so "<=1 <2.0.0-beta.10" admits no 2.0.0 beta.
    return op === '>' ? cmpVersion(v, { nums, pre: null }) >= 0 : cmpVersion(v, { nums, pre: '0' }) < 0;
  }
  const r = cmpVersion(v, base);
  if (op === '>=') return r >= 0;
  if (op === '>') return r > 0;
  if (op === '<=') return r <= 0;
  return r < 0;
};

// "1.2.3 - 2.0.0" is ">=1.2.3 <=2.0.0"; a partial upper bound stops before the
// next minor/major ("1.2.3 - 2.3" is ">=1.2.3 <2.4.0", "1.2.3 - 2" <3.0.0).
const hyphenRange = (text) => {
  const m = /^(\S+)\s+-\s+(\S+)$/.exec(text);
  if (!m) return text;
  const part = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(.*)$/;
  const lo = part.exec(m[1]);
  const hi = part.exec(m[2]);
  if (!lo || !hi) return text;
  const lower = `>=${lo[1]}.${lo[2] ?? 0}.${lo[3] ?? 0}${lo[4]}`;
  // A partial upper bound stops before the next minor/major, as npm writes it
  // ("<2.4.0-0"), so neither the boundary nor a prerelease of it gets in.
  const upper = hi[3] !== undefined ? `<=${m[2].replace(/^v/, '')}`
    : hi[2] !== undefined ? `<${hi[1]}.${Number(hi[2]) + 1}.0-0`
      : `<${Number(hi[1]) + 1}.0.0-0`;
  return `${lower} ${upper}`;
};

// npm lets a prerelease match only a comparator set that names a prerelease on
// the same major.minor.patch: 0.35.7-beta.1 does not satisfy ^0.35.6.
const allowsPre = (v, comparator) => {
  const m = /^(?:>=|<=|>|<|=|\^|~)?v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(comparator);
  return !!m && m[4] !== undefined
    && Number(m[1]) === v.nums[0] && Number(m[2] ?? 0) === v.nums[1] && Number(m[3] ?? 0) === v.nums[2];
};

// true / false, or null when any part of the range is a form this does not read.
const satisfies = (version, range) => {
  const v = parseVersion(version);
  if (!v) return null;
  let unknown = false;
  // An alias ("npm:pkg@^1") is compared by the range after the package name.
  const clean = range.trim().replace(/^npm:(?:@[^/]+\/)?[^@]+@/, '').replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1');
  const ok = clean.split('||').some((part) => {
    let text = part.trim();
    // "latest" is a dist-tag, not a range; "" and "*" are the empty comparator
    // set, which every release matches but no prerelease does.
    if (text === 'latest') return true;
    text = hyphenRange(text);
    const comparators = text.split(/\s+/).filter(Boolean);
    let unknownHere = false;
    const matched = comparators.every((c) => {
      const r = compareOne(v, c);
      if (r === null) unknownHere = true;
      return r === true;
    });
    if (unknownHere) unknown = true;
    if (!matched) return false;
    return v.pre === null || comparators.some((c) => allowsPre(v, c));
  });
  return ok ? true : unknown ? null : false;
};

// The range reader itself, on the forms the lock has used or could use.
ok(satisfies('1.0.0-beta.10', '>=1.0.0-beta.2 <1.0.0') === true, 'beta.10 sorts after beta.2');
ok(satisfies('1.0.0-beta.2', '>=1.0.0-beta.10') === false, 'beta.2 does not sort after beta.10');
ok(satisfies('0.35.7-beta.1', '^0.35.6') === false, 'a prerelease is not matched by a range that names none');
ok(satisfies('0.35.7', '^0.35.6') === true, 'a release still matches its caret range');
ok(satisfies('1.5.0', '1.2.3 - 2.0.0') === true, 'a hyphen range reads as >=low <=high');
ok(satisfies('2.1.0', '1.2.3 - 2.0.0') === false, 'a hyphen range stops at its upper bound');
ok(satisfies('2.3.9', '1.2.3 - 2.3') === true, 'a partial hyphen upper bound stops before the next minor');
ok(satisfies('0.0.84', '^0.0') === true, '^0.0 allows any 0.0.x');
ok(satisfies('0.0.84', '^0.0.x') === true, '^0.0.x allows any 0.0.x');
ok(satisfies('0.0.84', '^0.0.84') === true && satisfies('0.0.85', '^0.0.84') === false, '^0.0.84 stops at the next patch');
ok(satisfies('1.5.0', 'npm:pkg@^1') === true, 'an npm alias is compared by the range after the name');
ok(satisfies('1.2.4', '^1.2.3+build.1') === true, 'build metadata in a comparator is ignored');
ok(satisfies('1.5.0', '<=1') === true && satisfies('2.0.0', '<=1') === false, '<=1 stops before 2.0.0');
ok(satisfies('1.5.0', '>1') === false && satisfies('2.0.0', '>1') === true, '>1 starts at 2.0.0');
ok(satisfies('1.2.9', '<=1.2') === true && satisfies('1.3.0', '<=1.2') === false, '<=1.2 stops before 1.3.0');
ok(satisfies('1.2.9', '>1.2') === false && satisfies('1.3.0', '>1.2') === true, '>1.2 starts at 1.3.0');
ok(satisfies('1.5.0', '=1') === true, '=1 matches any 1.x');
ok(satisfies('1.2.0-beta.1', '1.2 >=1.2.0-beta.0') === false, 'an x-range lower bound excludes its own prereleases');
ok(satisfies('1.2.0', '1.2 >=1.2.0-beta.0') === true, 'the stable release still matches the x-range');
ok(satisfies('1.2.5', '1.2') === true && satisfies('1.3.0', '1.2') === false, '1.2 is >=1.2.0 <1.3.0-0');
ok(satisfies('1.2.0-beta.1', '1.2') === false, 'a prerelease below 1.2.0 is outside 1.2');
ok(satisfies('1.0.0', '*') === true && satisfies('1.0.0-beta.1', '*') === false, '* matches releases but not prereleases');
ok(satisfies('1.0.0', '') === true && satisfies('1.0.0-beta.1', '') === false, 'an empty range matches releases but not prereleases');
ok(satisfies('1.2.3foo', '^1.2.3') === null, 'trailing text after a version is unreadable, not 1.2.3');
ok(satisfies('1.0.0', '>*') === false && satisfies('1.0.0', '<x') === false, 'a strict wildcard bound admits no version');
ok(satisfies('2.0.0-beta.1', '<=1 <2.0.0-beta.10') === false && satisfies('1.9.0', '<=1 <2.0.0-beta.10') === true,
  '<=1 is <2.0.0-0, so a 2.0.0 prerelease is outside it');
ok(satisfies('2.4.0-beta.1', '1.2.3 - 2.3') === false, 'a partial hyphen upper bound stops before the next minor, prerelease included');
ok(satisfies('1.2.0-beta.1', '<1.2 >=1.2.0-beta.0') === false && satisfies('1.1.9', '<1.2 >=1.1.0-beta.0') === true,
  '<1.2 is <1.2.0-0, so a 1.2.0 prerelease is outside it');

// npm's lookup: nested node_modules first, then each parent, then the root.
const installedFor = (from, name) => {
  let dir = from;
  for (;;) {
    const key = `${dir ? `${dir}/` : ''}node_modules/${name}`;
    if (lock.packages?.[key]) return lock.packages[key];
    if (!dir) return null;
    const idx = dir.lastIndexOf('/node_modules/');
    dir = idx !== -1 ? dir.slice(0, idx) : '';
  }
};

// npm overrides replace the range of every edge for that name. A string
// override is the range every dependent now has to satisfy; "$name" means the
// range the manifest declares for `name`. Other override forms (the nested
// object, e.g. {"." : "$postcss"}) are not read here and keep the old skip, so
// a fixture reader is what decides this — not the live manifest's shape.
const overrideRangesFrom = (manifest) => {
  const ranges = new Map();
  for (const [name, spec] of Object.entries(manifest.overrides ?? {})) {
    if (typeof spec !== 'string') continue;
    const ref = /^\$([^$]+)$/.exec(spec.trim());
    const range = ref ? (manifest.dependencies?.[ref[1]] ?? manifest.devDependencies?.[ref[1]] ?? null) : spec;
    ranges.set(name, range);
  }
  return ranges;
};

// Literal manifest fixtures: a string override with "$name" resolves to the
// declared range and one with a plain range is used as written; the object
// form is skipped (never handed to satisfies as undefined).
const stringOverride = overrideRangesFrom({ overrides: { postcss: '$postcss' }, devDependencies: { postcss: '^8.5.34' } });
ok(stringOverride.get('postcss') === '^8.5.34', 'a "$name" override resolves to the declared range');
ok(satisfies('8.5.20', stringOverride.get('postcss')) === false, 'an older postcss does not satisfy the override range');
ok(satisfies('8.6.0', stringOverride.get('postcss')) === true, 'an installed postcss inside the range does');
const plainOverride = overrideRangesFrom({ overrides: { postcss: '^8.6.0' } });
ok(plainOverride.get('postcss') === '^8.6.0', 'a plain range override is used as written');
const objectOverride = overrideRangesFrom({ overrides: { postcss: { '.': '$postcss' } }, devDependencies: { postcss: '^8.5.34' } });
ok(!objectOverride.has('postcss'), 'the object-form override keeps the skip');

const overrideRanges = overrideRangesFrom(pkg);
for (const [name, range] of overrideRanges) {
  if (range === null) fail(`overrides.${name} refers to a $name that web/package.json declares no dependency of`);
}
const overridden = new Set([...Object.keys(pkg.overrides ?? {}), ...overrideRanges.keys()]);
let compared = 0;
let unsupported = 0;

for (const [key, entry] of Object.entries(lock.packages ?? {})) {
  if (key === '') continue;
  for (const field of ['dependencies', 'optionalDependencies']) {
    for (const [name, range] of Object.entries(entry[field] ?? {})) {
      if (overridden.has(name) && !overrideRanges.has(name)) continue;
      const effective = overrideRanges.get(name) ?? range;
      const installed = installedFor(key, name);
      if (!installed) {
        // A missing optional (another platform's binary, or a name the same
        // entry lists as optional) is not installed here. A required one is.
        if (field === 'dependencies' && !(name in (entry.optionalDependencies ?? {}))) {
          fail(`${key} requires ${name}@${range} but web/package-lock.json has no installed entry`);
        }
        continue;
      }
      compared++;
      const verdict = satisfies(installed.version, effective);
      if (verdict === null) { unsupported++; continue; }
      if (!verdict) fail(`${key} requires ${name}@${range}${effective !== range ? ` (override ${effective})` : ''} but web/package-lock.json installs ${installed.version}`);
    }
  }
}

ok(unsupported === 0, `every compared range is understood (${compared} compared, ${unsupported} unreadable)`);
