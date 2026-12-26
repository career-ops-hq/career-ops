// Which Explore run may still publish, and the transport each one owns (#9444).
// Starting a run or retiring it (a mode switch, a reset) aborts the previous
// run's request too, so the host stops its scan children instead of finishing
// work no one will read.
export function createRunOwner() {
  let current = 0;
  /** @type {AbortController | null} */
  let controller = null;
  const retire = () => {
    controller?.abort();
    controller = null;
  };
  return {
    start() {
      retire();
      current += 1;
      controller = new AbortController();
      return current;
    },
    invalidate() {
      retire();
      current += 1;
    },
    owns(token) {
      return token === current;
    },
    /** The current run's abort signal: it aborts when that run is retired. */
    signal() {
      return controller?.signal;
    },
  };
}
