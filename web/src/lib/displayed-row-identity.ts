import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript, type Application } from "@/lib/career-ops";
import { readTrackerFile } from "@/lib/core/tracker-files.mjs";

/**
 * The hash of the tracker row a report page shows for `app`, or null when the
 * tracker's first row with that number is not the row the page shows. The
 * delete dialog compares it with the row the CLI previews, so a page left open
 * cannot delete another application that ended up alone on the number.
 *
 * Uses the core's own parser, so the hash is the one `tracker.mjs delete`
 * prints. The page read `app` earlier and through the web's reader, so its
 * cells are compared first: the tracker can change between the two reads, and
 * the two parsers can place the number differently in a row with a stray pipe.
 *
 * Call it only when trackerCanDelete() is true: an older core has no
 * trackerRowIdentity.
 */
export async function displayedRowIdentity(app: Application): Promise<string | null> {
  const content = readTrackerFile(careerOpsRoot());
  if (content === null) return null;
  const parserUrl = pathToFileURL(rootScript("tracker-parse")).href;
  const { resolveColumns, parseTrackerRow, trackerRowIdentity } = await import(/* webpackIgnore: true */ parserUrl);
  const lines = content.split("\n").map((line) => line.trim());
  const columns = resolveColumns(lines);
  const row = lines.map((line) => parseTrackerRow(line, columns)).find((candidate) => candidate?.num === Number(app.n));
  if (!row) return null;
  const shown = (["date", "company", "role", "report"] as const).every((field) => row[field] === app[field]);
  return shown ? trackerRowIdentity(row) : null;
}
