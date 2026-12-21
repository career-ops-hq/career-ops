import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const careerOps = readFileSync(new URL("../../src/lib/career-ops.ts", import.meta.url), "utf8");
const row = readFileSync(new URL("../../src/components/inbox/triage-row.tsx", import.meta.url), "utf8");

// A board that gives no posting date leaves postedAt empty. The first-seen day
// stands in for sorting and the freshness filter, but the age chip must say it
// is the day the scan found the posting: a 2020 requisition found today read
// "today", as if it were posted today.
test("an inbox job that borrows its scan date as postedAt is flagged", () => {
  assert.match(careerOps, /postedFromScan\?: boolean/);
  assert.match(careerOps, /j\.postedAt \? j : \{ \.\.\.j, postedAt: scanDates\.get\(j\.url\), postedFromScan: scanDates\.has\(j\.url\) \}/);
});

test("the age chip is built by ageChipText from the scan flag", () => {
  assert.match(row, /ageChipText\(t, ago, job\.postedFromScan, postingAge\?\.foundDays != null\)/);
});

test("the age chip never prints a scan date bare", () => {
  assert.doesNotMatch(row, /\{ago && <span>\{ago\}<\/span>\}/);
});
