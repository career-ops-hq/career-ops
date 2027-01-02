import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addBlacklistTableRow,
  aggregateCompanies,
  isCompanyBlacklisted,
  parseBlacklistMarkdown,
  removeBlacklistTableRows,
} from "../../src/lib/companies-domain.mjs";
import { parseBlacklist } from "../../../scan.mjs";

const DOC_FIXTURE = `# Company Blacklist

Notes before table must stay untouched.

| Company | Since | Scope | Reason |
|---------|-------|-------|--------|
| Globex | 2026-02-01 | company | repeated applications, zero conversion |
| ibm.com | 2026-03-01 | domain | avoid postings on IBM-owned ATS hosts |
`;

test("blacklist table round-trip parses with scan.mjs, preserves prose and domain rows, and removes cleanly", () => {
  const added = addBlacklistTableRow(DOC_FIXTURE, "Acme Corp.", {
    since: "2026-12-04",
    reason: "Manual exclusion",
  });
  assert.equal(added.changed, true);
  assert.match(added.text, /Notes before table must stay untouched\./);
  assert.match(added.text, /\| Acme Corp\. \| 2026-12-04 \| company \| Manual exclusion \|/);

  // Scanner's own parser recognizes the added row
  const scannerMap = parseBlacklist(added.text);
  assert.equal(isCompanyBlacklisted(scannerMap, "Acme Corp"), true);
  assert.equal(isCompanyBlacklisted(scannerMap, "Globex"), true);

  // Removing preserves Globex, ibm.com domain row, and intro prose
  const removed = removeBlacklistTableRows(added.text, "Acme Corp");
  assert.equal(removed.changed, true);
  assert.doesNotMatch(removed.text, /Acme Corp/);
  assert.match(removed.text, /\| Globex \| 2026-02-01 \| company \| repeated applications, zero conversion \|/);
  assert.match(removed.text, /\| ibm\.com \| 2026-03-01 \| domain \|/);
  assert.match(removed.text, /Notes before table must stay untouched\./);
});

test("aggregateCompanies combines tracker, inbox, funding, and parsed blacklist table", () => {
  const blacklistMap = parseBlacklistMarkdown(DOC_FIXTURE);
  const list = aggregateCompanies({
    apps: [{ company: "Globex" }, { company: "Acme AI" }],
    inbox: [{ company: "Acme AI" }],
    fundingMap: { "acme ai": { stage: "Series B", total_funding: "$50M" } },
    blacklistMap,
  });
  const globex = list.find((c) => c.name === "Globex");
  const acme = list.find((c) => c.name === "Acme AI");
  assert.equal(globex?.isBlacklisted, true);
  assert.equal(acme?.isBlacklisted, false);
  assert.equal(acme?.applicationCount, 1);
  assert.equal(acme?.openRolesCount, 1);
  assert.equal(acme?.stage, "Series B");
});

test("parseBlacklistMarkdown matches scan.mjs on dot-prefixed and multi-dot domains and rejects reserved header", () => {
  const doc = [
    "| Company | Since | Scope | Reason |",
    "|---------|-------|-------|--------|",
    "| .ibm.com | 2026-03-01 | domain | subdomain pattern |",
    "| ibm.com.. | 2026-03-02 | domain | double trailing dot |",
    "| acme.com. | 2026-03-03 | domain | single trailing dot |",
  ].join("\n");
  assert.deepEqual(Array.from(parseBlacklistMarkdown(doc).entries()), Array.from(parseBlacklist(doc).entries()));
  assert.throws(() => addBlacklistTableRow(DOC_FIXTURE, "Company"), /reserved/);
});

test("aggregateCompanies merges canonical company variants and counts only pending unique inbox roles", () => {
  const list = aggregateCompanies({
    apps: [{ company: "Acme Inc." }],
    inbox: [
      { company: "", url: "https://acme.example/jobs/1", done: false },
      { company: "ACME Inc", url: "https://acme.example/jobs/1", done: false },
      { company: "ACME Inc", url: "https://acme.example/jobs/1", done: false },
      { company: "ACME Inc", url: "https://acme.example/jobs/2", done: true },
      { company: "ACME Inc", url: "https://acme.example/jobs/3", done: false },
    ],
    fundingMap: { "acme inc": { stage: "Series A" } },
  });
  assert.equal(list.length, 1);
  assert.equal(list[0].applicationCount, 1);
  assert.equal(list[0].openRolesCount, 2);
  assert.equal(list[0].stage, "Series A");
});
