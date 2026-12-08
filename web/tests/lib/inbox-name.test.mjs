// A row added from a pasted URL has no company or role (#8752). The inbox and
// the shortlist name it by host + path instead of rendering " · ".
//
// Run (from web/):  node --test tests/lib/inbox-name.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { inboxName, urlName } from "../../src/lib/inbox-name.mjs";

test("a named posting keeps its company and role", () => {
  assert.deepEqual(inboxName({ company: "Acme", role: "Engineer", url: "https://jobs.ashbyhq.com/acme/1" }), { company: "Acme", role: "Engineer" });
  assert.deepEqual(inboxName({ company: "Acme", role: "", url: "https://x.test/1" }), { company: "Acme", role: "" });
});

test("a URL-only posting is named by host and path, without the query", () => {
  assert.deepEqual(
    inboxName({ company: "", role: "", url: "https://www.linkedin.com/jobs/view/4012345678/?trk=x" }),
    { company: "linkedin.com/jobs/view/4012345678", role: "" },
  );
  assert.equal(urlName("https://jobs.ashbyhq.com/acme/1111"), "jobs.ashbyhq.com/acme/1111");
});

test("two URL-only postings on the same board get different names", () => {
  assert.notEqual(urlName("https://boards.greenhouse.io/acme/jobs/1"), urlName("https://boards.greenhouse.io/acme/jobs/2"));
});

test("text that is not a URL is shown as is", () => {
  assert.equal(urlName("not a url"), "not a url");
  assert.equal(urlName(""), "");
});
