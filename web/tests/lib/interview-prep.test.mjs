import { test } from "node:test";
import assert from "node:assert/strict";
import {
  debriefHeaderLine,
  debriefHeadingMatches,
  formatDebriefSection,
  nextDebriefRoundNumber,
  parseDebriefConfidence,
  resolveDebriefFileName,
  resolveDisambiguatedDebriefFileName,
  studyPlanDayTopic,
} from "../../src/lib/interview-prep.mjs";

test("resolveDebriefFileName matches {company-slug}-{role-slug}.md and keeps non-Latin names distinct", () => {
  assert.equal(resolveDebriefFileName("Acme Corp", "Staff Engineer"), "acme-corp-staff-engineer.md");
  assert.equal(resolveDebriefFileName("Acme Corp"), "acme-corp.md");
  const tokyo = resolveDebriefFileName("東京", "Backend Engineer");
  const osaka = resolveDebriefFileName("大阪", "Backend Engineer");
  assert.ok(tokyo && osaka);
  assert.notEqual(tokyo, osaka);
  const mixedTokyo = resolveDebriefFileName("Acme 東京", "Engineer");
  const mixedOsaka = resolveDebriefFileName("Acme 大阪", "Engineer");
  assert.ok(mixedTokyo && mixedOsaka);
  assert.notEqual(mixedTokyo, mixedOsaka);
  assert.equal(resolveDebriefFileName("..."), null);
});

test("nextDebriefRoundNumber and formatDebriefSection align with modes/interview/debrief.md", () => {
  assert.equal(nextDebriefRoundNumber("# Prep"), 1);
  assert.equal(nextDebriefRoundNumber("## Round 1 Debrief — 2026-12-01\n## Round 3 Debrief — 2026-12-02"), 4);
  assert.equal(nextDebriefRoundNumber("## Round 1 Debrief — 2026-12-01", "Round 2 Technical"), 2);

  const section = formatDebriefSection({
    roundNumber: 2,
    date: "2026-12-04",
    role: "Staff Engineer",
    roundType: "System Design",
    confidence: 4,
    question: "Design a queue",
    answer: "Partitioned log",
    notes: "Follow up on backpressure",
  });
  assert.match(section, /^(\r?\n)?## Round 2 Debrief — 2026-12-04/m);
  assert.match(section, /\*\*Round type:\*\* System Design/);
});

test("parseDebriefConfidence rejects non-primitive conversion traps", () => {
  assert.deepEqual(parseDebriefConfidence(undefined), { ok: true, value: 3 });
  assert.deepEqual(parseDebriefConfidence(99), { ok: true, value: 5 });
  assert.equal(parseDebriefConfidence({ toString: 0 }).ok, false);
  assert.equal(parseDebriefConfidence(NaN).ok, false);
});

test("studyPlanDayTopic preserves final-day prep labels on 1-, 2-, and 3-day plans", () => {
  assert.match(studyPlanDayTopic(0, 1), /Final Mock Run/);
  assert.match(studyPlanDayTopic(0, 2), /System Architecture/);
  assert.match(studyPlanDayTopic(1, 2), /Final Mock Run/);
  assert.match(studyPlanDayTopic(0, 3), /System Architecture/);
  assert.match(studyPlanDayTopic(1, 3), /STAR\+R Stories/);
  assert.match(studyPlanDayTopic(2, 3), /Final Mock Run/);
  assert.match(studyPlanDayTopic(2, 5), /Live Coding/);
  assert.match(studyPlanDayTopic(4, 5), /Final Mock Run/);
});

test("debriefHeadingMatches detects slug collisions like Acme/AI Engineer vs Acme AI/Engineer", () => {
  const firstHeading = debriefHeaderLine("Acme", "AI Engineer");
  assert.equal(debriefHeadingMatches(firstHeading, "Acme", "AI Engineer"), true);
  assert.equal(debriefHeadingMatches(firstHeading, "Acme AI", "Engineer"), false);
  const disambiguated = resolveDisambiguatedDebriefFileName("Acme AI", "Engineer");
  assert.ok(disambiguated && disambiguated !== resolveDebriefFileName("Acme", "AI Engineer"));
});
