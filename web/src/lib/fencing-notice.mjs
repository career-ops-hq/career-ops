// @ts-check
/**
 * fencing-notice.mjs — spot a fencing notice in a run-step label.
 *
 * Kept apart from cli-fencing.mjs because the worker card, a client component,
 * reads it. cli-fencing.mjs sits at the spawn boundary and imports
 * core/headless-launch.mjs, whose Node built-ins cannot go into a browser bundle.
 */

/** Stable fragments of the two notices fencingReport() writes, so the UI can spot either without re-deriving a sentence. */
export const UNFENCED_MARKER = "cannot be permission-restricted";
export const PARTIAL_MARKER = "is only partly restricted";

/**
 * Does this run-step label carry a fencing notice?
 *
 * For the worker card, which renders a sticky warning rather than letting
 * the notice scroll out of its single latest-step slot. A predicate rather than a
 * marker constant because there are two notice shapes, and a detector that
 * knows only one goes quietly stale the day the second is added.
 *
 * @param {string|undefined} label
 * @returns {boolean}
 */
export function isFencingNotice(label) {
  return typeof label === "string" && (label.includes(UNFENCED_MARKER) || label.includes(PARTIAL_MARKER));
}
