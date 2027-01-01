import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../../src/components/pipeline-view.tsx", import.meta.url), "utf8");

test("the phone row stacks the role and the row number under the company", () => {
  assert.match(source, /<span className="block h-4 truncate text-xs font-normal text-muted sm:hidden">\{r\.role\}<\/span>/);
  assert.match(source, /<span className="block truncate text-\[11px\] font-normal text-faint tabular-nums sm:hidden">/);
});

test("the phone table drops the role, row number, and resume columns and the keyboard hint", () => {
  assert.match(source, /\(k === "tracker" \|\| k === "role"\) && "max-sm:hidden"/);
  assert.match(source, /font-medium max-sm:px-1\.5/);
  assert.match(source, /px-4 py-2\.5 font-medium max-sm:hidden">\{t\("resume"\)\}/);
  assert.match(source, /text-xs text-faint max-sm:hidden">\{t\("j and k move\./);
});

test("inverse: the table keeps its 44rem minimum only above the phone breakpoint", () => {
  assert.match(source, /"w-full text-sm sm:min-w-\[44rem\] min-\[1440px\]:table-fixed/);
  assert.doesNotMatch(source, /"w-full min-w-\[44rem\] text-sm min-\[1440px\]:table-fixed/);
});

test("the loading rows hide the columns the phone table hides", () => {
  const skeleton = readFileSync(new URL("../../src/components/page-loading-skeletons.tsx", import.meta.url), "utf8");
  assert.match(skeleton, /trackerColumn && <td className="px-4 py-3 max-sm:hidden"><Skeleton className="h-4 w-8"/);
  assert.match(skeleton, /\$\{trackerColumn \? " max-sm:hidden" : ""\}`\}><Skeleton className="h-4 w-40"/);
  assert.match(skeleton, /trackerColumn && <td className="px-4 py-3 max-sm:hidden"><Skeleton className="h-4 w-10"/);
});

test("the phone sort menu offers the two columns the phone table drops", () => {
  assert.match(source, /value: "tracker:-1"/);
  assert.match(source, /value: "role:1"/);
});

test("each phone date has its own place, so none is clipped by another", () => {
  assert.match(source, /block h-4 truncate[^>]*>\s*\{r\.postedAt \?/);
  assert.match(source, /<span className="shrink-0[^"]*">\{t\("Closes \{date\}"/);
});

test("the phone row keeps what the hidden role cell showed", () => {
  const phone = source.slice(source.indexOf('tabular-nums sm:hidden">'), source.indexOf("text-muted max-sm:hidden min-[1440px]:overflow-hidden"));
  assert.match(phone, /r\.closesAt/);
  assert.match(phone, /isReposted\(r\)/);
  assert.match(phone, /href=\{posting\}/);
});

// The windowed table measures one row and places the rest from it, so no phone
// row may gain a line or wrap one.
test("every phone row has the same lines, each on one line", () => {
  const view = readFileSync(new URL("../../src/components/pipeline-view.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(view, /\{\(isReposted\(r\) \|\| posting\) && \(\s*<span[^>]*sm:hidden/);
  assert.match(view, /className="block truncate text-\[11px\][^"]*sm:hidden"/);
  assert.match(view, /className="flex h-6 min-w-0 items-center gap-2[^"]*sm:hidden"/);
});

test("the posting date has Norwegian text", () => {
  const nb = readFileSync(new URL("../../src/lib/i18n/nb.mjs", import.meta.url), "utf8");
  assert.match(nb, /"Posted \{date\}": "Publisert \{date\}"/);
});
