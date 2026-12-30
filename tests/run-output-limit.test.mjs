// run() must not stop a child for printing more than execFileSync's 1 MiB
// default: the web unit suites print about that much in one call.
import { pass, fail, run, lastRunFailure, NODE } from './helpers.mjs';

console.log('\nrun(): output over 1 MiB');

const size = 2 * 1024 * 1024;
const out = run(NODE, ['-e', `process.stdout.write('x'.repeat(${size}))`]);
if (out?.length === size) pass('run() returns output over 1 MiB');
else fail(`run() lost output over 1 MiB (code ${lastRunFailure()?.code})`);
