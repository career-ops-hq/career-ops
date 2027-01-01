/**
 * Select feedback for a successful HTTP response from a manual scheduled run.
 * @param {{ summary?: { status?: string, message?: string, resumable?: boolean }, rolesFound?: number }} data
 * @returns {string}
 */
export function scheduledRunFeedback(data) {
  if (data.summary?.status === "stopped") {
    return data.summary.message || (data.summary.resumable
      ? "Scan incomplete. The next run continues this sweep."
      : "Scan stopped before it finished.");
  }
  return ` Completed! Found ${data.rolesFound || 0} matching roles.`;
}
