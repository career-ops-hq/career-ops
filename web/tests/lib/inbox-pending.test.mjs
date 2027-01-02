import { test } from "node:test";
import assert from "node:assert/strict";
import { pendingInbox, reconcileInbox, reportPostingUrls } from "../../src/lib/inbox-pending.mjs";
import { parseInbox } from "../../src/lib/pipeline-table.mjs";
import { parseApplications } from "../../src/lib/tracker-table.mjs";
import { fileURLToPath } from "node:url";

test("a persisted evaluation leaves the pending inbox after a fresh file read", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const inbox = parseInbox(`## Pending
- [ ] https://jobs.example.test/1234 | Acme | Working Student Tools | Example City
- [ ] https://jobs.example.test/5678 | Acme | Working Student Tools | Example City
`);
  const applications = parseApplications(`| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |
|---|---|---|---|---|---|---|---|---|---|
| 3 | 2026-10-25 | Acme Energy GmbH | Working Student Tools | 4.4/5 | Evaluated | ❌ | [003](../reports/003-acme.md) | | [jobs.example.test](https://jobs.example.test/1234) |
`, root);
  const reconciled = reconcileInbox(inbox, applications);
  assert.deepEqual(pendingInbox(reconciled).map((j) => j.url), [inbox[1].url]);
  assert.equal(reconciled[0].done, true);
  assert.equal(inbox[0].done, false, "the read view does not mutate the pipeline parser's rows");
  assert.equal(applications[0].score, "4.4/5");
});

test("tracked URLs reconcile tracking variants without hiding distinct requisitions", () => {
  const inbox = [
    { url: "http://jobs.example.com/role/?gh_jid=1&utm_source=email", done: false },
    { url: "https://jobs.example.com/role?gh_jid=2", done: false },
    { url: "https://jobs.example.com/other", done: true },
    { url: "local:jds/job.md", done: false },
  ];
  const applications = [
    { url: "[posting](https://jobs.example.com/role?gh_jid=1)", score: "—", status: "Applied" },
    { url: "N/A" }, { url: "" }, {},
  ];
  assert.deepEqual(pendingInbox(reconcileInbox(inbox, applications)).map((j) => j.url), [inbox[1].url, inbox[3].url]);
  assert.deepEqual(reconcileInbox(inbox, []), inbox, "a failed or unsaved evaluation remains pending");
});

test("pendingInbox counts one Greenhouse posting once across alias URLs", () => {
  const inbox = [
    { url: "https://boards.greenhouse.io/acme/jobs/42?utm_source=li", done: false, role: "Board" },
    { url: "https://job-boards.greenhouse.io/acme/jobs/42", done: false, role: "Alias" },
    { url: "https://careers.acme.example/open?gh_jid=42", done: false, role: "Embed" },
    { url: "https://boards.greenhouse.io/acme/jobs/43", done: false, role: "Other" },
    { url: "local:jds/one.md", done: false, role: "Local one" },
    { url: "local:jds/two.md", done: false, role: "Local two" },
  ];
  assert.deepEqual(pendingInbox(inbox).map((j) => j.role), ["Board", "Other", "Local one", "Local two"]);
});

test("pendingInbox drops done postings and repeated URLs", () => {
  const inbox = [
    { url: "https://jobs.example.test/a", done: false, role: "First" },
    { url: "https://jobs.example.test/b", done: true, role: "Done" },
    { url: "https://jobs.example.test/a", done: false, role: "Repeat" },
    { url: "https://jobs.example.test/c", done: false, role: "Third" },
  ];
  assert.deepEqual(pendingInbox(inbox).map((j) => j.role), ["First", "Third"]);
});

test("a report's header URLs complete an inbox posting the tracker links elsewhere", () => {
  const urls = reportPostingUrls([
    "# Evaluation: Acme — Engineer",
    "**URL:** https://board.example.test/view/1",
    "**Official employer posting:** <https://careers.acme.example/jobs/1>",
    "",
    "## A) Summary",
    "**URL:** https://careers.acme.example/jobs/2",
  ].join("\r\n"));
  assert.deepEqual(urls, ["https://board.example.test/view/1", "https://careers.acme.example/jobs/1"]);
  assert.deepEqual(reportPostingUrls("**URL:**\n**URL:** N/A\n```\n**URL:** https://x.example.test"), []);

  const inbox = [
    { url: "https://careers.acme.example/jobs/1", done: false },
    { url: "https://careers.acme.example/jobs/2", done: false },
  ];
  const applications = [{ url: "https://other.example.test/view/9", reportUrls: urls }];
  assert.deepEqual(pendingInbox(reconcileInbox(inbox, applications)).map((j) => j.url), [inbox[1].url]);
});

test("report URL lines: inline and wrapped URLs count, links in prose do not", () => {
  const job = "https://careers.acme.example/jobs/1";
  for (const line of [
    `**Score:** 4.1/5 | **URL:** ${job} | **Legitimacy:** High`,
    `**URL:** ${job}.`,
    `**URL:** <${job}>`,
    `**URL:** [posting](${job})`,
    `**Official employer posting:** ${job},`,
  ]) {
    assert.deepEqual(reportPostingUrls(line), [job], line);
  }
  for (const line of [
    `**URL:** N/A, closest match [Senior Engineer](${job})`,
    `**URL:** N/A (see ${job})`,
    `**Official employer posting:** not confirmed; closest match [Senior Engineer](${job})`,
    `<!-- template -->\n**URL:** ${job}`,
  ]) {
    assert.deepEqual(reportPostingUrls(line), [], line);
  }
});

test("an evaluated job does not clear another job that differs only after the #", () => {
  const inbox = [
    { url: "https://careers.acme.example/#/position/101", done: false, role: "Data Engineer" },
    { url: "https://careers.acme.example/#/position/202", done: false, role: "Product Designer" },
    { url: "https://careers.acme.example/#/position/303", done: false, role: "Office Manager" },
  ];
  assert.equal(pendingInbox(inbox).length, 3, "three jobs are listed, not one");
  const reconciled = reconcileInbox(inbox, [{ url: "https://careers.acme.example/#/position/101/", score: "4.1/5", status: "Evaluated" }]);
  assert.deepEqual(pendingInbox(reconciled).map((j) => j.role), ["Product Designer", "Office Manager"]);
});
