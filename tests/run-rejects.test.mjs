// tests/run-rejects.test.mjs — runRejects() passes only the intended rejection.
//
// A check that a script refuses bad input used to be `run(...) === null`, and
// run() returns null for every failure. An uncaught exception exits 1 just like
// a deliberate refusal, a timeout kills the child with a signal, and both read
// as "correctly rejected". Each child below fails in one of those ways, carrying
// the expected message, so only the status/signal/stack checks can tell them
// apart from the clean refusal.
//
// The children set `exitCode` rather than calling exit() because runDiscovered()
// refuses a suite whose source matches /\bprocess\.exit\s*\(/, string literals
// included.

import { pass, fail, runRejects, lastRunFailure } from './helpers.mjs';
import { spawnSync } from 'node:child_process';
import { refused } from './helpers/refusal.mjs';

const NODE = process.execPath;
const QUIET = { stdio: ['pipe', 'pipe', 'pipe'] };
const MSG = 'No URL provided.';

{
  const ok = runRejects(NODE, ['-e', `console.error(${JSON.stringify(MSG)}); process.exitCode = 1;`], { stderr: MSG }, QUIET);
  if (ok) pass('runRejects() accepts a clean exit-1 refusal carrying the message');
  else fail(`runRejects() refused a clean refusal: ${JSON.stringify(lastRunFailure())}`);
}

{
  const ok = runRejects(NODE, ['-e', `console.error(${JSON.stringify(MSG)}); process.exitCode = 2;`], { stderr: MSG, status: 2 }, QUIET);
  if (ok) pass('runRejects() honours an explicit expected status');
  else fail(`runRejects() refused an exit-2 refusal expected as status 2: ${JSON.stringify(lastRunFailure())}`);
}

{
  const ok = runRejects(NODE, ['-e', `console.error(${JSON.stringify(MSG)}); process.exitCode = 2;`], { stderr: MSG }, QUIET);
  if (!ok) pass('runRejects() rejects an exit status other than the expected one');
  else fail('runRejects() accepted exit 2 when status 1 was expected');
}

{
  // Node exits 1 for an uncaught exception, so the status alone cannot catch this.
  const ok = runRejects(NODE, ['-e', `throw new TypeError(${JSON.stringify(MSG)});`], { stderr: MSG }, QUIET);
  const f = lastRunFailure();
  if (f?.status === 1 && f.stderr.includes(MSG)) pass('the crash child exits 1 with the message on stderr (premise)');
  else fail(`crash child premise broken: ${JSON.stringify(f)}`);
  if (!ok) pass('runRejects() rejects an uncaught exception even when its text matches');
  else fail('runRejects() counted an uncaught exception as the intended rejection');
}

{
  const ok = runRejects(
    NODE,
    ['-e', `console.error(${JSON.stringify(MSG)}); setTimeout(() => {}, 60000);`],
    // status: null matches the killed child's status, so only the signal guard
    // can reject it.
    { stderr: MSG, status: null },
    { ...QUIET, timeout: 5000 },
  );
  const f = lastRunFailure();
  // Windows kills the child before its stderr is flushed; the signal and status
  // still prove the timeout path, and the behavioural assertion below covers it.
  const stderrFlushed = f?.stderr.includes(MSG) || (process.platform === 'win32' && f?.code === 'ETIMEDOUT');
  if (f?.signal && f.status === null && stderrFlushed) pass('the timeout child is killed by a signal with the message on stderr (premise)');
  else fail(`timeout child premise broken: ${JSON.stringify(f)}`);
  if (!ok) pass('runRejects() rejects a child killed by the timeout');
  else fail('runRejects() counted a timed-out child as the intended rejection');
}

{
  const ok = runRejects(NODE, ['-e', 'console.error("something else"); process.exitCode = 1;'], { stderr: MSG }, QUIET);
  if (!ok) pass('runRejects() rejects a refusal with the wrong message');
  else fail('runRejects() accepted a refusal whose stderr lacks the expected message');
}

{
  const ok = runRejects(NODE, ['-e', `console.error(${JSON.stringify(MSG)});`], { stderr: MSG }, QUIET);
  if (!ok) pass('runRejects() rejects a command that succeeded');
  else fail('runRejects() accepted a command that exited 0');
}

{
  const ok = runRejects(NODE, ['-e', `console.error("Invalid value: abc"); process.exitCode = 1;`], { stderr: /Invalid value: "?abc/ }, QUIET);
  if (ok) pass('runRejects() matches a RegExp message');
  else fail(`runRejects() refused a refusal matching its RegExp: ${JSON.stringify(lastRunFailure())}`);
}

{
  // validate-portals.mjs reports its errors on stdout, not stderr.
  const ok = runRejects(NODE, ['-e', `console.log(${JSON.stringify(MSG)}); process.exitCode = 1;`], { stdout: MSG }, QUIET);
  if (ok) pass('runRejects() matches a message on stdout');
  else fail(`runRejects() refused a refusal reported on stdout: ${JSON.stringify(lastRunFailure())}`);
}

{
  const ok = runRejects(NODE, ['-e', `console.error(${JSON.stringify(MSG)}); process.exitCode = 1;`], { stdout: MSG }, QUIET);
  if (!ok) pass('runRejects() rejects a refusal whose stdout lacks the expected message');
  else fail('runRejects() accepted a stdout expectation met only on stderr');
}

{
  // A crash printing the stdout message first still carries a stack on stderr.
  const ok = runRejects(NODE, ['-e', `console.log(${JSON.stringify(MSG)}); throw new TypeError('boom');`], { stdout: MSG }, QUIET);
  if (!ok) pass('runRejects() rejects an uncaught exception even when stdout matches');
  else fail('runRejects() counted an uncaught exception as the intended rejection on a stdout match');
}

{
  let threw = false;
  try {
    runRejects(NODE, ['-e', 'process.exitCode = 1;'], {}, QUIET);
  } catch {
    threw = true;
  }
  if (threw) pass('runRejects() refuses an expectation with no stderr or stdout message');
  else fail('runRejects() accepted an expectation with no message, which cannot tell a refusal from a crash');
}

// refused() takes a spawnSync() result directly, for the suites that spawn
// their own children rather than going through run().
{
  const clean = spawnSync(NODE, ['-e', `console.error(${JSON.stringify(MSG)}); process.exitCode = 1;`], { encoding: 'utf8' });
  if (refused(clean, { stderr: MSG })) pass('refused() accepts a spawnSync() refusal carrying the message');
  else fail(`refused() refused a clean spawnSync() refusal: ${JSON.stringify(clean)}`);

  const crash = spawnSync(NODE, ['-e', `throw new TypeError(${JSON.stringify(MSG)});`], { encoding: 'utf8' });
  if (!refused(crash, { stderr: MSG })) pass('refused() rejects a spawnSync() crash even when its text matches');
  else fail('refused() counted a spawnSync() crash as the intended refusal');

  const hung = spawnSync(NODE, ['-e', `console.error(${JSON.stringify(MSG)}); setTimeout(() => {}, 60000);`], { encoding: 'utf8', timeout: 5000 });
  if (!refused(hung, { stderr: MSG, status: hung.status })) pass('refused() rejects a spawnSync() child killed by the timeout');
  else fail(`refused() counted a timed-out spawnSync() child as the intended refusal: ${JSON.stringify({ status: hung.status, signal: hung.signal, error: hung.error?.code })}`);

  // The error guard on its own: a result whose status and message both match
  // but which carries a spawn error still does not count.
  if (!refused({ status: 1, signal: null, error: new Error('spawnSync node ETIMEDOUT'), stderr: MSG }, { stderr: MSG })) {
    pass('refused() rejects a result that carries a spawn error');
  } else {
    fail('refused() ignored the spawn error on a result');
  }
}
