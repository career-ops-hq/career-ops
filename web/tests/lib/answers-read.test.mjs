// The job page's save replaces the WHOLE `## Application Answers` section, so
// everything hinges on how much of the section the read understood. This module
// is where that decision lives:
//
// - a fully readable section is saveable, and the three groups the panel does
//   not edit are carried so the save cannot drop them;
// - a section with even one unreadable entry still RENDERS (the page is
//   editable; hiding good lines helps no one) but is never replaceable:
//   `readable` is false and mayReplaceSection refuses the save;
// - a missing reader (an older application-answers.mjs in the user's checkout)
//   is the same answer: never replace what could not be read;
// - no section at all is the only state a first save may replace.
//
// The strict refusal these tests lean on is the core parser's own, pinned by
// tests/application-answers.test.mjs section 7b; here it is the integration
// that is pinned: the panel's read actually asks for it.
//
// Run:  node --test tests/lib/answers-read.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatApplicationAnswersSection,
  parseApplicationAnswersSection,
} from "../../../application-answers.mjs";
import { readAnswersSection, ANSWERS_SECTION_HEADING } from "../../src/lib/apply/answers-read.mjs";
import { mayReplaceSection } from "../../src/lib/apply/answers-snapshot.mjs";

const core = { parseApplicationAnswersSection };

const SNAPSHOT = {
  date: "2026-06-30",
  state: "submitted",
  freeText: [{ question: "Why this role?", answer: "Production AI agent experience." }],
  selections: [{ question: "Work authorization", selection: "Yes" }],
  fieldValues: [{ question: "Notice period", answer: "30 days" }],
  files: [{ field: "CV", path: "output/acme-cv.pdf", version: "v3" }],
};

const REPORT = `# Report

${formatApplicationAnswersSection(SNAPSHOT)}
`;

test("a fully readable section is saveable and carries the unedited groups", () => {
  const stored = readAnswersSection(core, REPORT);
  assert.equal(stored.present, true);
  assert.equal(stored.readable, true);
  assert.equal(stored.state, "submitted");
  assert.equal(stored.source, "saved");
  assert.equal(stored.freeText[0].question, "Why this role?");
  assert.equal(stored.rest.selections.length, 1);
  assert.equal(stored.rest.fieldValues.length, 1);
  assert.equal(stored.rest.files.length, 1);
  assert.equal(mayReplaceSection(stored), true);
});

test("one unreadable entry leaves the page readable but blocks the save", () => {
  // One malformed line inside an otherwise fine section: the compact-entry
  // grammar wants `1. **Field:** value`, and this line lost its asterisks.
  const mangled = REPORT.replace(
    "1. **Notice period:** 30 days",
    "1. Notice period: 30 days",
  );
  assert.notEqual(mangled, REPORT, "the mangle must actually change the section");

  const stored = readAnswersSection(core, mangled);
  // The good lines still render: the candidate sees their answers, not an error.
  assert.equal(stored.present, true);
  assert.equal(stored.freeText.length, 1);
  // ...but part of the section could not be read, so no save replaces it.
  assert.equal(stored.readable, false);
  assert.equal(mayReplaceSection(stored), false);
});

test("a report with no section is readable, so a first save may create one", () => {
  const stored = readAnswersSection(core, "# Report\n\nNo answers here yet.\n");
  assert.equal(stored.present, false);
  assert.equal(stored.readable, true);
  assert.equal(mayReplaceSection(stored), true);
});

test("a checkout without the reader is never replaced, section or not", () => {
  // An older application-answers.mjs exports no parseApplicationAnswersSection
  // but can still be written to. Both directions matter: with a section the
  // save is refused; without one the heading check is what decides.
  assert.equal(readAnswersSection(null, REPORT).readable, false);
  assert.equal(readAnswersSection(null, REPORT).present, true);
  assert.equal(readAnswersSection({}, REPORT).present, true);

  const noSection = readAnswersSection(null, "# Report\n\nNothing saved.\n");
  assert.equal(noSection.readable, false);
  assert.equal(noSection.present, false);
});

test("Block H drafts seed the page when nothing is saved yet", () => {
  const mod = {
    parseApplicationAnswersSection: () => null,
    parseDraftAnswersBlockH: () => ({
      freeText: [{ question: "Why us?", answer: "Drafted at evaluation." }],
    }),
  };
  const stored = readAnswersSection(mod, "# Report\n");
  assert.equal(stored.present, false);
  assert.equal(stored.readable, true);
  assert.equal(stored.source, "block-h");
  assert.equal(stored.freeText[0].answer, "Drafted at evaluation.");
});

test("a throwing parser is a refusal, never an empty section", () => {
  const mod = {
    parseApplicationAnswersSection: () => {
      throw new Error("corrupt");
    },
  };
  const stored = readAnswersSection(mod, REPORT);
  assert.equal(stored.readable, false);
  assert.equal(stored.present, true);
  assert.equal(mayReplaceSection(stored), false);
});

test("the heading constant matches the parser's own anchor", () => {
  assert.equal(ANSWERS_SECTION_HEADING.test(REPORT), true);
  assert.equal(ANSWERS_SECTION_HEADING.test("# Report\n"), false);
});
