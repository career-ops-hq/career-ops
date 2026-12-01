import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const frame = read("components/page-frame.tsx");
const pipeline = read("components/pipeline-view.tsx");

test("wide pages grow to 1800px and reading pages stay on the 1152px cap", () => {
  assert.match(frame, /default:\s*"max-w-6xl"/);
  assert.match(frame, /wide:\s*"max-w-\[1800px\] min-\[2560px\]:max-w-\[2400px\]"/);
  // The Page width toggle (globals.css) only widens the standard max-w classes.
  assert.match(frame, /reading:\s*"max-w-5xl"/);
  assert.match(frame, /data-page-frame=\{width\}/);
  assert.match(frame, /px-4 py-6 sm:px-6 sm:py-8 max-sm:pb-24/);
  assert.match(pipeline, /<PageFrame width="wide">/);
  assert.match(read("components/analytics-view.tsx"), /<PageFrame width="wide">/);
  for (const rel of [
    "components/explore/explorer-view.tsx",
    "components/scheduled-jobs-view.tsx",
    "app/documents/page.tsx",
    "app/explore/loading.tsx",
    "app/scheduled-scans/loading.tsx",
    "components/page-loading-skeletons.tsx",
  ]) {
    assert.match(read(rel), /pageFrameWidthClass\.wide/, rel);
  }
  // One width for the whole report page: every section shares the frame's cap.
  const report = read("components/report-view.tsx");
  assert.match(report, /<PageFrame width="reading">/);
  assert.doesNotMatch(report, /max-w-4xl|max-w-\[1600px\]/);
  assert.match(read("components/followups/followups-view.tsx"), /<PageFrame width="wide">/);
  assert.doesNotMatch(read("components/followups/followups-view.tsx"), /max-w-none/);
  assert.match(read("app/cv/loading.tsx"), /max-w-6xl/);
});

test("pipeline company and role use the wide row and the date cell stays put", () => {
  assert.match(pipeline, /min-\[1440px\]:table-fixed/);
  assert.match(pipeline, /min-w-\[44rem\]/);
  assert.match(pipeline, /max-w-64 truncate min-\[1440px\]:min-w-0 min-\[1440px\]:flex-1 min-\[1440px\]:max-w-none" title=\{company\.label\}/);
  assert.match(pipeline, /max-w-72 truncate min-\[1440px\]:min-w-\[8rem\] min-\[1440px\]:flex-1 min-\[1440px\]:max-w-none" title=\{r\.role\}/);
  assert.match(pipeline, /max-\[1439px\]:shrink-0 items-center gap-1 text-xs text-brand-text hover:underline min-\[1440px\]:max-w-\[40%\] min-\[1440px\]:min-w-0 min-\[1440px\]:overflow-hidden/);
  assert.match(pipeline, /min-\[1440px\]:min-w-0 min-\[1440px\]:truncate/);
  assert.match(pipeline, /\[&_th:nth-child\(6\)\]:w-\[14rem\]/);
  assert.match(pipeline, /\[data-status-confirm\]/);
  assert.match(read("components/status-select.tsx"), /flex min-w-0 max-w-full flex-nowrap items-center gap-2/);
  assert.match(read("components/status-select.tsx"), /min-w-0 truncate/);
  assert.match(read("components/status-select.tsx"), /min-w-0 max-w-\[calc\(100%-2\.5rem\)\]/);
  assert.match(pipeline, /<td className="whitespace-nowrap px-4 py-3 text-muted">/);
  assert.match(read("components/status-select.tsx"), /inline \? "flex basis-full whitespace-normal" : "inline-flex"/);
  assert.match(pipeline, /<td className="hidden whitespace-nowrap px-4 py-3 text-faint tabular-nums lg:table-cell">\{r\.date\}<\/td>/);
});
