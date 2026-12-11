import { pass, fail, NODE, ROOT } from './helpers.mjs';
import { spawnSync } from 'child_process';
import { join } from 'path';
import { livenessExitCode } from '../check-liveness.mjs';

// No browser: every URL that needs one is reported uncertain, with no network.
const SIMULATE_PLAYWRIGHT_NOT_INSTALLED = 'data:text/javascript,' + encodeURIComponent(`
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(\`
export async function resolve(specifier, context, next) {
  if (specifier === 'playwright') {
    const err = new Error("Cannot find package 'playwright'");
    err.code = 'ERR_MODULE_NOT_FOUND';
    throw err;
  }
  return next(specifier, context);
}\`));
`);

const run = (args) => spawnSync(NODE, ['--import', SIMULATE_PLAYWRIGHT_NOT_INSTALLED, join(ROOT, 'check-liveness.mjs'), ...args], {
  encoding: 'utf-8',
  timeout: 30000,
});

console.log('\ncheck-liveness — --uncertain-ok exit code');

const cases = [
  [{ expired: 0, uncertain: 2 }, {}, 1, 'uncertain postings exit 1 without the flag'],
  [{ expired: 0, uncertain: 2 }, { uncertainOk: true }, 0, 'uncertain-only postings exit 0 with the flag'],
  [{ expired: 1, uncertain: 0 }, { uncertainOk: true }, 1, 'an expired posting exits 1 with the flag'],
  [{ expired: 1, uncertain: 3 }, { uncertainOk: true }, 1, 'expired plus uncertain exits 1 with the flag'],
  [{ expired: 1, uncertain: 0 }, {}, 1, 'an expired posting exits 1 without the flag'],
  [{ expired: 3, uncertain: 0 }, { uncertainOk: true, expiredOk: true }, 0, 'expired postings exit 0 with --expired-ok'],
  [{ expired: 3, uncertain: 2 }, { expiredOk: true }, 1, 'uncertain postings still exit 1 with only --expired-ok'],
  [{ expired: 0, uncertain: 0 }, {}, 0, 'all active exits 0'],
];
for (const [counts, opts, want, label] of cases) {
  const got = livenessExitCode(counts, opts);
  if (got === want) pass(label);
  else fail(`${label}: got ${got}`);
}

const url = 'https://careers.example.com/closed/job-1';
const strict = run(['--no-record', url]);
if (strict.status === 1 && /uncertain/.test(strict.stdout || '')) pass('CLI: an uncertain-only run exits 1 without --uncertain-ok');
else fail(`CLI without --uncertain-ok exited ${strict.status}: ${JSON.stringify(`${strict.stdout}${strict.stderr}`.slice(0, 300))}`);

const lenient = run(['--no-record', '--uncertain-ok', url]);
if (lenient.status === 0 && /1 uncertain/.test(lenient.stdout || '')) pass('CLI: an uncertain-only run exits 0 with --uncertain-ok');
else fail(`CLI with --uncertain-ok exited ${lenient.status}: ${JSON.stringify(`${lenient.stdout}${lenient.stderr}`.slice(0, 300))}`);
