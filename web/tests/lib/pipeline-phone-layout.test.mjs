import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../../src/components/pipeline-view.tsx", import.meta.url), "utf8");

test("the phone row stacks the role and the row number under the company", () => {
  assert.match(source, /<span className="block truncate text-xs font-normal text-muted sm:hidden">\{r\.role\}<\/span>/);
  assert.match(source, /<span className="block truncate text-\[11px\] font-normal text-faint tabular-nums sm:hidden">/);
});

test("the phone table drops the role, row number, and resume columns and the keyboard hint", () => {
  assert.match(source, /\(k === "tracker" \|\| k === "role" \|\| k === "pay"\) && "max-sm:hidden"/);
  assert.match(source, /font-medium max-sm:px-1\.5/);
  assert.match(source, /px-4 py-2\.5 font-medium max-sm:hidden">\{t\("resume"\)\}/);
  assert.match(source, /text-xs text-faint max-sm:hidden">\{t\("j and k move\./);
});

test("inverse: the table keeps its 44rem minimum only above the phone breakpoint", () => {
  assert.match(source, /"w-full text-sm sm:min-w-\[44rem\] min-\[1440px\]:table-fixed/);
  assert.doesNotMatch(source, /"w-full min-w-\[44rem\] text-sm min-\[1440px\]:table-fixed/);
});
