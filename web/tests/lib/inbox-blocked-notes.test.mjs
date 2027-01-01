// The web inbox reads the processed and blocked row shapes the CLI writes to
// data/pipeline.md (#9162): `- [!]` blocked rows, a trailing ` — note` after
// the last cell, and struck-out `~~…~~` expired rows.
//
// Run:  node --test tests/lib/inbox-blocked-notes.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInbox } from "../../src/lib/pipeline-table.mjs";
import { pendingInbox } from "../../src/lib/inbox-pending.mjs";

test("a blocked [!] row is pending, marked as needing the user, and keeps its note and posted date", () => {
  const [row] = parseInbox(
    "## Pending\n- [!] https://www.linkedin.com/jobs/view/1/ | Acme | Product Lead | Berlin | posted: 2026-10-27 — JD unavailable; paste text\n",
  );
  assert.equal(row.done, false);
  assert.equal(row.needsUser, true);
  assert.equal(row.url, "https://www.linkedin.com/jobs/view/1/");
  assert.equal(row.company, "Acme");
  assert.equal(row.role, "Product Lead");
  assert.equal(row.location, "Berlin");
  assert.equal(row.postedAt, "2026-10-27");
  assert.equal(row.note, "JD unavailable; paste text");
});

test("a blocked row with no label keeps its location and puts the note on the row", () => {
  const [row] = parseInbox(
    "- [!] https://www.linkedin.com/jobs/view/2/ | Acme | Product Lead | Remote — JD unavailable; paste text or provide employer URL",
  );
  assert.equal(row.needsUser, true);
  assert.equal(row.location, "Remote");
  assert.equal(row.note, "JD unavailable; paste text or provide employer URL");
});

test("a blocked row stays in the pending inbox", () => {
  const inbox = parseInbox(
    "## Pending\n- [!] https://example.com/a | Acme | Engineer\n- [ ] https://example.com/b | Beta | Designer\n",
  );
  assert.deepEqual(pendingInbox(inbox).map((j) => j.url), ["https://example.com/a", "https://example.com/b"]);
});

test("a trailing note is split off a pending row's last cell and posted: still parses", () => {
  const [row] = parseInbox(
    "- [ ] https://example.com/z | Zeta | Head of Product | Remote | posted: 2026-11-06 — needs_confirmation: agency\n",
  );
  assert.equal(row.company, "Zeta");
  assert.equal(row.role, "Head of Product");
  assert.equal(row.location, "Remote");
  assert.equal(row.postedAt, "2026-11-06");
  assert.equal(row.note, "needs_confirmation: agency");
  assert.equal(row.done, false);
});

test("an em dash in a three-column role title stays put on a pending row", () => {
  const [row] = parseInbox("- [ ] https://example.com/x | Acme | Senior PM — Growth\n");
  assert.equal(row.role, "Senior PM — Growth");
  assert.equal(row.note, undefined);
});

test("a struck-out expired row parses, finished, with its URL and its reason as the note", () => {
  const [row] = parseInbox("- [x] ~~https://jobs.example.com/abc | Globex | TPM~~ — skipped: triage FAIL 1.5/5\n");
  assert.equal(row.done, true);
  assert.equal(row.expired, true);
  assert.equal(row.url, "https://jobs.example.com/abc");
  assert.equal(row.company, "Globex");
  assert.equal(row.role, "TPM");
  assert.equal(row.note, "skipped: triage FAIL 1.5/5");
});

test("a struck-out row is not pending even with an open box", () => {
  const [row] = parseInbox("- [ ] ~~https://jobs.example.com/abc | Globex | TPM~~ — expired\n");
  assert.equal(row.done, true);
  assert.equal(row.expired, true);
});

test("a processed row's trailing note is split off the last cell", () => {
  const [row] = parseInbox(
    "- [x] https://boards.example.com/jobs/1 | Acme | Senior PM — skipped (triage FAIL 2.6/5: domain)\n",
  );
  assert.equal(row.done, true);
  assert.equal(row.company, "Acme");
  assert.equal(row.role, "Senior PM");
  assert.equal(row.note, "skipped (triage FAIL 2.6/5: domain)");
});

test("a rank label keeps its own em dash", () => {
  const [row] = parseInbox("- [ ] https://example.com/j | Acme | Engineer | rank: 4.2/5 — Strong match\n");
  assert.equal(row.rankStamp, "4.2/5 — Strong match");
  assert.equal(row.note, undefined);
});

test("a report-number prefix before the URL is not a column for the note split", () => {
  const [row] = parseInbox("- [ ] #143 | https://example.com/x | Acme | Senior PM — Growth\n");
  assert.equal(row.url, "https://example.com/x");
  assert.equal(row.company, "Acme");
  assert.equal(row.role, "Senior PM — Growth");
  assert.equal(row.note, undefined);
});

test("a bare pending URL row splits its trailing note off the URL", () => {
  const [row] = parseInbox("- [ ] https://p.co/job — unreadable: insufficient_content\n");
  assert.equal(row.url, "https://p.co/job");
  assert.equal(row.note, "unreadable: insufficient_content");
  assert.equal(row.company, "");
  assert.equal(row.role, "");
  assert.equal(row.done, false);
});

test("a blocked row with the ASCII `--` note separator parses its clean URL and note", () => {
  const [row] = parseInbox("- [!] https://private.url/job -- Error: login required\n");
  assert.equal(row.done, false);
  assert.equal(row.needsUser, true);
  assert.equal(row.url, "https://private.url/job");
  assert.equal(row.note, "Error: login required");
});

test("an ASCII `--` inside an ordinary open row field stays in that field", () => {
  const [row] = parseInbox("- [ ] https://example.com/a | Acme | Engineer | Remote -- US only\n");
  assert.equal(row.location, "Remote -- US only");
  assert.equal(row.note, undefined);
});

test("a processed row still splits its ASCII `--` note", () => {
  const [row] = parseInbox("- [x] https://example.com/b | Acme | Engineer | Remote -- skipped: closed\n");
  assert.equal(row.done, true);
  assert.equal(row.location, "Remote");
  assert.equal(row.note, "skipped: closed");
});
