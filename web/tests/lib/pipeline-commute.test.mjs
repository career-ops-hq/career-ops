import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COMMUTE_LIMITS,
  COMMUTE_PARAMS,
  commuteByRow,
  commuteFilterFromParams,
  commuteFor,
  commuteLabel,
  commutePasses,
  parseCommuteTsv,
} from "../../src/lib/pipeline-commute.mjs";
import { pipelineQuery } from "../../src/lib/pipeline-navigation.mjs";
import { trackerEmptyPresentation, trackerEmptyState } from "../../src/lib/tracker-empty-state.mjs";

// The header the plugin writes (career-ops-plugin-commute lib/core.mjs COLS).
const HEAD = "url\tlocation\tprecision\tlat\tlon\tkm\tmin\tchecked\tfactor";
const row = (url, location, precision, min) => [url, location, precision, "52.5", "13.4", "", min, "2026-11-30", "1"].join("\t");

const TSV = [
  HEAD,
  row("https://jobs.example.com/a", "Berlin", "address", "25"),
  row("https://jobs.example.com/b", "Remote", "remote", ""),
  row("https://jobs.example.com/c", "Atlantis", "unknown", ""),
  row("https://jobs.example.com/d", "Potsdam", "city", ""),
  row("https://jobs.example.com/e", "Hamburg", "poi", "45"),
].join("\n");

const params = (query) => new URLSearchParams(query);

test("minutes, remote and unknown rows read the way the plugin wrote them", () => {
  const index = parseCommuteTsv(TSV);
  assert.equal(index.error, null);
  assert.equal(commuteFor(index, "https://jobs.example.com/a"), 25);
  assert.equal(commuteFor(index, "https://jobs.example.com/b"), "remote");
  assert.equal(commuteFor(index, "https://jobs.example.com/c"), null, "precision unknown");
  assert.equal(commuteFor(index, "https://jobs.example.com/d"), null, "located but no route: empty min");
  assert.equal(commuteFor(index, "https://jobs.example.com/zzz"), null, "no row");
  assert.equal(commuteFor(index, ""), null);
});

test("the column shows minutes, Remote, or nothing", () => {
  assert.equal(commuteLabel(25), "25 min");
  assert.equal(commuteLabel(0), "0 min");
  assert.equal(commuteLabel("remote"), "Remote");
  assert.equal(commuteLabel(null), "");
  assert.equal(commuteLabel(undefined), "");
});

test("columns are found by name, so a reordered header still reads", () => {
  const index = parseCommuteTsv("min\tprecision\turl\n30\tcity\thttps://jobs.example.com/a\n\tremote\thttps://jobs.example.com/b\n");
  assert.equal(commuteFor(index, "https://jobs.example.com/a"), 30);
  assert.equal(commuteFor(index, "https://jobs.example.com/b"), "remote");
});

test("a tracking parameter or a trailing slash still finds the row", () => {
  const index = parseCommuteTsv([HEAD, row("https://boards.greenhouse.io/acme/jobs/123?gh_jid=123", "Berlin", "address", "18")].join("\n"));
  assert.equal(commuteFor(index, "https://boards.greenhouse.io/acme/jobs/123?gh_jid=123&utm_source=x"), 18);
  const slash = parseCommuteTsv([HEAD, row("https://jobs.example.com/role/", "Berlin", "address", "12")].join("\n"));
  assert.equal(commuteFor(slash, "https://jobs.example.com/role"), 12);
});

test("an exact URL wins over another row with the same canonical key", () => {
  const index = parseCommuteTsv([
    HEAD,
    row("https://jobs.example.com/role?utm_source=a", "Berlin", "address", "10"),
    row("https://jobs.example.com/role", "Berlin", "address", "20"),
  ].join("\n"));
  assert.equal(commuteFor(index, "https://jobs.example.com/role?utm_source=a"), 10);
  assert.equal(commuteFor(index, "https://jobs.example.com/role"), 20);
});

test("a row computed for another location is stale and reads as unknown", () => {
  const index = parseCommuteTsv(TSV);
  assert.equal(commuteFor(index, "https://jobs.example.com/a", "Munich"), null);
  assert.equal(commuteFor(index, "https://jobs.example.com/a", "berlin "), 25, "case and spacing are not a move");
  assert.equal(commuteFor(index, "https://jobs.example.com/a", ""), 25, "no Location column: nothing to compare");
  assert.equal(commuteFor(index, "https://jobs.example.com/a", "—"), 25, "an empty cell is no location");
  assert.equal(commuteFor(index, "https://jobs.example.com/b", "Lisbon"), null, "a remote row for a posting that moved on site");
});

test("malformed rows are unknown and never throw", () => {
  const index = parseCommuteTsv([
    HEAD,
    "https://jobs.example.com/short",
    row("https://jobs.example.com/neg", "Berlin", "address", "-5"),
    row("https://jobs.example.com/word", "Berlin", "address", "soon"),
    row("https://jobs.example.com/inf", "Berlin", "address", "Infinity"),
    row("", "Berlin", "address", "10"),
    "\t\t\t",
    row("https://jobs.example.com/frac", "Berlin", "address", "12.6"),
  ].join("\r\n"));
  assert.equal(index.error, null);
  for (const url of ["short", "neg", "word", "inf"]) assert.equal(commuteFor(index, `https://jobs.example.com/${url}`), null, url);
  assert.equal(commuteFor(index, "https://jobs.example.com/frac"), 13);
  assert.equal(index.byUrl.has(""), false);
});

test("the last row for a URL wins, as in the plugin's own reader", () => {
  const index = parseCommuteTsv([HEAD, row("https://jobs.example.com/a", "Berlin", "address", "50"), row("https://jobs.example.com/a", "Berlin", "address", "35")].join("\n"));
  assert.equal(commuteFor(index, "https://jobs.example.com/a"), 35);
});

test("an empty file is a plugin with nothing computed yet, not an error", () => {
  for (const text of ["", "\n\n", "﻿"]) {
    const index = parseCommuteTsv(text);
    assert.equal(index.error, null);
    assert.equal(index.byUrl.size, 0);
  }
  const headerOnly = parseCommuteTsv(`﻿${HEAD}\n`);
  assert.equal(headerOnly.error, null);
  assert.equal(headerOnly.byUrl.size, 0);
});

test("a file that is not the plugin's says so instead of reading as all unknown", () => {
  const index = parseCommuteTsv("company\tminutes\nAcme\t20\n");
  assert.match(index.error ?? "", /data\/commute\.tsv/);
  assert.equal(index.byUrl.size, 0);
  assert.match(parseCommuteTsv("url\tlocation\nhttps://x.example/a\tBerlin\n").error ?? "", /no url and min/);
});

test("tracker rows join by their URL cell, then by the report's URL", () => {
  const index = parseCommuteTsv(TSV);
  const asked = [];
  const out = commuteByRow(
    [
      { n: "1", url: "https://jobs.example.com/a", location: "Berlin" },
      { n: "2", url: "[posting](https://jobs.example.com/b)", location: "" },
      { n: "3", url: "", location: "" },
      { n: "4", url: "https://jobs.example.com/c", location: "" },
      { n: "5", url: "https://jobs.example.com/a", location: "Munich" },
      { n: "6", url: "—", location: "" },
    ],
    index,
    (app) => {
      asked.push(app.n);
      return app.n === "3" ? "https://jobs.example.com/e" : "";
    },
  );
  assert.deepEqual(out, { 1: 25, 2: "remote", 3: 45 });
  assert.deepEqual(asked, ["3", "6"], "reports are read only for rows without a URL cell");
});

test("an empty index reads no report at all", () => {
  let asked = 0;
  assert.deepEqual(commuteByRow([{ n: "1", url: "" }], parseCommuteTsv(""), () => { asked += 1; return ""; }), {});
  assert.equal(asked, 0);
});

test("the filter reads its limit and both toggles from the URL", () => {
  assert.deepEqual(commuteFilterFromParams(params("")), { max: null, remote: true, unknown: true });
  assert.deepEqual(commuteFilterFromParams(params("commute=45")), { max: 45, remote: true, unknown: true });
  assert.deepEqual(commuteFilterFromParams(params("commute=45&noremote=1")), { max: 45, remote: false, unknown: true });
  assert.deepEqual(commuteFilterFromParams(params("commute=45&nounknown=1")), { max: 45, remote: true, unknown: false });
  assert.deepEqual(commuteFilterFromParams(params("commute=0")), { max: 0, remote: true, unknown: true });
  for (const bad of ["-5", "abc", "4.5", "", "1e3", "99999"]) {
    assert.equal(commuteFilterFromParams(params(`commute=${bad}`)).max, null, bad);
  }
  assert.equal(commuteFilterFromParams(params("noremote=0")).remote, true, "only 1 turns remote off");
});

test("a limit keeps rows at or under it and drops rows over it", () => {
  const f = { max: 30, remote: true, unknown: true };
  assert.equal(commutePasses(29, f), true);
  assert.equal(commutePasses(30, f), true, "the limit itself passes");
  assert.equal(commutePasses(31, f), false);
  assert.equal(commutePasses(0, { ...f, max: 0 }), true);
  assert.equal(commutePasses(1, { ...f, max: 0 }), false);
});

test("remote and unknown rows pass or not, each on its own toggle", () => {
  const cases = [
    [{ remote: true, unknown: true }, true, true],
    [{ remote: false, unknown: true }, false, true],
    [{ remote: true, unknown: false }, true, false],
    [{ remote: false, unknown: false }, false, false],
  ];
  for (const [toggles, remote, unknown] of cases) {
    const f = { max: 30, ...toggles };
    assert.equal(commutePasses("remote", f), remote, JSON.stringify(toggles));
    assert.equal(commutePasses(null, f), unknown, JSON.stringify(toggles));
    assert.equal(commutePasses(undefined, f), unknown, JSON.stringify(toggles));
    assert.equal(commutePasses(20, f), true, "a known time ignores both toggles");
  }
});

test("with no limit every row passes, whatever the toggles say", () => {
  const f = { max: null, remote: false, unknown: false };
  for (const cell of [5, 500, "remote", null, undefined]) assert.equal(commutePasses(cell, f), true);
});

test("the select's presets are whole minutes in ascending order", () => {
  assert.ok(COMMUTE_LIMITS.every((n, i) => Number.isInteger(n) && n > 0 && (i === 0 || n > COMMUTE_LIMITS[i - 1])));
});

test("the commute filter survives the trip to a report and back", () => {
  const query = "tab=ALL&min=4&commute=45&noremote=1&nounknown=1&sort=score&dir=-1";
  const kept = new URLSearchParams(pipelineQuery(query));
  for (const key of COMMUTE_PARAMS) assert.equal(kept.get(key), new URLSearchParams(query).get(key), key);
  assert.equal(kept.get("min"), "4");
  assert.equal(kept.get("tab"), "ALL");
});

test("a commute limit that empties the table names it and offers to clear it", () => {
  const state = trackerEmptyState({ tabLabel: "Applied", query: "", minScore: null, matchesInAll: 0, maxCommute: 30 });
  assert.deepEqual(state, { kind: "over-commute" });
  assert.deepEqual(trackerEmptyPresentation(state, { tabLabel: "Applied", query: "", minScore: null, maxCommute: 30 }), {
    heading: "No Applied applications within a 30 min commute",
    actions: [{ id: "clear-commute", label: "Clear commute filter" }],
  });
  const both = trackerEmptyState({ tabLabel: null, query: "", minScore: 4, matchesInAll: 0, maxCommute: 15 });
  assert.deepEqual(trackerEmptyPresentation(both, { tabLabel: null, query: "", minScore: 4, maxCommute: 15 }), {
    heading: "No applications within a 15 min commute at score 4.0 or higher",
    actions: [{ id: "clear-commute", label: "Clear commute filter" }, { id: "clear-min", label: "Clear score filter" }],
  });
});

test("a search miss under a commute limit offers both ways to undo it", () => {
  const state = trackerEmptyState({ tabLabel: null, query: "Beta", minScore: null, matchesInAll: 0, maxCommute: 45 });
  assert.deepEqual(trackerEmptyPresentation(state, { tabLabel: null, query: "Beta", minScore: null, maxCommute: 45 }), {
    heading: "No matches for “Beta” within a 45 min commute",
    actions: [{ id: "clear-search", label: "Clear search" }, { id: "clear-commute", label: "Clear commute filter" }],
  });
  assert.deepEqual(trackerEmptyPresentation(state, { tabLabel: null, query: "Beta", minScore: 4.5, maxCommute: 45 }).actions.map((a) => a.id), ["clear-search", "clear-min", "clear-commute"]);
});
