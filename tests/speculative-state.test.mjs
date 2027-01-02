// tests/speculative-state.test.mjs — the Speculative state from the gambit mode reaches every tracker script
import { readFileSync } from 'node:fs';
import { pass, fail } from './helpers.mjs';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf-8');

console.log('\nSpeculative state (gambit)');

if (read('templates/states.yml').includes('label: Speculative')) {
  pass('states.yml defines the Speculative state');
} else {
  fail('states.yml is missing the Speculative state');
}

// verify-pipeline.mjs and merge-tracker.mjs derive their canonical states and
// aliases from templates/states.yml, so Speculative reaches them from there.
// tests/states-alias-coverage.test.mjs runs normalize-statuses.mjs over every
// state, and tests/dedup-tracker-status-aliases.test.mjs checks its dedup rank.
for (const script of ['verify-pipeline.mjs', 'merge-tracker.mjs']) {
  if (read(script).includes('loadCanonicalStates(')) {
    pass(`${script} accepts Speculative as canonical (via states.yml)`);
  } else {
    fail(`${script} no longer reads canonical states from states.yml`);
  }
}

const gambit = read('modes/gambit.md');
if (gambit.includes('`**URL:** N/A (no posting)`') && gambit.includes('| `send` | `Evaluated` |')) {
  pass('gambit keeps research links out of the URL header and records Speculative only once sent');
} else {
  fail('gambit.md lost the no-posting URL header or the send → Evaluated mapping');
}
