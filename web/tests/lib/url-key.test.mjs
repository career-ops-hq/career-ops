// Parity + regression tests for the web's normalizeUrl (posting-key) mirror.
// Imports the core and the web copy side-by-side so they can never drift, same
// pattern as normalize-text-key.test.mjs (#2369/#2666).
//
// Run:  node --test tests/lib/url-key.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJobKey as webCanonical, normalizeUrl as webKey } from "../../src/lib/core/url-key.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { canonicalJobKey: coreCanonical, normalizeUrl: coreKey } = await import(pathToFileURL(join(ROOT, "url-key.mjs")).href);

test("web mirror matches core on ordinary postings (https upgrade, hostname lowercase, trailing slash)", () => {
  const CASES = [
    "http://Boards.Greenhouse.io/acme/jobs/apply",
    "https://boards.greenhouse.io/acme/jobs/apply/",
    "https://jobs.example.com/role#applyNow",
  ];
  for (const input of CASES) {
    assert.equal(webKey(input), coreKey(input), `parity: ${input}`);
  }
});

test("web mirror strips the same tracking-param denylist as core, in the same sorted order", () => {
  const url = "https://boards.greenhouse.io/acme/jobs/apply?utm_source=li&gh_jid=4471829005&fbclid=xyz";
  assert.equal(
    webKey(url),
    "https://boards.greenhouse.io/acme/jobs/apply?gh_jid=4471829005",
  );
  assert.equal(webKey(url), coreKey(url));
});

test("two RETAINED (non-tracking) params in opposite input order sort to the same key, on both sides", () => {
  // A single retained param (the test above) never exercises keep.sort() —
  // there is nothing to order. This pins order-independence with two.
  const orderA = "https://boards.greenhouse.io/acme/jobs/apply?location=paris&gh_jid=4471829005&utm_source=li";
  const orderB = "https://boards.greenhouse.io/acme/jobs/apply?utm_source=li&gh_jid=4471829005&location=paris";
  const expected = "https://boards.greenhouse.io/acme/jobs/apply?gh_jid=4471829005&location=paris";
  assert.equal(webKey(orderA), expected);
  assert.equal(webKey(orderB), expected, "opposite input order must sort to the identical key");
  assert.equal(webKey(orderA), coreKey(orderA));
  assert.equal(webKey(orderB), coreKey(orderB));
});

test("the reported bug: two DIFFERENT Greenhouse postings (same host+path, distinct gh_jid) key DIFFERENTLY", () => {
  const jobA = "https://boards.greenhouse.io/acme/jobs/apply?gh_jid=4471829005";
  const jobB = "https://boards.greenhouse.io/acme/jobs/apply?gh_jid=5501203417";
  assert.notEqual(webKey(jobA), webKey(jobB), "two distinct openings collapsed to one dedup key");
  assert.equal(webKey(jobA), coreKey(jobA));
  assert.equal(webKey(jobB), coreKey(jobB));
});

test("Moka fragment-routed jobs keep distinct identity in both core and web keys", () => {
  const base = "https://app.mokahr.com/social-recruitment/high-flyer/140576";
  const jobA = `${base}#/job/7dcd6fde-84f1-4deb-890c-f1f275df0efc`;
  const jobB = `${base}#/job/0cc59b14-538d-4b5c-8c82-05482810576b`;
  assert.notEqual(webKey(jobA), webKey(jobB), "two distinct Moka openings collapsed to one web dedup key");
  assert.equal(webKey(jobA), coreKey(jobA));
  assert.equal(webKey(jobB), coreKey(jobB));
});

test("fragment promotion stays limited to recognized job routes", () => {
  const base = "https://app.mokahr.com/social-recruitment/high-flyer/140576";
  const job = `${base}#/job/abc-123`;
  const cases = [
    [`${job}?view=compact`, job, "fragment query state should not change job identity"],
    [`${base}#/job/abc-123/extra`, base, "unsupported route suffix must not be promoted"],
    ["https://example.com/tenant#apply", "https://example.com/tenant", "cosmetic fragments must not be promoted"],
  ];
  for (const [input, expectedInput, message] of cases) {
    assert.equal(webKey(input), webKey(expectedInput), message);
    assert.equal(webKey(input), coreKey(input), `root/web parity: ${input}`);
  }
});

test("generic hash-route jobs keep distinct identity in both core and web keys", () => {
  const base = "https://jobs.example.com/careers";
  const jobA = `${base}#/jobs/123`;
  const jobB = `${base}#/jobs/456`;
  assert.notEqual(webKey(jobA), webKey(jobB), "two distinct hash-route openings collapsed to one web dedup key");
  assert.equal(webKey(jobA), coreKey(jobA));
  assert.equal(webKey(jobB), coreKey(jobB));
});

test("RippleHire #detail/job/<id> fragment jobs keep distinct identity in both core and web keys", () => {
  const base = "https://acme.ripplehire.com/candidate/?token=t";
  const jobA = `${base}#detail/job/1001`;
  const jobB = `${base}#detail/job/1002`;
  assert.notEqual(webKey(jobA), webKey(jobB), "two distinct RippleHire openings collapsed to one web dedup key");
  assert.equal(webKey(jobA), coreKey(jobA));
  assert.equal(webKey(jobB), coreKey(jobB));
  assert.equal(webCanonical(jobA), coreCanonical(jobA), "canonical key parity (root url-key.mjs:952 path through normalizeUrl)");
  assert.equal(webCanonical(jobB), coreCanonical(jobB), "canonical key parity (root url-key.mjs:952 path through normalizeUrl)");
});

test("fragment language params keep case-insensitive parity between core and web", () => {
  const en = "https://jobs.example.com/careers#/jobs/123?Lang=en";
  const de = "https://jobs.example.com/careers#/jobs/123?Lang=de";
  assert.notEqual(webKey(en), webKey(de));
  assert.equal(webKey(en), webKey("https://jobs.example.com/careers#/jobs/123?lang=en"));
  assert.equal(webKey(en), coreKey(en), "root/web parity");
});

test("promoted fragment identity does not overwrite pre-existing internal comparison params", () => {
  const input = "https://jobs.example.com/careers?_career_ops_fragment_job_id=query-id#/jobs/hash-id";
  const expected = "https://jobs.example.com/careers?_career_ops_fragment_job_id=hash-id&_career_ops_fragment_job_id=query-id";
  assert.equal(webKey(input), expected);
  assert.equal(coreKey(input), expected);
});

test("host+pathname-only shape must not return (regression lock on the pre-fix canon())", () => {
  // The pre-fix canon() discarded the ENTIRE query string, so both of these
  // collapsed to "boards.greenhouse.io/acme/jobs/apply". If that shape comes
  // back, this fails loudly.
  const jobA = "https://boards.greenhouse.io/acme/jobs/apply?gh_jid=4471829005";
  const jobB = "https://boards.greenhouse.io/acme/jobs/apply?gh_jid=5501203417";
  assert.notEqual(webKey(jobA), "boards.greenhouse.io/acme/jobs/apply");
  assert.notEqual(webKey(jobB), "boards.greenhouse.io/acme/jobs/apply");
});

test("unparseable / non-http(s) input keys to '' on both sides (NO KEY IS NOT A KEY)", () => {
  for (const bad of ["not a url", "ftp://example.com/x", "", "   "]) {
    assert.equal(webKey(bad), "", `web: ${JSON.stringify(bad)}`);
    assert.equal(coreKey(bad), "", `core: ${JSON.stringify(bad)}`);
  }
  assert.equal(webKey(null), "");
  assert.equal(webKey(undefined), "");
});

test("web mirrors core normalization for a single trailing DNS root dot", () => {
  const cases = [
    ["https://jobs.example.com./role/123", "https://jobs.example.com/role/123"],
    ["http://Jobs.Example.COM./role/123?gh_jid=42&utm_source=demo", "https://jobs.example.com/role/123?gh_jid=42"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(webKey(input), expected, `web key for ${input}`);
    assert.equal(webKey(input), coreKey(input), `core/web parity for ${input}`);
  }

  // Avoid broad repairs: these spellings stay distinct from a valid host.
  const doubled = "https://jobs.example.com../role/123";
  assert.equal(webKey(doubled), coreKey(doubled));
  assert.notEqual(webKey(doubled), webKey("https://jobs.example.com/role/123"));
});

// postingLanguageKey / postingUrlRelation: the language rule What's New
// suppression compares posting URLs with (#5684). Cases are the core's own
// (tests/url-key.test.mjs, "postingLanguageKey() / postingUrlRelation()").
const {
  postingLanguageKey: coreLanguageKey,
  postingUrlRelation: coreRelation,
} = await import(pathToFileURL(join(ROOT, "url-key.mjs")).href);
const { postingLanguageKey: webLanguageKey, postingUrlRelation: webRelation } = await import(
  "../../src/lib/core/url-key.mjs"
);

test("web postingLanguageKey matches core: the language param leaves the key", () => {
  const CASES = [
    "https://acme.recruitee.com/o/qa-lead",
    "https://acme.recruitee.com/o/qa-lead?lang=de",
    "https://acme.jobs.personio.de/job/1?language=en-GB&utm_source=x",
    "https://jobs.example.com/j/1?Locale=fr_CA&id=7",
    "https://jobs.example.com/careers#/jobs/123?lang=en",
    "https://jobs.example.com/careers?lang=en#/jobs/123",
    "https://acme.ripplehire.com/candidate/?token=t#detail/job/1001?lang=en",
    "https://acme.ripplehire.com/candidate/?token=t#detail/job/1001?lang=en-US",
    "https://acme.recruitee.com/o/a?lang=zh-Hant",
    "https://acme.recruitee.com/o/a?lang=English%20(US)",
    "",
    "N/A",
    null,
    "local:jds/x.md",
  ];
  for (const input of CASES) {
    assert.deepEqual(webLanguageKey(input), coreLanguageKey(input), `parity: ${JSON.stringify(input)}`);
  }
  assert.deepEqual(webLanguageKey("https://acme.recruitee.com/o/qa-lead?lang=de"), {
    key: webKey("https://acme.recruitee.com/o/qa-lead"),
    language: "de",
    script: "",
  });
});

test("web postingUrlRelation matches core on every relation", () => {
  const R = "https://acme.recruitee.com/o/a";
  const U = (q) => `${R}?lang=${q}`;
  const CASES = [
    [R, "https://acme.recruitee.com/o/b", "distinct"],
    [R, "N/A", "no-key"],
    ["", R, "no-key"],
    [R, U("de"), "one-sided-language"],
    ["https://acme.jobs.personio.de/job/1?language=en", "https://acme.jobs.personio.de/job/1", "one-sided-language"],
    [U("zh-Hant"), U("zh-Hans"), "distinct"],
    [U("zh-TW"), U("zh-CN"), "distinct"],
    [U("sr-Latn"), U("sr-Cyrl"), "distinct"],
    [U("zh"), U("zh-Hant"), "same"],
    [U("de"), U("de-AT"), "same"],
    [U("pt-BR"), U("pt-PT"), "same"],
    [U("de"), U("en"), "distinct"],
    [U("en-GB"), U("en"), "same"],
    ["http://acme.recruitee.com/o/a/?utm_source=x", R, "same"],
    ["https://boards.greenhouse.io/acme/jobs/4001", "https://job-boards.greenhouse.io/acme/jobs/4001", "same"],
    ["https://boards.greenhouse.io/acme/jobs/4001", "https://careers.acme.example/jobs?gh_jid=4001", "same"],
    ["https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902", "https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902/apply", "same"],
    ["https://boards.greenhouse.io/acme/jobs/4001", "https://job-boards.greenhouse.io/acme/jobs/4002", "distinct"],
    ["https://careers.acme.example/job?ref=1", "https://careers.acme.example/job?ref=2", "distinct"],
    ["https://careers.acme.example/openings/AbC", "https://careers.acme.example/openings/abc", "distinct"],
    ["https://careers.acme.example/openings/123//", "https://careers.acme.example/openings/123", "distinct"],
    ["https://boards.greenhouse.io/acme/jobs/4001?ref=1", "https://boards.greenhouse.io/acme/jobs/4001?ref=2", "same"],
    ["https://acme.wd5.myworkdayjobs.com/External/job/Remote/Analyst_R1", "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Analyst_R1", "same"],
    ["https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Analyst_R1", "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Analyst_R2", "distinct"],
    ["https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Analyst_R1", "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Analyst_R1?source=LinkedIn", "same"],
    ["https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902", "https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902?lever-source%5B%5D=LinkedIn", "same"],
    ["https://careers-acme.icims.com/jobs/1234/analyst/job", "https://careers-acme.icims.com/jobs/1234/analyst/job?in_iframe=1", "same"],
    ["https://careers-acme.icims.com/jobs/1234/analyst/job", "https://careers-acme.icims.com/jobs/1234/Analyst/job?in_iframe=1", "distinct"],
    ["https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902", "https://jobs.lever.co/acme/5ac21346-8e0c-4494-8e7a-3eb92ff77902?team=sales", "distinct"],
  ];
  for (const [a, b, expected] of CASES) {
    assert.equal(webRelation(a, b), expected, `web: ${a} vs ${b}`);
    assert.equal(webRelation(a, b), coreRelation(a, b), `parity: ${a} vs ${b}`);
  }
});

test("a trailing slash does not collapse two fragment jobs", () => {
  assert.notEqual(
    webKey("https://jobs.example.com/careers#/job/111/"),
    webKey("https://jobs.example.com/careers#/job/222/"),
  );
  assert.equal(
    webKey("https://jobs.example.com/careers#/job/111/"),
    "https://jobs.example.com/careers?_career_ops_fragment_job_id=111",
  );
});

test("a hashbang does not collapse two fragment jobs", () => {
  assert.notEqual(
    webKey("https://jobs.example.com/careers#!/job/111"),
    webKey("https://jobs.example.com/careers#!/job/222"),
  );
  assert.equal(
    webKey("https://jobs.example.com/careers#!/job/111"),
    "https://jobs.example.com/careers?_career_ops_fragment_job_id=111",
  );
});

test("a language query on a #detail/job/<id> route is folded like the other fragment routes", () => {
  const base = "https://acme.ripplehire.com/candidate/?token=t#detail/job/1001";
  assert.equal(webRelation(`${base}?lang=en`, `${base}?lang=en-US`), "same");
  assert.equal(webRelation(`${base}?lang=en`, `${base}?lang=de`), "distinct");
  assert.equal(webRelation(`${base}?lang=en`, base), "one-sided-language");
  assert.equal(webRelation(`${base}?lang=en`, `${base}?lang=en-US`), coreRelation(`${base}?lang=en`, `${base}?lang=en-US`), "root/web parity");
});

test("a language query inside the fragment keeps two versions apart", () => {
  assert.equal(webRelation(
    "https://jobs.example.com/careers#/jobs/123?lang=en",
    "https://jobs.example.com/careers#/jobs/123?lang=de",
  ), "distinct");
});

test("web canonicalJobKey matches the CLI on Greenhouse, LinkedIn, and tracking variants", () => {
  const urls = [
    "https://boards.greenhouse.io/acme/jobs/8028783",
    "https://job-boards.eu.greenhouse.io/acme/jobs/8028783?gh_src=abc",
    "https://careers.acme.example/open?gh_jid=8028783&utm_source=li",
    "https://boards.greenhouse.io/acme/jobs/1?gh_jid=2",
    "https://www.linkedin.com/jobs/view/senior-engineer-at-hooli-4100000001",
    "https://www.linkedin.com/comm/jobs/view/4100000001/?trk=eml",
    "https://www.linkedin.com/jobs/search/?currentJobId=4100000001",
    "https://uk.indeed.com/viewjob?jk=abc123",
    "https://Jobs.Example.com/J/7?ref=li&source=alert&lever-origin=applied",
    "https://jobs.example.com/careers#/jobs/123",
    "local:jds/acme.md",
    "",
  ];
  for (const url of urls) {
    assert.equal(webCanonical(url), coreCanonical(url), url);
  }
  assert.equal(webCanonical("https://boards.greenhouse.io/acme/jobs/8028783"), "greenhouse:8028783");
  assert.notEqual(
    webCanonical("https://boards.greenhouse.io/acme/jobs/1"),
    webCanonical("https://boards.greenhouse.io/acme/jobs/2"),
  );
});

// The core's Microsoft cases (#7292): one requisition in both URL shapes is one
// posting, so the web reads a tracked Microsoft role as evaluated whichever
// shape the scan or the tracker carries.
test("web mirror keys one Microsoft requisition the same in both URL shapes, as core does", () => {
  const job = "https://apply.careers.microsoft.com/careers/job/1970000000000001";
  const pid = "https://apply.careers.microsoft.com/careers?pid=1970000000000001&domain=microsoft.com&hl=en&start=20";
  const other = "https://apply.careers.microsoft.com/careers/job/1970000000000002";
  const tagged = "https://apply.careers.microsoft.com/careers/job/1970000000000001?gh_jid=42";
  const results = "https://apply.careers.microsoft.com/careers?start=0&sort_by=timestamp";
  const lookalike = "https://careers.example.com/careers/job/42";
  for (const url of [job, pid, other, tagged, results, lookalike, "https://apply.careers.microsoft.com./careers/job/1970000000000001"]) {
    assert.equal(webKey(url), coreKey(url), `normalizeUrl parity: ${url}`);
    assert.equal(webCanonical(url), coreCanonical(url), `canonicalJobKey parity: ${url}`);
  }
  assert.equal(webKey(job), webKey(pid));
  assert.equal(webRelation(job, pid), "same");
  assert.equal(webRelation(job, pid), coreRelation(job, pid));
  assert.equal(webRelation(pid, other), "distinct");
  assert.notEqual(webCanonical(tagged), "greenhouse:42");
});

test('a hash-route posting is one posting in every language', () => {
  // A single-page careers site keeps its route in the hash, so the language sits
  // inside the fragment where the query-param loop never looked (#9832).
  const en = webCanonical('https://jobs.example.com/careers#/jobs/123?lang=en');
  const de = webCanonical('https://jobs.example.com/careers#/jobs/123?lang=de');
  const plain = webCanonical('https://jobs.example.com/careers#/jobs/123');
  assert.equal(en, plain);
  assert.equal(de, plain);
  assert.notEqual(de, webCanonical('https://jobs.example.com/careers#/jobs/124?lang=de'));
});

test("web keys the part after the # exactly as core does", async () => {
  const core = await import(pathToFileURL(join(ROOT, "url-key.mjs")).href);
  const web = await import("../../src/lib/core/url-key.mjs");
  const URLS = [
    "https://careers.acme.example/#/position/101",
    "https://careers.acme.example/#/position/202",
    "https://careers.acme.example/#!/position/101/",
    "https://careers.acme.example/?utm_source=x#/position/101",
    "https://careers.acme.example/#/jobs/101",
    "https://careers.acme.example/#/jobs/detail?id=101",
    "https://careers.acme.example/#/jobs/detail?id=202",
    "https://careers.acme.example/#/jobs/detail?utm_source=x&id=101",
    "https://careers.acme.example/#/jobs/detail?id=101&lang=de",
    "https://careers.acme.example/#/jobs/detail?lang=de",
    "https://careers.acme.example/#/jobs/101?tab=a",
    "https://careers.acme.example/#/jobs/%zz",
    "https://careers.acme.example/#/",
    "https://careers.acme.example/",
    "https://careers.acme.example/index.html",
    "https://careers.acme.example/#/position/101/?utm_source=x",
    "https://careers.acme.example/#/position/101?lang=de",
    "https://careers.acme.example/#/position?b=2&id=101",
    "https://careers.acme.example/#/position/101?source=LinkedIn",
    "https://careers.acme.example/#/position?ref=101",
    "https://careers.acme.example/#/position?ref=202",
    "https://careers.acme.example/#/jobs/detail?id=101&src=Indeed",
    "https://careers.acme.example/#/jobs/data-engineer",
    "https://careers.acme.example/#/jobs/data-engineer?source=LinkedIn",
    "https://careers.acme.example/#id=101",
    "https://careers.acme.example/#utm_source=x",
    "https://acme.example/jobs/data-engineer#apply",
    "https://acme.example/jobs/123#/apply",
    "https://acme.example/v2/careers#/data-engineer",
    "https://acme.example/v2/careers#/office-manager",
    "https://acme.example/careers#backend",
    "https://acme.example/careers#frontend",
    "https://acme.example/jobs/123#apply",
    "https://acme.example/jobs/data-engineer#:~:text=Remote",
    "https://acme.example/?gh_jid=9001#/position/101",
    "https://acme.ripplehire.com/candidate/?token=t#detail/job/1001",
    "https://www.linkedin.com/jobs/view/4100000001/#top",
    "https://jobs.lever.co/acme/6f1e2d3c-1111-2222-3333-444455556666/apply#step2",
    "https://acme.recruitee.com/o/data-engineer#description",
    "https://careers-acme.icims.com/jobs/1234/analyst/job#section-2",
    "https://jobs.lever.co./acme/6f1e2d3c-1111-2222-3333-444455556666#step-2",
    "", "N/A", "local:jds/acme.md", null,
  ];
  for (const a of URLS) {
    assert.equal(web.postingIdentityKey(a), core.postingIdentityKey(a), `identity: ${a}`);
    assert.equal(web.canonicalJobKey(a), core.canonicalJobKey(a), `canonical: ${a}`);
    assert.deepEqual(web.postingLanguageKey(a), core.postingLanguageKey(a), `language: ${a}`);
    for (const b of URLS) assert.equal(web.postingUrlRelation(a, b), core.postingUrlRelation(a, b), `${a} vs ${b}`);
  }
  assert.equal(web.postingUrlRelation(URLS[0], URLS[1]), "distinct");
  assert.notEqual(web.postingIdentityKey(URLS[0]), web.postingIdentityKey(URLS[1]));
});
