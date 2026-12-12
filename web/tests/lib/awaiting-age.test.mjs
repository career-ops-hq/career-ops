// Age and still-open facts for the Today page's "Awaiting your decision" cards,
// and the rule that a closed posting stays listed but sorts last.
//
// Run:  node --test tests/lib/awaiting-age.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { wholeDaysSince, awaitingAge, ageLabels } from "../../src/lib/home/awaiting-age.mjs";
import { pickAwaitingDecision, groupAwaiting } from "../../src/lib/home/awaiting.mjs";

const TODAY = "2026-11-23";
const scoreOf = (s) => {
  const m = String(s).match(/(\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : NaN;
};

test("wholeDaysSince counts calendar days and rejects bad input", () => {
  assert.equal(wholeDaysSince("2026-11-23", TODAY), 0);
  assert.equal(wholeDaysSince("2026-11-20", TODAY), 3);
  assert.equal(wholeDaysSince("2026-02-28", "2026-03-01"), 1);
  assert.equal(wholeDaysSince("", TODAY), null);
  assert.equal(wholeDaysSince("2026-13-01", TODAY), null);
  assert.equal(wholeDaysSince("2026-12-01", TODAY), null, "a future date is not an age");
});

test("found and posted days come from stored dates; a missing posting date stays unknown", () => {
  const age = awaitingAge({ firstSeen: "2026-11-20", postedAt: "" }, TODAY);
  assert.equal(age.foundDays, 3);
  assert.equal(age.postedDays, null);
  assert.equal(awaitingAge(null, TODAY).foundDays, null);
});

test("open state: checked open, closed by verdict, closed by close date, never checked", () => {
  assert.deepEqual(awaitingAge({ check: { result: "active", day: "2026-11-21" } }, TODAY).open, { state: "open", checkedDays: 2 });
  assert.equal(awaitingAge({ check: { result: "expired", day: "2026-11-22" } }, TODAY).open.state, "closed");
  assert.equal(awaitingAge({ check: { result: "active", day: "2026-11-21" } }, TODAY, "2026-11-22").open.state, "closed");
  assert.equal(awaitingAge({ check: { result: "active", day: "2026-11-21" } }, TODAY, "2026-11-23").open.state, "open", "closing today is still open");
  assert.deepEqual(awaitingAge({}, TODAY).open, { state: "unchecked", checkedDays: null });
});

test("labels read plainly", () => {
  const l = ageLabels(awaitingAge({ firstSeen: "2026-11-22", postedAt: "2026-11-10", check: { result: "active", day: "2026-11-23" } }, TODAY));
  assert.deepEqual(l, { found: "Found 1 day ago", posted: "Posted 13 days ago", open: "Open, checked today", stale: "" });
  const u = ageLabels(awaitingAge({}, TODAY));
  assert.deepEqual(u, { found: "Found: unknown", posted: "Posted: unknown", open: "Not checked", stale: "" });
  assert.equal(ageLabels(awaitingAge({ postedAt: TODAY, check: { result: "expired", day: TODAY } }, TODAY)).open, "Closed, checked today");
  assert.equal(ageLabels(awaitingAge({ check: { result: "expired", day: "2026-11-21" } }, TODAY)).open, "Closed, checked 2 days ago");
  assert.equal(ageLabels(awaitingAge({ check: { result: "active", day: "2026-11-21" } }, TODAY, "2026-11-22")).open, "Closed", "a close date has no check day");
  assert.equal(ageLabels(awaitingAge({}, TODAY, "2026-11-22")).open, "Closed");
  assert.equal(ageLabels(awaitingAge({ postedAt: TODAY }, TODAY)).posted, "Posted today");
});

test("a closed posting stays listed but sorts after every open one", () => {
  const rows = [
    { n: "1", date: "2026-11-01", score: "4.9/5", status: "Evaluated" },
    { n: "2", date: "2026-11-01", score: "3.0/5", status: "Evaluated" },
    { n: "3", date: "2026-11-01", score: "4.0/5", status: "Evaluated" },
  ];
  const closed = (r) => r.n === "1";
  assert.deepEqual(pickAwaitingDecision(rows, scoreOf, 6, closed).map((r) => r.n), ["3", "2", "1"]);
  assert.deepEqual(pickAwaitingDecision(rows, scoreOf, 2, closed).map((r) => r.n), ["3", "2"], "closed rows are the first cut by the limit");
  assert.deepEqual(pickAwaitingDecision(rows, scoreOf).map((r) => r.n), ["1", "3", "2"], "no closedOf keeps the old order");
});

test("closed postings render after every open group, whatever their score", () => {
  const rows = [
    { n: "1", date: "2026-11-01", score: "4.9/5", status: "Evaluated" },
    { n: "2", date: "2026-11-01", score: "3.0/5", status: "Evaluated" },
    { n: "3", date: "2026-11-01", score: "", status: "Evaluated" },
  ];
  const closed = (r) => r.n === "1";
  const groups = groupAwaiting(pickAwaitingDecision(rows, scoreOf, 6, closed), () => undefined, closed);
  assert.deepEqual(groups.map(([label, g]) => [label, g.map((r) => r.n)]), [
    ["Below the apply line", ["2"]],
    ["Not scored yet", ["3"]],
    ["Closed", ["1"]],
  ]);
  assert.deepEqual(groupAwaiting(rows).map(([label]) => label), ["Recommended", "Below the apply line", "Not scored yet"], "no closedOf keeps the old groups");
});

test("agesByUrl gives every listing found, posted, and open facts, and never guesses a missing one", async () => {
  const { agesByUrl } = await import("../../src/lib/home/awaiting-age.mjs");
  const facts = {
    "https://a.example/1": { firstSeen: "2026-11-20", postedAt: "2026-11-10", check: { result: "active", day: "2026-11-22" } },
    "https://a.example/2": { firstSeen: "2026-11-21", postedAt: "", check: { result: "expired", day: "2026-11-22" } },
  };
  const ages = agesByUrl(["https://a.example/1", "https://a.example/2", "https://a.example/3"], (url) => facts[url] ?? null, TODAY);
  assert.deepEqual(ages["https://a.example/1"], { foundDays: 3, postedDays: 13, open: { state: "open", checkedDays: 1 }, stale: false, staleAfter: 60 });
  assert.equal(ages["https://a.example/2"].open.state, "closed");
  assert.equal(ages["https://a.example/2"].postedDays, null);
  assert.deepEqual(ages["https://a.example/3"], { foundDays: null, postedDays: null, open: { state: "unchecked", checkedDays: null }, stale: false, staleAfter: 60 });
});

test("an uncertain check shows its reason and day instead of Not checked", () => {
  const age = awaitingAge({ check: { result: "uncertain", day: "2026-11-23", reason: "insufficient_content" } }, TODAY);
  assert.deepEqual(age.open, { state: "uncertain", checkedDays: 0, reason: "insufficient_content" });
  assert.equal(ageLabels(age).open, "Uncertain (insufficient content), checked today");
  assert.equal(ageLabels(awaitingAge({ check: { result: "uncertain", day: "2026-11-21" } }, TODAY)).open, "Uncertain (unconfirmed), checked 2 days ago");
});

test("a posting older than the threshold is stale; a closed one never is", () => {
  // The Block card: found 105 days ago, posted 193 days ago.
  const block = awaitingAge({ firstSeen: "2026-08-10", postedAt: "2026-05-14" }, TODAY, "", 30);
  assert.equal(block.postedDays, 193);
  assert.equal(block.stale, true);
  assert.equal(ageLabels(block).stale, "Stale: over 30 days old");
  assert.equal(awaitingAge({ postedAt: "2026-10-24" }, TODAY, "", 30).stale, false, "30 days is not over 30");
  assert.equal(awaitingAge({ firstSeen: "2026-09-01" }, TODAY).stale, true, "no posted date: the first sighting is a lower bound");
  assert.equal(awaitingAge({ postedAt: "2026-09-01" }, TODAY, "", 0).staleAfter, 60, "an invalid threshold falls back to 60");
  assert.equal(awaitingAge({ postedAt: "2026-05-14", check: { result: "expired", day: TODAY } }, TODAY, "", 30).stale, false);
  assert.equal(awaitingAge({}, TODAY).stale, false);
});

test("a posted day one ahead of today (UTC evening skew) reads as posted today", () => {
  assert.equal(awaitingAge({ postedAt: "2026-11-24" }, TODAY).postedDays, 0);
  assert.equal(ageLabels(awaitingAge({ postedAt: "2026-11-24" }, TODAY)).posted, "Posted today");
  assert.equal(awaitingAge({ postedAt: "2026-11-25" }, TODAY).postedDays, null, "two days ahead stays unknown");
  assert.equal(awaitingAge({ firstSeen: "2026-11-24" }, TODAY).foundDays, null, "found day is not clamped");
});
