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
// A nested dependency that resolves outside its range is left to `npm ci`.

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
