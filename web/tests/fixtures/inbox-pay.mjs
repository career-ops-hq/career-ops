// node tests/fixtures/inbox-pay.mjs prints a fresh disposable, fictional data
// root for inbox-pay.browser.test.mjs: one row with posted pay, one without.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-inbox-pay-"));
fs.mkdirSync(path.join(root, "data"));
fs.writeFileSync(path.join(root, "data/pipeline.md"), `# Fictional inbox

## Pending
- [ ] https://example.com/fixture-paid | Fixture Paid | Engineer | Toronto | CAD 120,000 - 150,000
- [ ] https://example.com/fixture-unpaid | Fixture Unpaid | Designer | Montreal
`);
fs.writeFileSync(path.join(root, "cv.md"), "# Fictional browser fixture\n\nNot a real candidate.\n");
console.log(root);
