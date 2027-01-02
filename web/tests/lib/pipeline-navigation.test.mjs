import assert from "node:assert/strict";
import { test } from "node:test";
import { pipelineQuery, pipelineTab, pipelineTabCounts, rowOnPipelineTab, tabStripScrollLeft, trackerDetailHref, PIPELINE_TABS } from "../../src/lib/pipeline-navigation.mjs";
import { classifyLeaf } from "../../src/lib/pipeline-sankey.mjs";

test("direct report visits retain the default Pipeline destination", () => {
  assert.equal(pipelineQuery({}), "");
  assert.equal(pipelineQuery(""), "");
});

test("the client and server round trip every existing list filter", () => {
  const query = "tab=EVALUATED&view=kanban&min=3.5&sort=company&dir=1&q=Fixture";
  assert.equal(pipelineQuery(query), query);
  assert.equal(pipelineQuery(Object.fromEntries(new URLSearchParams(query))), query);
});

test("a row link uses the search typed now, even when the deferred link is still old", () => {
  assert.equal(trackerDetailHref("11", "tab=ALL&q=old", "new"), "/pipeline/11?tab=ALL&q=new");
  assert.equal(trackerDetailHref("11", "tab=ALL&q=old", ""), "/pipeline/11?tab=ALL");
  assert.equal(trackerDetailHref("a/b", "tab=ALL", "R&D"), "/pipeline/a%2Fb?tab=ALL&q=R%26D");
});

test("local typing overrides a stale URL search and an explicit clear removes it", () => {
  assert.equal(pipelineQuery("tab=ALL&q=old", "new"), "tab=ALL&q=new");
  assert.equal(pipelineQuery("tab=ALL&q=old", ""), "tab=ALL");
});

test("search punctuation and Unicode remain data, not query syntax", () => {
  const search = "R&D + C++ / Montréal 日本 #1?";
  const query = pipelineQuery("tab=ALL", search);
  assert.equal(new URLSearchParams(query).get("q"), search);
  assert.equal(pipelineQuery(Object.fromEntries(new URLSearchParams(query))), query);
  assert.equal(new URLSearchParams(query).get("tab"), "ALL");
});

test("only list filters travel back; no external or nested return destination", () => {
  assert.equal(pipelineQuery("tab=ALL&_rsc=abc&returnTo=https%3A%2F%2Fexample.com&from=%2Fconfig"), "tab=ALL");
});

test("repeated server search params use the same first value as the list", () => {
  assert.equal(pipelineQuery({ tab: ["ALL", "APPLIED"], q: ["first", "second"], dir: undefined }), "tab=ALL&q=first");
  assert.equal(pipelineQuery("tab=ALL&tab=APPLIED&q=first&q=second"), "tab=ALL&q=first");
});

test("empty filters do not introduce an empty query suffix", () => {
  assert.equal(pipelineQuery({ tab: "", min: undefined, q: [] }), "");
});

test("an unknown status has its own tab and is not counted as evaluated", () => {
  assert.equal(pipelineTab("other"), "OTHER");
  assert.equal(rowOnPipelineTab("Paused", "OTHER"), true);
  assert.equal(rowOnPipelineTab("Paused", "EVALUATED"), false);
  assert.equal(rowOnPipelineTab("Evaluated", "OTHER"), false);
  assert.equal(rowOnPipelineTab("Evaluated", "EVALUATED"), true);
  assert.equal(rowOnPipelineTab("Applied", "APPLIED"), true);
  assert.equal(rowOnPipelineTab("", "OTHER"), false);
  assert.equal(rowOnPipelineTab("", "DISCARDED"), true);
  const rows = ["Evaluated", "Applied", "Paused", ""];
  const stages = PIPELINE_TABS.filter((tab) => tab !== "INBOX" && tab !== "ALL" && tab !== "OTHER");
  const counted = stages.reduce((n, tab) => n + rows.filter((status) => rowOnPipelineTab(status, tab)).length, 0)
    + rows.filter((status) => rowOnPipelineTab(status, "OTHER")).length;
  assert.equal(counted, rows.length);
});

test("tabs read a status the way the Analytics sankey does", () => {
  assert.equal(rowOnPipelineTab("Not evaluated", "EVALUATED"), false);
  assert.equal(rowOnPipelineTab("Not evaluated", "OTHER"), true);
  assert.equal(rowOnPipelineTab("Aplicado 2026-08-20", "APPLIED"), true);
  assert.equal(rowOnPipelineTab("Aplicado 2026-08-20", "OTHER"), false);
  for (const status of ["Not evaluated", "Aplicado 2026-08-20", "Interview 2026-09-01", "**Rejected**", "Paused", "Evaluated", "SKIP", "", "—"]) {
    const otherLeaf = classifyLeaf({ n: 1, status }, []) === "other";
    assert.equal(rowOnPipelineTab(status, "OTHER"), otherLeaf, `${JSON.stringify(status)} OTHER tab vs sankey`);
  }
});

test("a selected tab scrolls inside the strip and a visible tab stays put", () => {
  const strip = { left: 100, right: 400 };
  assert.equal(tabStripScrollLeft(strip, { left: 40, right: 120 }, 80), 20);
  assert.equal(tabStripScrollLeft(strip, { left: 360, right: 460 }, 80), 140);
  assert.equal(tabStripScrollLeft(strip, { left: 120, right: 200 }, 80), 80);
});

test("pipelineTab falls back to INBOX and reads the first repeated value", () => {
  assert.deepEqual(
    [pipelineTab(undefined), pipelineTab(""), pipelineTab("FOO"), pipelineTab("applied"), pipelineTab(["INBOX", "APPLIED"]), pipelineTab(["foo", "ALL"])],
    ["INBOX", "INBOX", "INBOX", "APPLIED", "INBOX", "INBOX"],
  );
});

// pipelineTabCounts replaces the tab strip's per-tab row scans. It must agree
// with rowOnPipelineTab exactly, including the two cases a naive tally gets
// wrong: an unknown status is OTHER, and an EMPTY status tokenizes to DISCARDED
// rather than OTHER. These assert the two functions against each other over the
// same rows rather than against hand-written numbers, so neither can drift.
test("pipelineTabCounts agrees with rowOnPipelineTab on every tab", () => {
  const rows = [
    { status: "Evaluated" }, { status: "Evaluated" }, { status: "Applied" },
    { status: "Aplicado 2026-08-20" }, { status: "Interview" }, { status: "Offer" },
    { status: "Hired" }, { status: "Rejected" }, { status: "Discarded" },
    { status: "SKIP" }, { status: "Responded" }, { status: "Assessment" },
    { status: "Paused" }, { status: "" }, { status: "**Applied**" },
  ];
  const counts = pipelineTabCounts(rows);
  for (const tab of PIPELINE_TABS) {
    if (tab === "INBOX" || tab === "ALL") continue;
    const viaScan = rows.filter((r) => rowOnPipelineTab(r.status, tab)).length;
    assert.equal(counts.get(tab) ?? 0, viaScan, `tab ${tab}`);
  }
  let sum = 0;
  for (const value of counts.values()) sum += value;
  assert.equal(sum, rows.length, "every row is counted exactly once");
});

test("pipelineTabCounts puts an unknown status under OTHER and an empty one under DISCARDED", () => {
  const counts = pipelineTabCounts([{ status: "Paused" }, { status: "" }, { status: "Evaluated" }]);
  assert.equal(counts.get("OTHER"), 1);
  assert.equal(counts.get("DISCARDED"), 1);
  assert.equal(counts.get("EVALUATED"), 1);
});

test("pipelineTabCounts on no rows is an empty tally", () => {
  const counts = pipelineTabCounts([]);
  assert.equal(counts.size, 0);
  for (const tab of PIPELINE_TABS) assert.equal(counts.get(tab) ?? 0, 0);
});

test("the closed-postings toggle survives a trip to a row and back", () => {
  assert.equal(trackerDetailHref("11", "tab=ALL&closed=1", ""), "/pipeline/11?tab=ALL&closed=1");
  assert.equal(pipelineQuery("tab=ALL&closed=1"), "tab=ALL&closed=1");
});

test("an explicit empty sort survives the round trip so the list keeps score order", () => {
  assert.equal(pipelineQuery("tab=ALL&sort="), "tab=ALL&sort=");
  assert.equal(pipelineQuery({ sort: "" }), "sort=");
  assert.equal(pipelineQuery("tab=ALL"), "tab=ALL");
  assert.equal(pipelineQuery("tab=ALL&min="), "tab=ALL");
});
