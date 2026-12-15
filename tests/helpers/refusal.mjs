// tests/helpers/refusal.mjs — whether a child process refused its input the
// intended way.
//
// A SEPARATE module from tests/helpers.mjs for the reason describe-spawn.mjs
// is one: helpers.mjs sets the environment at load, and the suites that spawn
// their own children do not import it. helpers.mjs's runRejects() uses this
// same check, so a refusal means one thing everywhere.

// A V8 stack frame as Node prints it for an uncaught exception:
// `    at fn (/path/file.mjs:12:5)`, `    at /path/file.mjs:12:5`.
const STACK_FRAME_RE = /^ {4}at \S.*:\d+:\d+\)?$/m;

/**
 * Whether a finished child refused its input the intended way.
 *
 * `status !== 0` is not that check. It holds for the intended refusal, but also
 * for an uncaught exception (Node exits 1), a signal, and a timeout, whose
 * status is null. A script that crashed on the bad input therefore read as
 * "correctly refused". This requires the expected exit status, no signal, the
 * expected message, and no stack trace on stderr, so a crash whose text
 * happens to contain the message still fails.
 *
 * The message is matched on stderr, stdout, or both, wherever the script
 * reports it. At least one is required: a check with no message cannot tell a
 * refusal from a crash.
 *
 * @param {{status: number|null, signal?: string|null, error?: Error, stdout?: string|Buffer, stderr?: string|Buffer}|null} result -
 *   A spawnSync() result, or the same fields from an execFileSync() error.
 * @param {{stderr?: string|RegExp, stdout?: string|RegExp, status?: number}} expected -
 *   A substring (or pattern) stderr and/or stdout must contain, and the exit
 *   status (default 1).
 * @returns {boolean}
 */
export function refused(result, { stderr, stdout, status = 1 }) {
  if (stderr === undefined && stdout === undefined) {
    throw new Error('refused() needs an expected stderr or stdout message');
  }
  // spawnSync() sets `error` for a timeout (ETIMEDOUT) or a spawn failure.
  if (!result || result.error || result.signal != null || result.status !== status) return false;
  const err = String(result.stderr ?? '');
  if (STACK_FRAME_RE.test(err)) return false;
  return matches(err, stderr) && matches(String(result.stdout ?? ''), stdout);
}

function matches(text, expected) {
  if (expected === undefined) return true;
  // search(), not test(): test() on a /g or /y pattern starts from lastIndex,
  // so reusing one expectation across two checks could fail the second.
  return typeof expected === 'string' ? text.includes(expected) : text.search(expected) !== -1;
}
