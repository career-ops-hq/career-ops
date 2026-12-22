// Single-flight gate for the beta "Report a bug" pill.
//
// collect() takes about a second (0.9-1.5 s in the report), and the pill gives
// no feedback while it runs, so a second click is a natural reaction. Each
// click used to start its own openReport(): its own collect(), its own
// findSimilar() GitHub search, its own setOpen(true). Closing the dialog then
// let the next pending open show it again — the dialog reopened itself after
// Escape or Cancel (#9723).
//
// The gate lets the first click through and ignores every click that lands
// while it is still open. A false from tryBegin is not an error: it is the
// click being dropped on purpose.
//
// Plain .mjs (same pattern as issue-search.mjs): the suite imports it with no
// build step and no DOM.

/**
 * @typedef {object} OpenGate
 * @property {() => boolean} tryBegin  true for the one caller allowed to open, false while it is running
 * @property {() => void} end          release the gate — call it in a finally, so a failed collect() does not wedge the pill
 * @property {() => boolean} isOpening
 */

/** @returns {OpenGate} */
export function createOpenGate() {
  let opening = false;
  return {
    tryBegin() {
      if (opening) return false;
      opening = true;
      return true;
    },
    end() {
      opening = false;
    },
    isOpening() {
      return opening;
    },
  };
}
