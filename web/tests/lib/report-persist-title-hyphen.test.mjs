import { test } from "node:test";
import assert from "node:assert/strict";
import { parseReportMeta } from "../../src/lib/report-persist.mjs";
import { parseReportMeta as parseCaptureReportMeta } from "../../../lib/capture-evaluation.mjs";

const withTitle = (title, summary = "score: 3.5") => `# Evaluation: ${title}\n\n## Machine Summary\n\`\`\`yaml\n${summary}\n\`\`\`\n`;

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

test("parseReportMeta: a partial summary company resolves the title boundary before separator priority", () => {
  const meta = parseReportMeta(withTitle("Acme - Engineer — Platform", "company: Acme\nscore: 3.5"));
  assert.equal(meta.ok, true);
  assert.equal(meta.company, "Acme");
  assert.equal(meta.role, "Engineer — Platform");
});

test("parseReportMeta: the web and capture-evaluation parsers agree on evaluation titles", () => {
  const cases = [
    ["Acme - Health — Senior Engineer", "score: 3.5"],
    ["Acme - Health – Senior Engineer", "score: 3.5"],
    ["Acme - Health -- Senior Engineer", "score: 3.5"],
    ["Globex - Analyst", "score: 3.5"],
    ["Globex — Senior Engineer - Backend", "score: 3.5"],
    ["Acme - Engineer — Platform", "company: Acme\nscore: 3.5"],
    ["Acme - Engineer — Platform", "company: Acme\nrole: Staff Engineer\nscore: 3.5"],
    ["Acme — Senior Engineer", "company: Acme\nscore: 3.5"],
    ["Acme — Senior Engineer", "role: Staff Engineer\nscore: 3.5"],
  ];
  for (const [title, summary] of cases) {
    const markdown = withTitle(title, summary);
    const web = parseReportMeta(markdown);
    const cli = parseCaptureReportMeta(markdown);
    assert.equal(web.ok, true, title);
    assert.equal(cli.ok, true, title);
    assert.equal(cli.company, web.company, title);
    assert.equal(cli.role, web.role, title);
    assert.equal(cli.score, web.score, title);
  }
});
