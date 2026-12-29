/** Issue codes that mean the form in front is not the one we filled: an answer was
 *  not read back, or the page itself moved on or was left alone. */
export const READBACK_ISSUE_CODES = new Set(["fill-mismatch", "required-empty", "fill-unverified", "box-changed", "page-moved", "submit-held", "submit-unblockable", "fill-ended"]);

/** Everything one fill reports about its own outcome, which the next one replaces. */
const FILL_ISSUE_CODES = new Set([...READBACK_ISSUE_CODES, "submit-stopped"]);

/**
 * The green "pre-filled" line is only true when the fill finished and every
 * read-back check passed. A wrong radio, an empty required field, or a
 * combobox we could not read keeps it off.
 *
 * @param {string | undefined} status
 * @param {{ code?: string }[] | undefined} issues
 */
export function showPrefilledBanner(status, issues) {
  if (status !== "done") return false;
  return !(issues || []).some((issue) => READBACK_ISSUE_CODES.has(issue?.code));
}

/**
 * What the fill reports about its outcome.
 *
 * @template {{ code?: string }} T
 * @param {T[] | undefined} issues
 * @returns {T[]}
 */
export function readbackIssues(issues) {
  return (issues || []).filter((issue) => FILL_ISSUE_CODES.has(issue?.code));
}

/** Drop an earlier read-back so a later fill or drive can replace it. */
export function withoutReadbackIssues(issues) {
  return (issues || []).filter((issue) => !FILL_ISSUE_CODES.has(issue?.code));
}
