import assert from "node:assert/strict";
import test from "node:test";
import { extractTrackerReportLinks } from "../../../tracker-parse.mjs";
import { jobResultTargets } from "../../src/lib/job-result-actions.mjs";

const url = "https://example.test/job?req=123";
const run = { input: url, reportN: 41 };
const application = { n: "7", report: "[report](../reports/041-fixture.md)", status: "Evaluated" };

test("a saved evaluation opens the linked tracker row rather than a colliding report number", () => {
  const unrelated = { n: "041", report: "[041](../reports/050-another.md)", status: "Evaluated" };
  assert.deepEqual(jobResultTargets(run, [application, unrelated], []), {
    posting: url, reportId: "7", discard: application, skipUrl: null,
  });
  assert.equal(jobResultTargets(run, [unrelated], []).reportId, null);
  assert.equal(jobResultTargets(run, [], []).reportId, "41");
});

test("an ambiguous tracker row never receives the worker's decision", () => {
  for (const duplicate of [{ ...application, n: "007" }, { ...application, n: "8" }]) {
    const targets = jobResultTargets(run, [application, duplicate], []);
    assert.equal(targets.reportId, null);
    assert.equal(targets.discard, null);
  }
  const duplicateNumber = { ...application, n: "007", report: "" };
  assert.equal(jobResultTargets(run, [application, duplicateNumber], []).discard, null);
});

test("worker report identity agrees with the core's local-target validation", () => {
  const references = new Map([
    ["041-fixture.md", true],
    ["reports/041-fixture.md", true],
    ["../reports/041-fixture-(remote).md", true],
    ["<../reports/041-fixture extra.md>", true],
    ["https://example.test/reports/041-other.md", false],
    ["<HTTP://example.test/041-other.md>", false],
    ["//example.test/041-other.md", false],
    ["ssh+git://example.test/041-other.md", false],
    ["file:///reports/041-other.md", false],
  ]);
  for (const [target, local] of references) {
    const app = { ...application, report: `[999](${target})` };
    assert.equal(extractTrackerReportLinks(app.report).some((link) => link.target === run.reportN), local, target);
    assert.equal(jobResultTargets(run, [app], []).discard, local ? app : null, target);
    assert.equal(jobResultTargets(run, [app], []).reportId, local ? app.n : "41", target);
  }
});

test("UNC paths and reservation files do not identify a completed worker report", () => {
  for (const target of [String.raw`\\\\server\reports\041-other.md`, "../reports/041-RESERVED.md"]) {
    const app = { ...application, report: `[report](${target})` };
    const targets = jobResultTargets(run, [app], []);
    assert.equal(targets.discard, null, target);
    assert.equal(targets.reportId, "41", target);
  }
});

test("a reportless evaluation can only skip an existing pending inbox posting", () => {
  const trackedUrl = `${url}&utm_source=test`;
  const inbox = [{ url: trackedUrl, done: false }, { url: "https://example.test/job?req=999", done: false }];
  assert.equal(jobResultTargets({ input: url }, [], inbox).skipUrl, trackedUrl);
  assert.equal(jobResultTargets({ input: url }, [], [{ ...inbox[0], done: true }, inbox[1]]).skipUrl, null);
  assert.equal(jobResultTargets(run, [], inbox).skipUrl, null);
});

test("quick skip requires one pending normalized URL and writes its exact source URL", () => {
  const first = { url: `${url}&utm_source=first`, done: false };
  const second = { url: `${url}&utm_source=second`, done: false };
  assert.equal(jobResultTargets({ input: url }, [], [first, second]).skipUrl, null);
  assert.equal(jobResultTargets({ input: url }, [], [first, first]).skipUrl, null);
  assert.equal(jobResultTargets({ input: url }, [], [{ ...first, done: true }, second]).skipUrl, second.url);
});

test("local or malformed inputs never become external posting links, and decided rows cannot be discarded again", () => {
  for (const input of ["local:jds/fixture.md", "javascript:alert(0)", "https://"]) {
    assert.equal(jobResultTargets({ input }, [], []).posting, "");
  }
  for (const status of ["Applied", "Discarded", ""]) {
    const targets = jobResultTargets(run, [{ ...application, status }], []);
    assert.equal(targets.reportId, "7");
    assert.equal(targets.discard, null);
  }
});

test("report query and fragment suffixes cannot select a different tracker row", () => {
  for (const suffix of ["#section/050-other.md", "?section=/050-other.md"]) {
    const app = { ...application, report: `[report](../reports/041-fixture.md${suffix})` };
    assert.deepEqual(extractTrackerReportLinks(app.report).map((link) => link.target), [41]);
    assert.equal(jobResultTargets(run, [app], []).discard, app);
    assert.equal(jobResultTargets({ ...run, reportN: 50 }, [app], []).discard, null);
  }
});

test("quick skip finds the pending job by the part after the #", () => {
  const link = (id) => `https://careers.acme.example/#/position/${id}`;
  const inbox = [{ url: link(101), done: false }, { url: link(202), done: false }];
  assert.equal(jobResultTargets({ input: link(202) }, [], inbox).skipUrl, link(202));
  assert.equal(jobResultTargets({ input: link(202) }, [], [inbox[0]]).skipUrl, null, "never another job's link");
});
