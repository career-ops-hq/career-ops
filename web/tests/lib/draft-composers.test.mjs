import { test } from "node:test";
import assert from "node:assert/strict";
import { composeCoverLetterDraft } from "../../src/lib/cover-letter-draft.mjs";
import { composeEmailDraft } from "../../src/lib/email-draft.mjs";

test("composeCoverLetterDraft formats headers and bullets from explicit inputs without inventing facts", () => {
  const draft = composeCoverLetterDraft({
    candidateName: "Jane Candidate",
    candidateEmail: "jane@example.invalid",
    company: "Acme",
    role: "Staff Engineer",
    motivation: "I admire your inference stack.",
    impactPoints: "Cut p99 latency by 42%",
    date: "December 14, 2026",
  });
  assert.match(draft, /^Jane Candidate\njane@example\.invalid\nDecember 14, 2026/);
  assert.match(draft, /I admire your inference stack\./);
  assert.match(draft, /- Cut p99 latency by 42%/);

  const sparse = composeCoverLetterDraft({
    candidateName: "Jane Candidate",
    candidateEmail: "jane@example.invalid",
    company: "Acme",
    role: "Staff Engineer",
    date: "December 14, 2026",
  });
  assert.doesNotMatch(sparse, /Key highlights/);
});

test("composeEmailDraft supports every outreach template cleanly", () => {
  const app = composeEmailDraft({
    type: "recruiter-app",
    candidateName: "Jane Candidate",
    company: "Acme",
    role: "Engineer",
    recipient: "Alex",
    fitPoints: "Shipped SDKs",
  });
  assert.equal(app.subject, "Application: Engineer — Jane Candidate");
  assert.match(app.body, /^Hi Alex,/);
  assert.match(app.body, /- Shipped SDKs/);

  const thanks = composeEmailDraft({
    type: "interview-thanks",
    candidateName: "Jane Candidate",
    company: "Acme",
    role: "Engineer",
  });
  assert.equal(thanks.subject, "Thank you — Acme Engineer interview");
  assert.match(thanks.body, /^Hi there,/);
});
