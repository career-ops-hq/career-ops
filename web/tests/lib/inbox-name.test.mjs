// A row added from a pasted URL has no company or role (#8752). The inbox and
// the shortlist name it by host + path (+ posting id) instead of " · ".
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

test("two Indeed postings on the same path keep their jk apart", () => {
  assert.equal(urlName("https://www.indeed.com/viewjob?jk=abc123"), "indeed.com/viewjob?jk=abc123");
  assert.notEqual(urlName("https://www.indeed.com/viewjob?jk=abc123"), urlName("https://www.indeed.com/viewjob?jk=def456"));
  assert.equal(urlName("https://boards.greenhouse.io/acme?gh_jid=4567"), "boards.greenhouse.io/acme?gh_jid=4567");
  assert.equal(urlName("https://apply.careers.microsoft.com/careers?pid=101&domain=microsoft.com"), "apply.careers.microsoft.com/careers?pid=101");
  assert.notEqual(urlName("https://apply.careers.microsoft.com/careers?pid=101"), urlName("https://apply.careers.microsoft.com/careers?pid=102"));
  assert.equal(urlName("https://x.test/job?pid=abc"), "x.test/job");
  assert.equal(urlName("https://x.test/job?pid=12345"), "x.test/job");
});

test("only the posting id is shown: no tracking, email, token, login or fragment", () => {
  assert.equal(
    urlName("https://user:pw@www.indeed.com/viewjob?jk=abc123&utm_source=x&gclid=y&email=a%40b.test&token=secret123&tracking_id=t1&session_id=s1&refId=r1&ref=feed#top"),
    "indeed.com/viewjob?jk=abc123",
  );
  assert.equal(urlName("https://x.test/job?id=" + "a".repeat(41)), "x.test/job");
});

test("a Greenhouse embed token names the posting there, and nowhere else", () => {
  const embed = (t) => urlName(`https://boards.greenhouse.io/embed/job_app?for=acme&token=${t}`);
  assert.equal(embed("4567"), "boards.greenhouse.io/embed/job_app?token=4567");
  assert.notEqual(embed("4567"), embed("4568"));
  assert.equal(embed("secret123"), "boards.greenhouse.io/embed/job_app", "a non-numeric token stays hidden");
  assert.equal(urlName("https://boards.greenhouse.io/acme/apply?token=4567"), "boards.greenhouse.io/acme/apply");
  assert.equal(urlName("https://x.test/embed/job_app?token=4567"), "x.test/embed/job_app");
});

test("an AppliTrack posting keeps its numeric AppliTrackJobId", () => {
  const at = (id) => urlName(`https://www.applitrack.com/district/onlineapp/default.aspx?AppliTrackJobId=${id}&AppliTrackLayoutMode=detail&AppliTrackViewPosting=1`);
  assert.equal(at("101"), "applitrack.com/district/onlineapp/default.aspx?AppliTrackJobId=101");
  assert.notEqual(at("101"), at("102"));
  assert.equal(at("abc"), "applitrack.com/district/onlineapp/default.aspx");
});

test("a trailing dot on the Microsoft careers host still shows the pid", () => {
  assert.equal(urlName("https://apply.careers.microsoft.com./careers?pid=101"), "apply.careers.microsoft.com/careers?pid=101");
  assert.notEqual(urlName("https://apply.careers.microsoft.com./careers?pid=101"), urlName("https://apply.careers.microsoft.com./careers?pid=102"));
  assert.equal(urlName("https://x.test./job?pid=12345"), "x.test/job", "other hosts still hide pid");
});

test("a recognized posting fragment is shown; any other fragment is not", () => {
  const moka = (id) => urlName(`https://app.mokahr.com/social-recruitment/acme/1234#/job/${id}`);
  assert.equal(moka("abc-123"), "app.mokahr.com/social-recruitment/acme/1234#/job/abc-123");
  assert.notEqual(moka("abc-123"), moka("abc-124"));
  assert.equal(urlName("https://x.test/careers#!/jobs/77/"), "x.test/careers#/job/77");
  assert.equal(urlName("https://x.test/careers#detail/job/88?lang=en"), "x.test/careers#/job/88");
  assert.equal(urlName("https://x.test/careers#top"), "x.test/careers");
  assert.equal(urlName("https://x.test/careers#/job/" + "a".repeat(41)), "x.test/careers");
});

test("text that is not a URL is shown as is", () => {
  assert.equal(urlName("not a url"), "not a url");
  assert.equal(urlName(""), "");
});

test("the inbox names a URL-only row the same way in its skip notice, score job and keyword search", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../src/components/inbox/inbox-triage.tsx", import.meta.url), "utf8");
  assert.match(src, /t\("Skipped \{company\}", \{ company: inboxName\(job\)\.company \}\)/);
  assert.match(src, /t\("Could not skip \{company\}\. Please try Skip again\.", \{ company: inboxName\(job\)\.company \}\)/);
  assert.match(src, /t\("Score · \{company\}", \{ company: inboxName\(it\)\.company \}\)/);
  assert.match(src, /\$\{inboxName\(e\.job\)\.company\} \$\{e\.job\.role\}/);
});
