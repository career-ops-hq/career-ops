// Stop a scanner child at its deadline or when the request is aborted (#9444):
// SIGTERM first, so a --json scanner can flush its partial result, then SIGKILL
// after a grace period, so a wedged child can't hold the request open to the
// route's maxDuration. An already-aborted signal stops the child at once: its
// "abort" event has fired, and a listener added now would never run.
//
// Plain .mjs so tests/lib/child-stop.test.mjs can drive it with a stub child.

/**
 * @param {{ kill: (signal: NodeJS.Signals) => unknown }} child
 * @param {{ timeoutMs: number, signal?: AbortSignal, graceMs?: number }} opts
 * @returns {{ timedOut: () => boolean, dispose: () => void }} Call dispose once
 *   the child has settled: it clears both timers and the abort listener.
 */
export function stopChildOn(child, { timeoutMs, signal, graceMs = 5_000 }) {
  let timedOut = false;
  let disposed = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let hardKiller;
  /** @param {NodeJS.Signals} sig */
  const kill = (sig) => {
    try {
      child.kill(sig);
    } catch {
      /* already gone */
    }
  };
  const stop = () => {
    if (disposed || hardKiller) return;
    kill("SIGTERM");
    hardKiller = setTimeout(() => kill("SIGKILL"), graceMs);
  };
  const killer = setTimeout(() => {
    // Already stopping (an abort came first): the deadline passing during the
    // grace period does not make it a timeout.
    if (disposed || hardKiller) return;
    timedOut = true;
    stop();
  }, timeoutMs);
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();
  return {
    timedOut: () => timedOut,
    dispose() {
      disposed = true;
      clearTimeout(killer);
      if (hardKiller) clearTimeout(hardKiller);
      signal?.removeEventListener("abort", stop);
    },
  };
}
