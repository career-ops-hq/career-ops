// tests/helpers/capture-exit.mjs: run a function that may call process.exit()
// and report what a child process would have: its exit status and output.
//
// An argument parser that refuses its input prints an error and exits. A test
// that calls the parser needs that exit to stop the call without ending the
// test process.

/**
 * Call `fn` with process.exit and console.log/error replaced.
 *
 * `fn` must be synchronous: the replacements are gone when this returns. An
 * error `fn` throws itself is rethrown.
 *
 * @param {() => any} fn
 * @returns {{ status: number|null, stdout: string, stderr: string, value: any }}
 *   `status` is null when `fn` returned without exiting; `value` is what it returned.
 */
export function captureExit(fn) {
  const { exit } = process;
  const { log, error } = console;
  const stop = new Error('process.exit');
  const out = { status: /** @type {number|null} */ (null), stdout: '', stderr: '', value: undefined };
  process.exit = /** @type {any} */ ((code = 0) => { out.status ??= code; throw stop; });
  console.log = (...args) => { out.stdout += `${args.join(' ')}\n`; };
  console.error = (...args) => { out.stderr += `${args.join(' ')}\n`; };
  try {
    out.value = fn();
  } catch (e) {
    if (e !== stop) throw e;
  } finally {
    process.exit = exit;
    console.log = log;
    console.error = error;
  }
  return out;
}
