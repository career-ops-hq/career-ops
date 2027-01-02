import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { classifyReply, matchCandidates } from "../../../reply-matcher.mjs";
import {
  classifyReplyMessage,
  hasCalendlyHost,
  matchReplyApplication,
  matchWholeCompany,
  parseStoredReplyCandidate,
  prependReplyCandidate,
  syncReplyCandidateStatus,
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

    const empty = path.join(dir, "empty-profile.yml");
    writeFileSync(empty, "", "utf8");
    assert.deepEqual(readCandidateInfoFromFile(empty), {
      name: "Candidate",
      email: "applicant@example.com",
    });

    const commentsOnly = path.join(dir, "comments-profile.yml");
    writeFileSync(commentsOnly, "# comment only\n   # another comment\n", "utf8");
    assert.deepEqual(readCandidateInfoFromFile(commentsOnly), {
      name: "Candidate",
      email: "applicant@example.com",
    });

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

test("classifyReplyMessage filters job-alert noise ahead of interview keywords (parity with reply-matcher)", () => {
  const alertSubject = "Job alert: new interview roles at Acme";
  const alertBody = "Check out these open positions.";
  const coreVerdict = classifyReply({ subject: alertSubject, body_snippet: alertBody });
  assert.equal(coreVerdict.type, "Noise");
  assert.equal(coreVerdict.suggestedTrackerUpdate, "none");

  const webVerdict = classifyReplyMessage({ message: alertBody, subject: alertSubject });
  assert.equal(webVerdict.classification, "other");
  assert.equal(webVerdict.suggestedStatus, undefined);

  const realInvite = classifyReplyMessage({
    message: "Can we schedule an interview tomorrow?",
    subject: "Interview Invitation - Acme",
  });
  assert.equal(realInvite.classification, "interview");
  assert.equal(realInvite.suggestedStatus, "Interview");
});

test("toReplyCandidateDto resolves sole application via sender domain when body omits company name (parity with reply-matcher)", () => {
  const apps = [
    {
      n: "12",
      num: 12,
      company: "Acme",
      role: "Backend Engineer",
      report: "[12](reports/012-acme.md)",
      status: "Applied",
      notes: "",
    },
  ];
  const entry = {
    message_id: "msg-domain-1",
    from: "recruiter@acme.com",
    subject: "Next steps",
    body_snippet: "Please book a time for an interview",
    signal: null,
  };

  const coreMatched = matchCandidates([entry], apps);
  assert.equal(coreMatched.length, 1);
  assert.equal(coreMatched[0].application_num, 12);

  const dto = toReplyCandidateDto(entry, apps);
  assert.equal(dto.matchedCompany, "Acme");
  assert.equal(dto.matchedAppNumber, "12");
  assert.equal(dto.matchedAppReport, "[12](reports/012-acme.md)");
  assert.equal(dto.matchedAppStatus, "Applied");

  const gmailDto = toReplyCandidateDto({ ...entry, from: "recruiter@gmail.com" }, apps);
  assert.equal(gmailDto.matchedAppNumber, undefined);
});

test("toReplyCandidateDto preserves stored date and omits synthetic date when absent", () => {
  const dated = toReplyCandidateDto({ message_id: "m1", body_snippet: "Hello", date: "2026-11-01" }, []);
  assert.equal(dated.date, "2026-11-01");
  const undated = toReplyCandidateDto({ message_id: "m2", body_snippet: "Hello" }, []);
  assert.equal(undated.date, undefined);
});

test("classifyReplyMessage matches core Offer verdict for job offer wording while preserving rejection precedence", () => {
  const offerInput = { subject: "Acme job offer", body_snippet: "Please review the attached document" };
  const coreOffer = classifyReply(offerInput);
  assert.equal(coreOffer.type, "Offer");
  const webOffer = classifyReplyMessage({ message: offerInput.body_snippet, subject: offerInput.subject });
  assert.equal(webOffer.classification, "offer");
  assert.equal(webOffer.suggestedStatus, "Offer");

  const rejectedOffer = classifyReplyMessage({
    message: "Unfortunately, we are unable to offer you the job offer at this time.",
    subject: "Update",
  });
  assert.equal(rejectedOffer.classification, "rejection");
  assert.equal(rejectedOffer.suggestedStatus, "Rejected");
});

test("prependReplyCandidate deduplicates by id and syncReplyCandidateStatus updates matching cards", () => {
  const deduped = prependReplyCandidate(
    [
      { id: "c1", matchedAppNumber: "5", matchedAppStatus: "Applied" },
      { id: "c2", matchedAppNumber: "5", matchedAppStatus: "Applied" },
    ],
    { id: "c1", matchedAppNumber: "5", matchedAppStatus: "Applied", suggestedStatus: "Interview" },
  );
  assert.deepEqual(
    deduped.map((c) => c.id),
    ["c1", "c2"],
  );

  const synced = syncReplyCandidateStatus(
    [
      { id: "c1", matchedAppNumber: "5", matchedAppReport: "[5](reports/005.md)", matchedAppStatus: "Applied", suggestedStatus: "Interview" },
      { id: "c2", matchedAppNumber: "5", matchedAppReport: "[5](reports/005.md)", matchedAppStatus: "Applied", suggestedStatus: "Rejected" },
      { id: "c3", matchedAppNumber: "5", matchedAppReport: "[5](reports/999.md)", matchedAppStatus: "Applied", suggestedStatus: "Rejected" },
      { id: "c4", matchedAppNumber: "8", matchedAppStatus: "Applied", suggestedStatus: "Offer" },
    ],
    { id: "c1", matchedAppNumber: "5", matchedAppReport: "[5](reports/005.md)", matchedAppStatus: "Applied", suggestedStatus: "Interview" },
  );
  assert.equal(synced[0].matchedAppStatus, "Interview");
  assert.equal(synced[1].matchedAppStatus, "Interview");
  assert.equal(synced[2].matchedAppStatus, "Applied");
  assert.equal(synced[3].matchedAppStatus, "Applied");
});
