// node tests/fixtures/pipeline-board.mjs prints a fresh disposable data root.
// Use it as CAREER_OPS_ROOT for pipeline-board.browser.test.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-pipeline-board-"));
fs.mkdirSync(path.join(root, "data"));
fs.writeFileSync(path.join(root, ".inline-status-fixture"), "fictional-only\n");
fs.writeFileSync(path.join(root, "data/applications.md"), `# Fictional browser fixture

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-10-02 | Fixture Alpha | Engineer | 4.2/5 | Evaluated | — | | Fictional fixture only |
| 2 | 2026-10-02 | Fixture Beta | Designer | 4.0/5 | Applied | — | | Fictional fixture only |
| 3 | 2026-10-02 | Fixture Gamma | Analyst | 3.6/5 | Rejected | — | | Fictional fixture only |
| 4 | 2026-10-02 | Fixture Delta | Analyst | 3.0/5 | Discarded | — | | Fictional fixture only |
| 5 | 2026-10-02 | Fixture Epsilon | Analyst | 2.0/5 | SKIP | — | | Fictional fixture only |
| 6 | 2026-10-02 | Fixture Zeta | Analyst | 3.9/5 | Evaluated | — | | Fictional fixture only; posting closed 2026-10-20 |
| 7 | 2026-10-02 | Fixture Eta | Analyst | 3.8/5 | Applied | — | | Fictional fixture only |
`);
// Row 7 is archived, so the board leaves it out as the All tab does.
fs.writeFileSync(path.join(root, "data/pipeline-archive.json"), JSON.stringify({
  version: 1,
  archived: [JSON.stringify(["7", "Fixture Eta", "Analyst", "2026-10-02", ""])],
}));
fs.writeFileSync(path.join(root, "cv.md"), "# Fictional browser fixture\n\nNot a real candidate.\n");
console.log(root);
