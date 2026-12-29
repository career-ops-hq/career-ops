// What's New must not resurface a posting the CLI already triaged on a
// processed (`- [x]`) row of data/pipeline.md (#9162).
//
// /api/whats-new hid a scan-history row only when its status was
// skipped*/expired or when it matched a tracker row (evaluatedKeys). A triage
// FAIL, a pre-screen skip, a "below the bar" PASS or a duplicate writes NO
// tracker row: its only record is the processed line, so the posting was
// listed as "new" for the whole window. On the reporter's install every card
// on Home had already been triaged in the CLI.
//
// Run:  node --test tests/lib/whats-new-processed-urls.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { postingIdentityKey } from "../../src/lib/core/url-key.mjs";
import { processedUrlKeys } from "../../src/lib/whats-new-suppression.mjs";

const keys = (...lines) => processedUrlKeys(lines.join("\n"));

test("each processed row shape the CLI writes gives up its posting URL", () => {
  // The three rows from the issue. The first two carry the URL the scan row
  // does; the third keeps one in its note (next test).
  const got = keys(
    "## Processed",
    "- [x] #-- | https://boards.example.com/jobs/1 | Acme | Senior PM | skipped (triage FAIL 2.6/5: domain)",
    "- [x] ~~https://jobs.example.com/abc | Globex | TPM~~ — skipped: triage FAIL 1.5/5",
  );
  assert.deepEqual([...got].sort(), ["https://boards.example.com/jobs/1", "https://jobs.example.com/abc"]);
});

test("a URL in the row's note counts: the aggregator listing evaluated at the employer's URL", () => {
  // AGENTS.md "Aggregator Listings": the CLI evaluates the employer's own page
  // and the aggregator URL lives only in the note. The tracker's company and
  // role can differ from the scan row's (brand name vs legal entity), so the
  // company + role key misses it and only the note URL can suppress it.
  const got = keys(
    "- [x] #143 | https://jobs.example.com/789 | Initech | Head of Product | 3.6/5 | PDF ✅ — via LinkedIn https://www.linkedin.com/jobs/view/42/",
  );
  assert.equal(got.has("https://www.linkedin.com/jobs/view/42"), true);
  assert.equal(got.has("https://jobs.example.com/789"), true);
});

test("an open [ ] row and a blocked [!] row are not processed", () => {
  // `- [!]` is a posting the web inbox still has to show (it needs the user);
  // an open row is not triaged. Neither may hide a scan row.
  const got = keys(
    "## Pending",
    "- [ ] https://boards.example.com/jobs/1 | Acme | Senior PM",
    "- [!] https://boards.example.com/jobs/2 — JD unavailable; paste text or provide employer URL",
  );
  assert.equal(got.size, 0);
});

test("the core's URL key folds the cosmetic differences away", () => {
  // The scan row and the pipeline row are written at different times: a
  // tracking parameter, a trailing slash or a capital checkbox must not make
  // one posting read as two.
  const got = keys(
    "- [X] https://boards.example.com/jobs/1/?utm_source=newsletter",
    "- [x] https://boards.example.com/jobs/2/",
  );
  assert.equal(got.has("https://boards.example.com/jobs/1"), true);
  assert.equal(got.has("https://boards.example.com/jobs/2"), true);
});

test("a CRLF file and an indented row still parse", () => {
  // data/ is gitignored, so the repo's eol=lf policy does not reach a user's
  // pipeline.md written on Windows.
  const got = processedUrlKeys("  - [x] https://boards.example.com/jobs/1 | Acme | Senior PM\r\n");
  assert.equal(got.has("https://boards.example.com/jobs/1"), true);
});

test("a URL followed by punctuation or wrapped in a link still keys", () => {
  const got = keys(
    "- [x] https://boards.example.com/jobs/1 | Acme | PM | note: see (https://boards.example.com/jobs/2).",
    "- [x] https://boards.example.com/jobs/3 | Acme | PM | note: <https://boards.example.com/jobs/4>",
  );
  for (const url of [
    "https://boards.example.com/jobs/1",
    "https://boards.example.com/jobs/2",
    "https://boards.example.com/jobs/3",
    "https://boards.example.com/jobs/4",
  ]) {
    assert.equal(got.has(url), true, url);
  }
});

test("a markdown link in the note names its destination, not the label", () => {
  // A note can link the listing instead of pasting it. Read as one bare token,
  // label and destination are glued together by `](` and no URL can be keyed.
  const got = keys(
    "- [x] #12 | https://jobs.example.com/789 | Initech | PM | note: [the listing](https://www.linkedin.com/jobs/view/42/)",
  );
  assert.equal(got.has("https://www.linkedin.com/jobs/view/42"), true);
  assert.equal(got.has("https://jobs.example.com/789"), true);
  assert.equal([...got].some((key) => key.includes("](")), false, "the glued label+destination token is not a key");
});

test("a destination with balanced parentheses is keyed whole", () => {
  // `…/jobs/abc(def)` is one URL. Stopping at the first `)` keys `…/abc(def`,
  // which matches no scan row, so the posting stays listed.
  const got = keys(
    "- [x] #14 | https://jobs.example.com/789 | Initech | PM | note: [listing](https://boards.example.com/jobs/abc(def))",
  );
  assert.equal(got.has("https://boards.example.com/jobs/abc(def)"), true);
  assert.equal([...got].some((key) => key.endsWith("abc(def")), false, "the destination is not cut at the first )");
});

test("a trailing tilde on an unwrapped row is part of the URL", () => {
  // `~~…~~` wraps the WHOLE entry; it is not a decoration on a URL. Taking the
  // markers off an unwrapped row would key /jobs/abc — a different posting
  // from the /jobs/abc~~ the row actually names.
  const got = keys("- [x] https://boards.example.com/jobs/abc~~ | Acme | PM");
  assert.equal(got.has("https://boards.example.com/jobs/abc~~"), true);
  assert.equal(got.has("https://boards.example.com/jobs/abc"), false);
});

test("a token that is not a URL is dropped, not keyed to the empty string", () => {
  // An empty key would match any scan row whose URL also failed to key.
  const got = keys("- [x] https:// | Acme | PM");
  assert.equal(got.size, 0);
});

test("no pipeline text at all is an empty set", () => {
  assert.equal(processedUrlKeys("").size, 0);
  assert.equal(processedUrlKeys(null).size, 0);
});

test("a processed job does not hide another job that differs only after the #", () => {
  const link = (id) => `https://careers.acme.example/#/position/${id}`;
  const got = keys(`- [x] ${link(101)} | Acme | Data Engineer`);
  assert.equal(got.has(postingIdentityKey(link(101))), true);
  assert.equal(got.has(postingIdentityKey(link(202))), false);
});
