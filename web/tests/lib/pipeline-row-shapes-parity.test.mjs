// tests/pipeline-row-shapes-parity.test.mjs — the core reader and the web
// reader must agree about which pipeline.md rows are entries, and about the
// posting each one names (#9162).
//
// The two readers are separate on purpose (the web one is plain .mjs so
// `node --test` can import it), and that separation is exactly how they drifted:
// the core learned `- [!]` and `~~…~~` rows and the web copy did not, so a
// blocked posting existed for the CLI and not for the inbox. This pins the
// envelope — entry or not, failed or not, expired or not, which URL — on a
// corpus that includes the shapes each side had to learn.
//
// It lives under web/ because it is the only suite that needs both trees, and
// a core-only install ships tests/ without web/ (lib/update-manifest.mjs).
//
// Run (from web/):  node --test tests/lib/pipeline-row-shapes-parity.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePipelineEntry, entryUrl } from "../../../lib/pipeline-md.mjs";
import { parseInbox } from "../../src/lib/pipeline-table.mjs";

const URL_A = "https://jobs.example.com/1";
const URL_B = "https://jobs.example.com/2";

const CORPUS = [
  `- [ ] ${URL_A} | Acme | Engineer`,
  `- [ ] ${URL_A} | Acme | Engineer | Remote | posted: 2026-11-06`,
  `- [x] ${URL_A} | Acme | Engineer`,
  `- [!] ${URL_A} — JD unavailable; paste text or provide employer URL`,
  `- [!] ${URL_B} | Initech | Head of Product — JD unavailable`,
  `- [x] ~~${URL_A} | Globex | TPM~~ — skipped: triage FAIL 1.5/5`,
  `- [ ] ${URL_A} | Acme | Engineer | rank: 4.2/5 — Strong match`,
  `- [ ] not a posting at all`,
  `## Pending`,
];

// The web reader skips a row that names no posting at all (`- [ ] not a
// posting`), which the core's envelope parser still returns: it reads the
// checkbox, and the URL is a separate question (entryUrl). So the invariant is
// the one that matters to a reader: a row the core can name a posting for is
// an entry in the web reader too, and nothing else is.
test("both readers agree on which rows name a posting", () => {
  for (const line of CORPUS) {
    const core = parsePipelineEntry(line, { failed: true });
    const web = parseInbox(line);
    const coreHasPosting = Boolean(core && entryUrl(core));
    assert.equal(coreHasPosting, web.length === 1, `disagreement on: ${line}`);
  }
});

test("both readers agree on the posting a row names", () => {
  for (const line of CORPUS) {
    const core = parsePipelineEntry(line, { failed: true });
    const web = parseInbox(line);
    if (!core || web.length !== 1) continue;
    assert.equal(web[0].url, entryUrl(core), `url on: ${line}`);
  }
});

test("both readers agree on the blocked and expired states", () => {
  for (const line of CORPUS) {
    const core = parsePipelineEntry(line, { failed: true });
    const web = parseInbox(line);
    if (!core || web.length !== 1) continue;
    assert.equal(Boolean(web[0].failed), core.failed, `failed on: ${line}`);
    assert.equal(Boolean(web[0].expired), core.expired, `expired on: ${line}`);
  }
});
