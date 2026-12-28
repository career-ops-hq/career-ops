// Tests for the row shapes the core writes to data/pipeline.md that the web
// reader used to drop or corrupt (#9162, points 2 to 4).
//
// `lib/pipeline-md.mjs` already reads `- [!]` rows (parsePipelineEntry with
// `failed: true`) and struck-out `~~…~~` rows. The web reader had its own row
// regex that accepted only `[ ]` and `[x]`, so:
//
//   - a `- [!]` blocked row, the one row that is waiting on the user, never
//     reached the inbox at all;
//   - a trailing ` — note` stayed glued to the last cell, so
//     `posted: 2026-11-06 — needs_confirmation: agency` failed the date check
//     and the row lost its posting date;
//   - a struck-out row parsed to nothing, so no web reader could see its URL.
//
// Run:  node --test tests/lib/pipeline-table-blocked.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInbox } from "../../src/lib/pipeline-table.mjs";

const URL = "https://jobs.example.com/abc";

test("a blocked - [!] row reaches the reader, with its note", () => {
  const jobs = parseInbox(`- [!] ${URL} — JD unavailable; paste text or provide employer URL`);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].failed, true);
  assert.equal(jobs[0].done, false);
  assert.equal(jobs[0].url, URL);
  assert.equal(jobs[0].note, "JD unavailable; paste text or provide employer URL");
});

test("a blocked row keeps its company and role", () => {
  const jobs = parseInbox(`- [!] ${URL} | Initech | Head of Product — JD unavailable`);
  assert.equal(jobs[0].failed, true);
  assert.equal(jobs[0].url, URL);
  assert.equal(jobs[0].company, "Initech");
  assert.equal(jobs[0].role, "Head of Product");
  assert.equal(jobs[0].note, "JD unavailable");
});

test("a note after a label no longer eats the posted date", () => {
  const jobs = parseInbox(
    `- [ ] ${URL} | Initech | Head of Product | Remote | posted: 2026-11-06 — needs_confirmation: agency`,
  );
  assert.equal(jobs[0].postedAt, "2026-11-06");
  assert.equal(jobs[0].location, "Remote");
  assert.equal(jobs[0].note, "needs_confirmation: agency");
});

test("a struck-out row is read, with its reason as the note", () => {
  const jobs = parseInbox(`- [x] ~~${URL} | Globex | TPM~~ — skipped: triage FAIL 1.5/5`);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].expired, true);
  assert.equal(jobs[0].done, true);
  assert.equal(jobs[0].url, URL);
  assert.equal(jobs[0].company, "Globex");
  assert.equal(jobs[0].role, "TPM");
  assert.equal(jobs[0].note, "skipped: triage FAIL 1.5/5");
});

test("a processed row still reads its URL, score and PDF flag", () => {
  const jobs = parseInbox(
    `- [x] #143 | ${URL} | Initech | Head of Product | 3.6/5 | PDF ✅ — via LinkedIn https://www.linkedin.com/jobs/view/42/`,
  );
  assert.equal(jobs[0].url, URL);
  assert.equal(jobs[0].company, "Initech");
  assert.equal(jobs[0].role, "Head of Product");
  assert.equal(jobs[0].done, true);
  assert.equal(jobs[0].expired, undefined);
});

test("a dash inside a cell before the last separator is not a note", () => {
  const jobs = parseInbox(`- [ ] ${URL} | Acme — Labs | Engineer`);
  assert.equal(jobs[0].company, "Acme — Labs");
  assert.equal(jobs[0].role, "Engineer");
  assert.equal(jobs[0].note, undefined);
});

test("rows that carried none of these shapes keep the shape they had", () => {
  const bare = parseInbox(`- [ ] ${URL}`);
  assert.deepEqual(bare[0], {
    done: false,
    url: URL,
    company: "",
    role: "",
    location: undefined,
    compensation: undefined,
    postedAt: undefined,
  });
  const full = parseInbox(`- [ ] ${URL} | Acme | Engineer | Remote`);
  assert.deepEqual(full[0], {
    done: false,
    url: URL,
    company: "Acme",
    role: "Engineer",
    location: "Remote",
    compensation: undefined,
    postedAt: undefined,
  });
});

test("an evaluated row's score and PDF flag are not read as location and pay", () => {
  const jobs = parseInbox(`- [x] #143 | ${URL} | Initech | Head of Product | 3.6/5 | PDF ✅`);
  assert.equal(jobs[0].company, "Initech");
  assert.equal(jobs[0].role, "Head of Product");
  assert.equal(jobs[0].location, undefined);
  assert.equal(jobs[0].compensation, undefined);
  assert.equal(jobs[0].score, "3.6/5");
  assert.equal(jobs[0].pdf, true);
});

test("a company actually named PDF something is still the company", () => {
  const jobs = parseInbox(`- [ ] ${URL} | PDF Solutions | Engineer`);
  assert.equal(jobs[0].company, "PDF Solutions");
  assert.equal(jobs[0].role, "Engineer");
  assert.equal(jobs[0].pdf, undefined);
});

// ── Review round ─────────────────────────────────────────────────────
test('a localized blocked row with an ASCII dash still yields its URL', () => {
  const jobs = parseInbox(`- [!] ${URL} -- Error: login required`);
  assert.equal(jobs[0].url, URL);
  assert.equal(jobs[0].failed, true);
  assert.equal(jobs[0].note, "Error: login required");
});

test('a markdown-link posting cell on a blocked row is read as the URL', () => {
  const jobs = parseInbox(`- [!] [posting](${URL}) | Acme | Engineer`);
  assert.equal(jobs[0].url, URL);
  assert.equal(jobs[0].company, "Acme");
});

test('an open struck-out row is not left in the pending list', () => {
  const jobs = parseInbox(`- [ ] ~~${URL} | Acme | Engineer~~ — offer closed`);
  assert.equal(jobs[0].done, true);
  assert.equal(jobs[0].expired, true);
  assert.equal(jobs[0].note, "offer closed");
});

test('the PDF flag carries its own state, and a rank rationale keeps its dash', () => {
  const no = parseInbox(`- [x] ${URL} | Acme | Engineer | 2.1/5 | PDF ❌`);
  assert.equal(no[0].pdf, false);
  assert.equal(no[0].score, "2.1/5");
  const ranked = parseInbox(`- [x] ~~${URL} | Acme | Engineer | rank: 4.2/5 — Strong match~~`);
  assert.equal(ranked[0].rankStamp, "4.2/5 — Strong match");
  assert.equal(ranked[0].note, undefined);
});
