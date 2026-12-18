import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("the sidebar lists Salary right after Analytics", () => {
  const nav = read("../../src/lib/nav-items.ts");
  assert.match(nav, /href: "\/analytics"[^\n]*\n\s*\{ href: "\/salary", label: "Salary", icon: Banknote \}/);
});

test("the Salary page reads the tracker's pay rows and the profile target", () => {
  const page = read("../../src/app/salary/page.tsx");
  assert.match(page, /readCompRows\(\)/);
  assert.match(page, /readProfileComp\(\)/);
  assert.match(page, /<SalaryView rows=\{rows\} profile=\{profile\} \/>/);
});

test("Analytics links to the Salary page from its Compensation section", () => {
  assert.match(read("../../src/app/analytics/page.tsx"), /href="\/salary"/);
});

test("inverse: the Salary view says pay is never estimated and offers no estimate filter", () => {
  const view = read("../../src/components/salary-view.tsx");
  assert.match(view, /pay is never estimated/);
  assert.doesNotMatch(view, /label: "est/i);
});
