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
