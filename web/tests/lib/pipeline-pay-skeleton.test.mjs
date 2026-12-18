import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The Pipeline's pending-tab skeleton draws one cell per table column, so the
// pay column after score needs its own skeleton cell (loading-transition browser
// suite: skeleton cells must equal the header cells).
const skeletons = readFileSync(new URL("../../src/components/page-loading-skeletons.tsx", import.meta.url), "utf8");

test("the tracker-column skeleton has a pay cell after the score cell", () => {
  const body = skeletons.slice(skeletons.indexOf("export function PipelineTableRowsSkeleton"), skeletons.indexOf("export function", skeletons.indexOf("export function PipelineTableRowsSkeleton") + 1));
  assert.match(body, /h-5 w-12 rounded-full" \/><\/td>\s*\{trackerColumn && <td className="px-4 py-3 max-sm:hidden">/);
});
