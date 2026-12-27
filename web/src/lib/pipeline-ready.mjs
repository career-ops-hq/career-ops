/**
 * Why an action must wait for the client's pipeline snapshot, or null. The
 * snapshot starts empty, and an empty inbox reads as "nothing left to score".
 *
 * @param {string} actionId
 * @param {{ loaded: boolean, failed: boolean }} pipeline
 * @returns {string | null}
 */
export function pipelineWait(actionId, { loaded, failed }) {
  if (actionId !== "backfillScores" || loaded) return null;
  return failed ? "Could not load the pipeline. Reload the page and try again." : "Still loading the pipeline. Try again in a moment.";
}
