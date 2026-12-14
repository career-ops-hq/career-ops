import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRow, parseAssessments } from "../../../assessment-log.mjs";
import {
  deriveAssessmentStatus,
  parsePct,
  parseTrainingTsv,
  sanitizeCell,
  validateOptionalPct,
} from "../../src/lib/training-tsv.mjs";

test("sanitizeCell strips tabs and line breaks", () => {
  assert.equal(sanitizeCell("CodeSignal\tPro\r\nTest"), "CodeSignal Pro Test");
  assert.equal(sanitizeCell("   "), "");
  assert.equal(sanitizeCell(42), "");
});

test("parsePct and validateOptionalPct match core percentage rules", () => {
  assert.equal(parsePct("70%"), 70);
  assert.equal(parsePct("70.5 %"), 70.5);
  assert.equal(parsePct("-"), null);
  assert.equal(parsePct("N/A"), null);
  assert.equal(validateOptionalPct("", "Score").ok, true);
  assert.equal(validateOptionalPct("N/A", "Score").value, "");
  assert.equal(validateOptionalPct("92%", "Score").value, "92%");
  assert.equal(validateOptionalPct("600/600", "Score").ok, false);
  assert.equal(validateOptionalPct("--score", "Score").ok, false);
});

test("parseTrainingTsv matches core buildRow and parseAssessments across comments and outcomes", () => {
  const passedRow = buildRow(
    {
      company: "Acme",
      report: "042",
      platform: "HackerRank",
      subject: "Distributed Systems",
      threshold: "70",
      score: "98%",
      stale: "Legacy prompt",
    },
    "2026-12-04",
  );
  const failedRow = buildRow(
    {
      company: "Globex",
      platform: "Criteria",
      subject: "Aptitude",
      threshold: "80",
      score: "65",
    },
    "2026-12-05",
  );
  const unknownRow = buildRow(
    {
      company: "Initech",
      platform: "eSkill",
      subject: "SQL",
    },
    "2026-12-06",
  );
  const doc = [
    "# assessments.tsv — append-only skills-assessment log (user layer). Never rewrite rows.",
    "# {YYYY-MM-DD}\\t{company}\\t{report#|-}\\t{platform}\\t{subject}\\t{threshold%|-}\\t{score%|-}\\t{stale_note}",
    "",
    passedRow,
    failedRow,
    unknownRow,
    "2026-12-07\tMalformedOnlyThree\tHackerRank",
  ].join("\n");

  const core = parseAssessments(doc);
  const web = parseTrainingTsv(doc);
  assert.equal(core.rows.length, 3);
  assert.equal(web.length, 3);
  // Web returns newest-first
  assert.equal(web[0].company, "Initech");
  assert.equal(web[0].status, deriveAssessmentStatus({ threshold: null, score: null }));
  assert.equal(web[1].company, "Globex");
  assert.equal(web[1].status, "Failed");
  assert.equal(web[2].company, "Acme");
  assert.equal(web[2].reportNum, "042");
  assert.equal(web[2].threshold, 70);
  assert.equal(web[2].score, 98);
  assert.equal(web[2].status, "Passed");
  assert.equal(web[2].staleNote, "Legacy prompt");
});
