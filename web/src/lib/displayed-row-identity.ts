import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { readTrackerFile } from "@/lib/core/tracker-files.mjs";

/**
 * The hash of the tracker row a report page shows for number `n`: the first row
 * with that number, the one findApplication returns. The delete dialog compares
 * it with the row the CLI previews, so a page left open cannot delete another
 * application that ended up alone on the number.
 *
 * Uses the core's own parser, so the hash is the one `tracker.mjs delete`
 * prints. Call it only when trackerCanDelete() is true: an older core has no
 * trackerRowIdentity. Null when no row with that number can be parsed.
 */
export async function displayedRowIdentity(n: string): Promise<string | null> {
  const content = readTrackerFile(careerOpsRoot());
  if (content === null) return null;
  const parserUrl = pathToFileURL(rootScript("tracker-parse")).href;
  const { resolveColumns, parseTrackerRow, trackerRowIdentity } = await import(/* webpackIgnore: true */ parserUrl);
  const lines = content.split("\n").map((line) => line.trim());
  const columns = resolveColumns(lines);
  for (const line of lines) {
    const row = parseTrackerRow(line, columns);
    if (row?.num === Number(n)) return trackerRowIdentity(row);
  }
  return null;
}
