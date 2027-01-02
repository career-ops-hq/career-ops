import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript, type Application } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { readTrackerFile } from "@/lib/core/tracker-files.mjs";
import { applicationRows } from "@/lib/tracker-table.mjs";

/**
 * The application a report page shows for number `n`, with the hash of its
 * tracker row. The delete dialog compares the hash with the row the CLI
 * previews, so a page left open cannot delete another application that ended up
 * alone on the number.
 *
 * Both come from one line of one read, so the hash is never another row's. The
 * hash is the core parser's, the one `tracker.mjs delete` prints. It is null
 * when the core reads another number in that line: the web reader does not join
 * the pieces of a note with a pipe in it, which can move the number.
 *
 * Call it only when trackerCanDelete() is true: an older core has no
 * trackerRowIdentity.
 */
export async function displayedRow(n: string): Promise<{ app: Application | null; rowIdentity: string | null }> {
  const none = { app: null, rowIdentity: null };
  if (!/^\d+$/.test(n)) return none;
  const root = careerOpsRoot();
  const content = readTrackerFile(root);
  if (content === null) return none;
  const target = Number(n);
  const shown = applicationRows(content, root, resolveCodeRoot(process.cwd(), process.env))
    .find(({ row }) => Number(row.n) === target);
  if (!shown) return none;
  const app = shown.row as unknown as Application;
  const parserUrl = pathToFileURL(rootScript("tracker-parse")).href;
  const { resolveColumns, parseTrackerRow, trackerRowIdentity } = await import(/* webpackIgnore: true */ parserUrl);
  const columns = resolveColumns(content.split("\n").map((line) => line.trim()));
  const row = parseTrackerRow(shown.line, columns);
  return { app, rowIdentity: row?.num === target ? trackerRowIdentity(row) : null };
}
