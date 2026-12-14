import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  classifyReplyMessage,
  hasCalendlyHost,
  matchReplyApplication,
  matchWholeCompany,
  parseStoredReplyCandidate,
  toReplyCandidateDto,
} from "../../src/lib/replies-domain.mjs";
import { readCandidateInfoFromFile } from "../../src/lib/candidate-info.mjs";

test("classifyReplyMessage leaves suggestedStatus unset for other and uses Assessment for questionnaires", () => {
  const other = classifyReplyMessage({ message: "Thanks for checking in.", subject: "Hello" });
  assert.equal(other.classification, "other");
  assert.equal(other.suggestedStatus, undefined);

  const quiz = classifyReplyMessage({
    message: "Please complete our coding assessment on HackerRank.",
    subject: "Next step",
  });
  assert.equal(quiz.classification, "questionnaire");
  assert.equal(quiz.suggestedStatus, "Assessment");
});

test("hasCalendlyHost matches real Calendly URLs and rejects attacker query/path substrings", () => {
  assert.equal(hasCalendlyHost("Book a time at https://calendly.com/team/intro"), true);
  assert.equal(hasCalendlyHost("Book via https://eu.calendly.com/slot"), true);
  assert.equal(hasCalendlyHost("See https://evil.example/?next=calendly.com/fake"), false);
  assert.equal(hasCalendlyHost("See https://notcalendly.com/slot"), false);
});

test("matchWholeCompany avoids substring hits like Meta in metadata and leaves ties unresolved", () => {
  assert.equal(matchWholeCompany("Stripe would like to talk about metadata systems", "Meta"), false);
  assert.equal(matchWholeCompany("Hi from Meta engineering!", "Meta"), true);
  assert.equal(matchWholeCompany("我们邀请您参加腾讯的面试", "腾讯"), true);

  const apps = [
    { n: "1", company: "Meta" },
    { n: "2", company: "Stripe" },
    { n: "3", company: "Acme" },
    { n: "4", company: "Acme" },
  ];
  assert.deepEqual(matchReplyApplication(apps, "Stripe team reaching out about metadata"), {
    matchedCompany: "Stripe",
    matchedAppNumber: "2",
  });
  assert.deepEqual(matchReplyApplication(apps, "Acme team inviting you to interview"), {});
  assert.deepEqual(matchReplyApplication(apps, "Meta and Stripe joint event"), {});
});

test("parseStoredReplyCandidate rejects malformed entries like null", () => {
  assert.throws(() => parseStoredReplyCandidate(null, 0));
  assert.throws(() => parseStoredReplyCandidate({}, 0));
  const ok = parseStoredReplyCandidate(
    {
      message_id: "pasted-123",
      from: "hr@acme.test",
      subject: "Interview",
      body_snippet: "Can we meet tomorrow?",
      signal: null,
    },
    0,
  );
  assert.equal(ok.message_id, "pasted-123");
  assert.equal(ok.body_snippet, "Can we meet tomorrow?");
});

test("readCandidateInfoFromFile falls back only on ENOENT and throws on broken YAML", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "career-ops-cand-info-"));
  try {
    const missing = path.join(dir, "missing-profile.yml");
    assert.deepEqual(readCandidateInfoFromFile(missing), {
      name: "Candidate",
      email: "applicant@example.com",
    });

    const broken = path.join(dir, "broken-profile.yml");
    writeFileSync(broken, "candidate: [unclosed", "utf8");
    assert.throws(() => readCandidateInfoFromFile(broken));

    const wrongShape = path.join(dir, "list-profile.yml");
    writeFileSync(wrongShape, "- item\n", "utf8");
    assert.throws(() => readCandidateInfoFromFile(wrongShape));

    const valid = path.join(dir, "valid-profile.yml");
    mkdirSync(dir, { recursive: true });
    writeFileSync(valid, "candidate:\n  full_name: Ada Lovelace\n  email: ada@example.test\n", "utf8");
    assert.deepEqual(readCandidateInfoFromFile(valid), {
      name: "Ada Lovelace",
      email: "ada@example.test",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("toReplyCandidateDto preserves stored date and omits synthetic date when absent", () => {
  const dated = toReplyCandidateDto({ message_id: "m1", body_snippet: "Hello", date: "2026-11-01" }, []);
  assert.equal(dated.date, "2026-11-01");
  const undated = toReplyCandidateDto({ message_id: "m2", body_snippet: "Hello" }, []);
  assert.equal(undated.date, undefined);
});
