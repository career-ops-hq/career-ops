// What to tell the user when a tracker row went but its report stayed.
//
// Its own module, with no Node imports: the delete panel is a client component,
// and the fs-bearing orphan-report.mjs must not be pulled into the browser
// bundle through a string helper. Plain .mjs so node --test covers every reason.
//
// Every sentence starts from the fact that the row is already gone: the delete
// succeeded, its control went with the row, and the user must never be asked to
// repeat it.

/**
 * @param {unknown} reason - The route's `reportRemoveReason`.
 * @param {string[]} [files] - The reports that stayed. More than one gets the
 *   plural sentence, because a deleted row can link a report from more than one
 *   cell and the CLI names only the Report cell.
 * @returns {string} An i18n key with the `{n}` and `{file}` placeholders. For
 *   the plural case `{file}` is the comma-joined list.
 */
export function reportLeftMessage(reason, files = []) {
  if (Array.isArray(files) && files.length > 1) return "Application #{n} was removed. These reports were kept: {file}.";
  switch (reason) {
    case "missing":
      return "Application #{n} was removed. Its report file ({file}) was already gone.";
    case "changed":
      return "Application #{n} was removed. Its report link changed while you were confirming, so {file} was left on disk.";
    case "in-use":
      return "Application #{n} was removed. {file} is still linked from another row, so it was kept.";
    case "no-permission":
      return "Application #{n} was removed, but {file} could not be deleted: the file is not writable by this process.";
    case "tracker-unreadable":
      return "Application #{n} was removed. Your tracker could not be read afterwards, so {file} was kept. Delete it from your reports folder if nothing else uses it.";
    case "kept-others":
      return "Application #{n} was removed and its report was deleted. These reports from the same row are still on disk: {file}.";
    case "outside-reports":
      return "Application #{n} was removed. {file} is not a report inside your reports folder, so it was left alone.";
    default:
      return "Application #{n} was removed, but its report file ({file}) could not be deleted. You can delete it from your reports folder.";
  }
}

/**
 * What the panel does once the route answers. Kept out of the component so the
 * unticked path can be pinned by a test.
 *
 * - The box was unticked: nothing was asked for, so the page leaves for the
 *   pipeline exactly as it did before this feature, whatever stayed on disk.
 * - The box was ticked and the report stayed: say why, and name the files.
 * - The box was ticked, the report went, but the row linked others: a neutral
 *   sentence, because nothing failed.
 *
 * @param {{ removeReport: boolean, reportRemoved?: boolean, reportRemoveReason?: unknown, reportsKept?: unknown, orphan?: string | null }} result
 * @returns {{ navigate: true } | { panel: { reason: string, files: string[] } }}
 */
export function deleteOutcome({ removeReport, reportRemoved, reportRemoveReason, reportsKept, orphan }) {
  const kept = Array.isArray(reportsKept) ? reportsKept.filter((value) => typeof value === "string") : [];
  if (!removeReport) return { navigate: true };
  if (!reportRemoved) {
    return {
      panel: {
        reason: typeof reportRemoveReason === "string" ? reportRemoveReason : "unlink-failed",
        files: kept.length ? kept : orphan ? [orphan] : [],
      },
    };
  }
  if (kept.length) return { panel: { reason: "kept-others", files: kept } };
  return { navigate: true };
}
