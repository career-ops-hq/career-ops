// tests/apply-mode-tailored-cv.test.mjs — how often modes/apply.md states which
// document supplies a field.
//
// The wording of Step 4b and Step 7b is in tests/prompt-rules-contract.test.mjs.
// These two are counts: a rule copied to a second place and then edited in one
// copy only is how this file has contradicted itself twice.
import { readFileSync } from 'fs';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\napply mode: one source order, named by each step that uses it');

// Whitespace is normalized because the file is hard-wrapped.
const flat = readFileSync(join(ROOT, 'modes/apply.md'), 'utf-8').replace(/\s+/g, ' ');
const count = (probe) => flat.split(probe).length - 1;
const ok = (name, condition, why) => (condition ? pass(name) : fail(`${name} — ${why}`));

ok('both steps that use the Step 4b sources name its precedence', count('at the Step 4b precedence') === 2,
  'the knock-out pre-scan and the new-question path must each say which source wins');

// A dropped education entry matches two rows of the Step 4b table.
const ORDER = 'The order there is `config/profile.yml` first, then the tailored CV, then `cv.md`';
ok('the tiebreak between two matching rows is stated once', count(ORDER) === 1, `the order appears ${count(ORDER)} times`);
