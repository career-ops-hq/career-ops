import { pass, fail } from './helpers.mjs';
import { archiveExitCode } from '../archive-posting.mjs';

console.log('\narchive-posting — --failures-ok exit code');

const cases = [
  [2, {}, 1, 'failed postings exit 1 without the flag'],
  [2, { failuresOk: true }, 0, 'failed postings exit 0 with the flag'],
  [0, {}, 0, 'no failures exit 0'],
  [0, { failuresOk: true }, 0, 'no failures exit 0 with the flag'],
];
for (const [failed, opts, want, label] of cases) {
  const got = archiveExitCode(failed, opts);
  if (got === want) pass(label);
  else fail(`${label}: got ${got}`);
}
