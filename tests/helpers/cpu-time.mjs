// tests/helpers/cpu-time.mjs — processor time spent since a point, for tests
// that check how much work a scan does.
//
// Elapsed time also counts the time this process waited for a processor or for
// memory. With several suites on one machine, a scan that did 0.75 s of work
// took 2.2 to 2.9 s to finish, so a limit in elapsed time fails for reasons
// that have nothing to do with the scan. A scan that stops being linear does
// more work, so it still goes over a limit in processor time.
//
// Not for a test that checks a wait (a lock, a watchdog, a timeout): waiting
// uses no processor time, so such a limit would never be reached.

/**
 * Start measuring this process's processor time.
 *
 * @returns {() => number} Milliseconds of processor time used since the call.
 */
export function startCpuTimer() {
  const start = process.cpuUsage();
  return () => {
    const { user, system } = process.cpuUsage(start);
    return Math.round((user + system) / 1000);
  };
}
