import assert from "node:assert/strict";
import test from "node:test";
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

test("a reportless evaluation can only skip an existing pending inbox posting", () => {
  const trackedUrl = `${url}&utm_source=test`;
  const inbox = [{ url: trackedUrl, done: false }, { url: "https://example.test/job?req=999", done: false }];
  assert.equal(jobResultTargets({ input: url }, [], inbox).skipUrl, trackedUrl);
  assert.equal(jobResultTargets({ input: url }, [], [{ ...inbox[0], done: true }, inbox[1]]).skipUrl, null);
  assert.equal(jobResultTargets(run, [], inbox).skipUrl, null);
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
