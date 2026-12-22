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
// lock. A name in package.json's overrides is skipped: the override replaces the
// range for every dependent (postcss is pinned for next too), so npm ci does
// not compare the two.

const parseVersion = (value) => {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/.exec(value.trim());
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)], pre: m[4] ?? null };
};

const cmpVersion = (a, b) => {
  for (let i = 0; i < 3; i++) if (a.nums[i] !== b.nums[i]) return a.nums[i] < b.nums[i] ? -1 : 1;
  if (a.pre === b.pre) return 0;
  if (a.pre === null) return 1;
  if (b.pre === null) return -1;
  return a.pre < b.pre ? -1 : 1;
};

// One comparator: true / false, or null for a form this does not read ("1.2.3 - 2.0.0").
const compareOne = (v, comparator) => {
  const m = /^(>=|<=|>|<|=|\^|~)?v?(\d+|x|X|\*)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?(?:-([0-9A-Za-z.-]+))?$/.exec(comparator);
  if (!m) return null;
  const op = m[1] ?? '';
  const wild = (s) => s === undefined || /^[xX*]$/.test(s);
  if (wild(m[2])) return true;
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
          : minor !== null ? [0, 0, (patch ?? 0) + 1] : [1, 0, 0];
    return cmpVersion(v, { nums: upper, pre: null }) < 0;
  }
  if (op === '') {
    if (minor === null) return v.nums[0] === major;
    if (patch === null) return v.nums[0] === major && v.nums[1] === minor;
    return cmpVersion(v, base) === 0;
  }
  const r = cmpVersion(v, base);
  if (op === '>=') return r >= 0;
  if (op === '>') return r > 0;
  if (op === '<=') return r <= 0;
  if (op === '<') return r < 0;
  return r === 0;
};

// true / false, or null when any part of the range is a form this does not read.
const satisfies = (version, range) => {
  const v = parseVersion(version);
  if (!v) return null;
  let unknown = false;
  const ok = range.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1').split('||').some((part) => {
    const text = part.trim();
    if (text === '' || text === '*' || text === 'latest') return true;
    return text.split(/\s+/).filter(Boolean).every((c) => {
      const r = compareOne(v, c);
      if (r === null) unknown = true;
      return r === true;
    });
  });
  return ok ? true : unknown ? null : false;
};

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

const overridden = new Set(Object.keys(pkg.overrides ?? {}));
let compared = 0;
let unsupported = 0;

for (const [key, entry] of Object.entries(lock.packages ?? {})) {
  if (key === '') continue;
  for (const field of ['dependencies', 'optionalDependencies']) {
    for (const [name, range] of Object.entries(entry[field] ?? {})) {
      if (overridden.has(name)) continue;
      // A missing optional (another platform's binary) is not installed here.
      const installed = installedFor(key, name);
      if (!installed) continue;
      compared++;
      const verdict = satisfies(installed.version, range);
      if (verdict === null) { unsupported++; continue; }
      if (!verdict) fail(`${key} requires ${name}@${range} but web/package-lock.json installs ${installed.version}`);
    }
  }
}

ok(unsupported === 0, `every compared range is understood (${compared} compared, ${unsupported} unreadable)`);
