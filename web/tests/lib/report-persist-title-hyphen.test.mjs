import { test } from "node:test";
import assert from "node:assert/strict";
import { parseReportMeta } from "../../src/lib/report-persist.mjs";

const withTitle = (title) => `# Evaluation: ${title}\n\n## Machine Summary\n\`\`\`yaml\nscore: 3.5\n\`\`\`\n`;

test("parseReportMeta: a company name with a spaced hyphen is not split at the hyphen", () => {
  for (const separator of ["—", "–", "--"]) {
    const meta = parseReportMeta(withTitle(`Acme - Health ${separator} Senior Engineer`));
    assert.equal(meta.ok, true);
    assert.equal(meta.company, "Acme - Health");
    assert.equal(meta.role, "Senior Engineer");
  }
});

test("parseReportMeta: hyphen-only titles and hyphenated roles keep their split", () => {
  const hyphenOnly = parseReportMeta(withTitle("Globex - Analyst"));
  assert.equal(hyphenOnly.ok, true);
  assert.equal(hyphenOnly.company, "Globex");
  assert.equal(hyphenOnly.role, "Analyst");

  const roleHyphen = parseReportMeta(withTitle("Globex — Senior Engineer - Backend"));
  assert.equal(roleHyphen.ok, true);
  assert.equal(roleHyphen.company, "Globex");
  assert.equal(roleHyphen.role, "Senior Engineer - Backend");
});
