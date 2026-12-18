import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const page = readFileSync(join(root, "src/app/pipeline/page.tsx"), "utf8");
const view = readFileSync(join(root, "src/components/pipeline-view.tsx"), "utf8");

test("the Pipeline page passes the batch skip count to the header", () => {
  assert.match(page, /skippedCount=\{health\.scoring\.counts\.skipped\}/);
  assert.match(view, /skippedCount\?: number;/);
});

test("the header counts skipped postings apart from the inbox only when there are some", () => {
  assert.match(view, /skippedCount > 0\s*\?\s*t\("\{inbox\} in inbox · \{skipped\} skipped \(reason on each row\) · \{tracked\} tracked"\)/);
  assert.match(view, /skipped: <span className="tabular-nums">\{skippedCount\}<\/span>/);
});

test("inverse: with no skips the header keeps the plain inbox and tracked counts", () => {
  assert.match(view, /:\s*t\("\{inbox\} in inbox · \{tracked\} tracked"\)/);
  assert.doesNotMatch(view, /skipped: <span className="tabular-nums">\{inboxCount\}/);
});
