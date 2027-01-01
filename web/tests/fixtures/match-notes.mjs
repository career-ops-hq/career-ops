// Prints a new disposable, fictional data root for match-notes.browser.test.mjs:
// one tracker row and a report whose CV Match table has gaps.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-match-notes-"));
for (const dir of ["data", "reports"]) fs.mkdirSync(path.join(root, dir));
fs.writeFileSync(path.join(root, ".match-notes-fixture"), "fictional-only\n");
fs.writeFileSync(path.join(root, "data/applications.md"), `# Fictional browser fixture

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 7 | 2026-10-20 | Fixture Notes Co | Platform Engineer | 3.6/5 | Evaluated | ❌ | [31](reports/031-fixture-notes-co-2026-10-20.md) | Fictional fixture only |
`);
fs.writeFileSync(path.join(root, "reports/031-fixture-notes-co-2026-10-20.md"), `# Evaluation: Fixture Notes Co — Platform Engineer

**Date:** 2026-10-20
**Score:** 3.6/5
**URL:** https://jobs.fixture-notes.example/platform-engineer
**Legitimacy:** High Confidence

## A) Role Summary

Fictional role summary.

## B) CV Match

| Requirement | Importance | Match | JD signal | Evidence / gap |
|---|---|---|---|---|
| **Kubernetes**: operating \`prod\` clusters | critical (stated) | ❌ Missing | "Run our clusters" | Not in the fictional CV |
| [Terraform](https://example.com/tf) \\| Pulumi | high (structural) | ⚠️ Partial | "Infrastructure as code" | One fictional project |

## C) Level and Strategy

| Requirement | Note |
|---|---|
| Kubernetes | A second table that gets no notes |
`);
fs.writeFileSync(path.join(root, "cv.md"), "# Fictional browser fixture\n\nNot a real candidate.\n");
console.log(root);
