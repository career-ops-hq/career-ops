import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../../src/components/pipeline-view.tsx", import.meta.url), "utf8");

// The phone row has no column header, so a bare date reads as the posting date.
// The tracker date is the evaluation day: a posting from 2020 evaluated in
// 2026 showed 2026.
test("the phone row names the tracker date as the evaluation day", () => {
  assert.match(source, /r\.date \? ` · \$\{t\("Evaluated on \{date\}", \{ date: r\.date \}\)\}` : ""/);
});

test("inverse: the phone row never prints the tracker date bare", () => {
  assert.doesNotMatch(source, /r\.date \? ` · \$\{r\.date\}` : ""/);
});

// A phone row with a posting date names it, so the evaluation day and the
// posting day are not confused.
test("the phone row also shows the posting date when the row has one", () => {
  assert.match(source, /r\.postedAt \? ` · \$\{t\("Posted \{date\}", \{ date: r\.postedAt \}\)\}` : ""/);
});

test("inverse: the phone row never prints the posting date bare", () => {
  assert.doesNotMatch(source, /r\.postedAt \? ` · \$\{r\.postedAt\}` : ""/);
});
