/**
 * tests/invite-match.test.mjs — regression tests for invite-match.mjs's ambiguous-
 * match ranking, which is the part most likely to silently regress: a wrong
 * top candidate is worse than no candidate at all. Also covers the #2098
 * rejection-classification and --apply-to-Rejected additions.
 *
 * Run: node test-all.mjs --only invite-match
 *      Running the file directly prints the same ✅/❌ lines, but a
 *      discovered suite reports through the shared counters and never
 *      exits — so a direct run returns 0 even when assertions fail.
 */

import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { tmpdir } from 'os';
import { execFileSync, spawnSync } from 'child_process';
import { parseTrackerRow, resolveColumns, trackerRowIdentity } from '../tracker-parse.mjs';
import { matchInvite, normalizeCompanyName, companySimilarity, extractCompany, extractInterviewer, extractDate, extractInterviewDate, formatInviteNote, extractReqId, extractPlatform, isAIInterviewerPlatform, classifyEmail, analyzeInvite, applyStatusUpdate, applyRejectionStatus, applyInviteStatus, selectApplyTarget } from '../invite-match.mjs';
import { pass, fail } from './helpers.mjs';

console.log('\ninvite-match.mjs — interview invite matching');

const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'invite-match.mjs');


function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass(label);
  else fail(`${label} — expected ${e}, got ${a}`);
}

const rows = [
  { num: 201, company: 'Northwind Traders', role: 'Ops Coordinator', status: 'Applied', date: '2026-05-01', notes: '' },
  { num: 202, company: 'Northwind Traders', role: 'HR Assistant', status: 'Interview', date: '2026-05-15', notes: '' },
  { num: 203, company: 'Northwind Traders', role: 'Analyst', status: 'Rejected', date: '2026-04-10', notes: 'Rejected 2026-04-20' },
];

// Three tracker rows for the same company at three different statuses — the
// Interview row must outrank both Applied and Rejected, since an in-progress
// interview is the most likely thing a new invite email is about.
const result = matchInvite({ company: 'Northwind Traders', date: null, reqId: null }, rows);
eq('all three same-company candidates are returned, not just the top one', result.length, 3);
eq('Interview-status row ranks first among same-name candidates', result[0].appNumber, 202);
eq('Rejected-status row ranks last among same-name candidates', result[result.length - 1].appNumber, 203);

// A company name that only partially overlaps (e.g. recruiter drops a
// division name) must still resolve, but must not outrank an exact match
// when both are present in the tracker.
const mixedRows = [
  ...rows,
  { num: 204, company: 'Northwind', role: 'Coordinator', status: 'Applied', date: '2026-06-01', notes: '' },
];
const partial = matchInvite({ company: 'Northwind', date: null, reqId: null }, mixedRows);
eq('exact "Northwind" match outranks the longer "Northwind Traders" partial matches', partial[0].appNumber, 204);

// normalizeCompanyName must be idempotent — normalizing an already-normalized
// string must return it unchanged, otherwise repeated normalization could
// drift the matching key across call sites.
const once = normalizeCompanyName('Acme Technologies Inc.');
eq('normalizeCompanyName is idempotent', normalizeCompanyName(once), once);

// A req ID that appears verbatim in a row's notes must outrank a same-name
// row without it, even though both have identical name similarity — this is
// the strongest disambiguation signal the matcher has, so it must actually
// move the ranking, not just add a negligible tiebreaker.
const reqIdRows = [
  { num: 301, company: 'Fabrikam', role: 'Engineer', status: 'Applied', date: '2026-05-01', notes: '' },
  { num: 302, company: 'Fabrikam', role: 'Engineer II', status: 'Applied', date: '2026-05-02', notes: 'req R-4821 mentioned' },
];
const reqIdResult = matchInvite({ company: 'Fabrikam', date: null, reqId: 'R-4821' }, reqIdRows);
eq('row with matching reqId in notes outranks identical-name row without it', reqIdResult[0].appNumber, 302);

// The req-ID boost must be case-insensitive: the invite and the tracker
// notes may case the same ID differently ("r-4821" vs "R-4821"), and a
// casing mismatch silently dropping the strongest signal is exactly the
// kind of regression this suite exists to catch.
const reqIdCaseResult = matchInvite({ company: 'Fabrikam', date: null, reqId: 'r-4821' }, reqIdRows);
eq('reqId boost still applies when invite cases the ID differently than the notes', reqIdCaseResult[0].appNumber, 302);

// Two distinct companies that each end in a *different pair* of chained
// generic descriptor words must not erode down to the same root — this is
// the actual over-stripping bug raised on PR #1497: chaining generic-word
// removal (not just legal-suffix removal) let "X Solutions Group" and
// "X Technologies Holdings" both collapse all the way to "x". Limiting
// generic-descriptor stripping to a single, non-chained pass stops at the
// first strip instead of eating through both words.
eq(
  'chained generic descriptors ("Solutions Group" vs "Technologies Holdings") do not erode to the same key',
  normalizeCompanyName('Northwind Solutions Group') === normalizeCompanyName('Northwind Technologies Holdings'),
  false
);

// extractPlatform — deterministic call-platform detection (issue #2126).
// A meeting-platform URL always wins over a phone-number pattern that might
// also be present in the same text (e.g. a dial-in fallback line under a
// Zoom link) — the video link is the actual call medium in that case.
eq('Zoom URL detected as Zoom', extractPlatform('Join: https://us05web.zoom.us/j/9998887777'), 'Zoom');
eq('Teams (microsoft.com) URL detected as Microsoft Teams', extractPlatform('https://teams.microsoft.com/l/meetup-join/abc'), 'Microsoft Teams');
eq('Teams (live.com) URL detected as Microsoft Teams', extractPlatform('https://teams.live.com/meet/abc'), 'Microsoft Teams');
eq('Meet URL detected as Google Meet', extractPlatform('https://meet.google.com/xyz-abcd-efg'), 'Google Meet');
eq('phone number with no meeting URL detected as Phone', extractPlatform('We will call you at 416-555-0199 for the screen.'), 'Phone');
eq('meeting URL outranks a phone-number fallback line in the same text', extractPlatform('Zoom: https://zoom.us/j/1234567890\nDial-in: 416-555-0199'), 'Zoom');
eq('no platform or phone signal returns null', extractPlatform('Please confirm your availability for the interview.'), null);
// Lookalike hosts / email addresses must never be reported as a real
// meeting platform — "silence stays silence" (issue #2128 review finding).
eq('lookalike host (notzoom.us) is not detected as Zoom', extractPlatform('Please visit https://notzoom.us for details.'), null);
eq('email address containing zoom.us is not detected as Zoom', extractPlatform('Contact support@zoom.us with questions.'), null);
eq('lookalike domain (teams.microsoft.com.evil.example) is not detected as Microsoft Teams', extractPlatform('See https://teams.microsoft.com.evil.example for the link.'), null);
// A platform-looking host must only be recognized at a true URL authority
// boundary — not as a path segment or query value on an unrelated host
// (issue #2128 review finding).
eq('does not detect a platform-looking URL path (Zoom)', extractPlatform('See https://example.com/zoom.us for details.'), null);
eq('does not detect a platform-looking query value (Zoom)', extractPlatform('See https://example.com?next=zoom.us for details.'), null);
eq('does not detect a platform-looking URL path (Microsoft Teams)', extractPlatform('See https://example.com/teams.microsoft.com for details.'), null);
eq('does not detect a platform-looking query value (Microsoft Teams)', extractPlatform('See https://example.com?next=teams.microsoft.com for details.'), null);
eq('does not detect a platform-looking URL path (Google Meet)', extractPlatform('See https://example.com/meet.google.com for details.'), null);
eq('does not detect a platform-looking query value (Google Meet)', extractPlatform('See https://example.com?next=meet.google.com for details.'), null);
// An explicit port in the URL authority must not block detection (issue
// #2128 review finding).
eq('Zoom URL with explicit port detected as Zoom', extractPlatform('Join: https://zoom.us:443/j/123456789'), 'Zoom');
eq('Microsoft Teams URL with explicit port detected as Microsoft Teams', extractPlatform('https://teams.microsoft.com:8443/l/meetup-join/abc'), 'Microsoft Teams');
eq('Google Meet URL with explicit port detected as Google Meet', extractPlatform('https://meet.google.com:443/xyz-abcd-efg'), 'Google Meet');

// extractPlatform + isAIInterviewerPlatform — AI-interviewer platform
// detection (issue #2673). Alex/Apriora and HireVue are both detected and
// named as platforms by extractPlatform() (matching the existing
// Zoom/Teams/Meet naming convention: a specific platform name, not a
// generic label). Only Alex/Apriora is asserted as *confirmed* AI-led by
// isAIInterviewerPlatform() — its host is single-purpose, always AI-led by
// product design. HireVue is deliberately NOT asserted as confirmed-AI:
// per CodeRabbit review on #2676, HireVue is a multi-modal platform
// (on-demand recorded screening, live human-conducted interviews, and a
// separate "AI Interviewer" product all share the hirevue.com domain) with
// no public discriminator that reliably tells which modality a given
// invite link is for, so treating every HireVue match as confirmed-AI
// would be a guess, not a detection.
eq('Alex (meet.alex.com) URL detected as Alex', extractPlatform('Your interview link: https://meet.alex.com/room/abc123'), 'Alex');
eq('Alex (bare alex.com) URL detected as Alex', extractPlatform('Please join at https://alex.com/i/xyz789'), 'Alex');
eq('HireVue URL detected as HireVue (platform detection, modality-independent)', extractPlatform('Complete your on-demand interview: https://app.hirevue.com/interview/abc'), 'HireVue');
eq('HireVue URL with explicit port detected as HireVue', extractPlatform('https://hirevue.com:443/interview/abc'), 'HireVue');

eq('isAIInterviewerPlatform is true for an Alex URL', isAIInterviewerPlatform('Your interview link: https://meet.alex.com/room/abc123'), true);
eq('isAIInterviewerPlatform is true for a bare alex.com URL', isAIInterviewerPlatform('Please join at https://alex.com/i/xyz789'), true);
// HireVue is detected as a platform above, but must NOT be asserted as
// confirmed AI-interviewer — modality unconfirmed, not asserted AI-led.
eq('isAIInterviewerPlatform is false for a HireVue URL (modality unconfirmed)', isAIInterviewerPlatform('Complete your on-demand interview: https://app.hirevue.com/interview/abc'), false);
eq('isAIInterviewerPlatform is false for a HireVue URL even when framed as a live interview', isAIInterviewerPlatform('Join your live HireVue interview: https://app.hirevue.com/interview/abc'), false);

// Existing Zoom/Teams/Meet/Phone paths must remain unaffected by the new
// AI-interviewer patterns — both in what extractPlatform() reports and in
// isAIInterviewerPlatform() correctly reporting false for all of them.
eq('Zoom URL still detected as Zoom (unaffected by AI-interviewer patterns)', extractPlatform('Join: https://us05web.zoom.us/j/9998887777'), 'Zoom');
eq('Microsoft Teams URL still detected as Microsoft Teams (unaffected by AI-interviewer patterns)', extractPlatform('https://teams.microsoft.com/l/meetup-join/abc'), 'Microsoft Teams');
eq('Google Meet URL still detected as Google Meet (unaffected by AI-interviewer patterns)', extractPlatform('https://meet.google.com/xyz-abcd-efg'), 'Google Meet');
eq('phone number still detected as Phone (unaffected by AI-interviewer patterns)', extractPlatform('We will call you at 416-555-0199 for the screen.'), 'Phone');
eq('isAIInterviewerPlatform is false for a Zoom URL', isAIInterviewerPlatform('Join: https://us05web.zoom.us/j/9998887777'), false);
eq('isAIInterviewerPlatform is false for a Microsoft Teams URL', isAIInterviewerPlatform('https://teams.microsoft.com/l/meetup-join/abc'), false);
eq('isAIInterviewerPlatform is false for a Google Meet URL', isAIInterviewerPlatform('https://meet.google.com/xyz-abcd-efg'), false);
eq('isAIInterviewerPlatform is false for a phone-only invite', isAIInterviewerPlatform('We will call you at 416-555-0199 for the screen.'), false);
eq('isAIInterviewerPlatform is false when nothing plausible is present', isAIInterviewerPlatform('Please confirm your availability for the interview.'), false);
eq('isAIInterviewerPlatform is false for empty text', isAIInterviewerPlatform(''), false);

// Multi-link regression (#2676 review, santifer): Alex also sells a
// "Coordinator" product that schedules human-conducted rounds and sends the
// calendar invite/reminder itself, so an alex.com link legitimately appears
// alongside a human meeting-platform link. isAIInterviewerPlatform() must
// derive its answer from the SAME first-match extractPlatform() picks, not
// scan independently for any AI-flagged pattern anywhere in the text — a
// Zoom (or Teams) link that wins the match must resolve the platform to the
// human tool and keep isAIInterviewerPlatform() false, even with alex.com
// also present in the body.
{
  const zoomAndAlexBody = 'Join via Zoom: https://us05web.zoom.us/j/9998887777 (reminders sent via https://alex.com/i/xyz789)';
  eq('multi-link body (Zoom + alex.com) resolves platform to Zoom', extractPlatform(zoomAndAlexBody), 'Zoom');
  eq('multi-link body (Zoom + alex.com) is not flagged as AI interviewer', isAIInterviewerPlatform(zoomAndAlexBody), false);
}
{
  const teamsAndAlexBody = 'Join via Microsoft Teams: https://teams.microsoft.com/l/meetup-join/abc (coordinated via https://alex.com/i/xyz789)';
  eq('multi-link body (Teams + alex.com) resolves platform to Microsoft Teams', extractPlatform(teamsAndAlexBody), 'Microsoft Teams');
  eq('multi-link body (Teams + alex.com) is not flagged as AI interviewer', isAIInterviewerPlatform(teamsAndAlexBody), false);
}

// Lookalike hosts must not be detected as Alex/HireVue either, same
// discipline as the existing Zoom/Teams/Meet lookalike-host guards.
eq('lookalike host (notalex.com) is not detected as Alex', extractPlatform('Please visit https://notalex.com for details.'), null);
eq('email address containing alex.com is not detected as Alex', extractPlatform('Contact support@alex.com with questions.'), null);
eq('lookalike host (nothirevue.com) is not detected as HireVue', extractPlatform('Please visit https://nothirevue.com for details.'), null);
eq('does not detect a platform-looking URL path (Alex)', extractPlatform('See https://example.com/alex.com for details.'), null);
eq('does not detect a platform-looking URL path (HireVue)', extractPlatform('See https://example.com/hirevue.com for details.'), null);

// A platform-looking host must only be recognized at a true URL authority
// boundary, not as a query value on an unrelated host — same discipline as
// the existing Zoom/Teams/Meet query-value guards (issue #2128 review
// finding), extended to the new Alex/HireVue patterns.
eq('does not detect a platform-looking query value (Alex)', extractPlatform('See https://example.com?next=alex.com for details.'), null);
eq('does not detect a platform-looking query value (HireVue)', extractPlatform('See https://example.com?next=hirevue.com for details.'), null);
eq('isAIInterviewerPlatform is false for a platform-looking query value (Alex)', isAIInterviewerPlatform('See https://example.com?next=alex.com for details.'), false);
eq('isAIInterviewerPlatform is false for a platform-looking query value (HireVue)', isAIInterviewerPlatform('See https://example.com?next=hirevue.com for details.'), false);

// --- #2098: rejection classification is unaffected-invite-classification regression check ---

eq('invite-phrased text still classifies as "invite" (no regression)', classifyEmail('Looking forward to interviewing with you next week for the Analyst role.').classification, 'invite');
eq('rejection-phrased text classifies as "rejection"', classifyEmail('Unfortunately, we have decided to move forward with other candidates.').classification, 'rejection');
eq('unrelated text classifies as "unknown"', classifyEmail('Your order has shipped.').classification, 'unknown');

// --- CodeRabbit PR #2100: "unfortunately" is corroborating-only, never sufficient alone ---
// The exact false-positive named in review: a reschedule email that happens
// to use "unfortunately" for an unrelated reason must not be misclassified
// as a rejection, since --apply would otherwise mark an active application
// Rejected on a single generic word.
const rescheduleOnly = classifyEmail('Unfortunately we need to push your interview to next Tuesday due to a scheduling conflict.');
eq('"unfortunately" alone (benign reschedule) does not classify as rejection', rescheduleOnly.classification === 'rejection', false);

// A real rejection that happens to also use "unfortunately" alongside a
// genuine strong rejection phrase must still classify as rejection — the
// weak phrase is corroborating, not disqualifying.
const weakPlusStrong = classifyEmail('Unfortunately, we have decided not to move forward with your application for this role.');
eq('"unfortunately" alongside a strong rejection phrase still classifies as rejection', weakPlusStrong.classification, 'rejection');

// matchedPhrases must be exposed and populated so a human/agent can
// sanity-check a rejection classification before trusting an --apply write.
const rejectionPhraseCheck = classifyEmail('We regret to inform you that you have not been selected.');
eq('matchedPhrases is a non-empty array for a rejection classification', Array.isArray(rejectionPhraseCheck.matchedPhrases) && rejectionPhraseCheck.matchedPhrases.length > 0, true);

const invitePhraseCheck = classifyEmail('We would like to invite you to schedule your phone screen for next week.');
eq('matchedPhrases includes the specific invite phrase that matched', invitePhraseCheck.matchedPhrases.includes('schedule your phone screen'), true);

const invitePastRows = [
  { num: 401, company: 'Fabrikam', role: 'Engineer', status: 'Applied', date: '2026-06-01', notes: '' },
];
const inviteAnalysis = analyzeInvite('Schedule Your Phone Screen – Fabrikam Opportunity', invitePastRows);
eq('analyzeInvite classification for an invite email is "invite" (matching behavior unchanged from before #2098)', inviteAnalysis.classification, 'invite');
eq('analyzeInvite still returns the same candidates for an invite email as before #2098', inviteAnalysis.candidates.length, 1);

// A benign reschedule email ("unfortunately" only, no strong rejection cue)
// against a real tracker row must not classify as rejection end-to-end —
// this is what keeps --apply from refusing correctly rather than writing.
const rescheduleAnalysis = analyzeInvite(
  'Company: Fabrikam\nUnfortunately we need to push your interview to next Tuesday due to a scheduling conflict.',
  invitePastRows
);
eq('analyzeInvite does not classify a benign reschedule email as rejection', rescheduleAnalysis.classification === 'rejection', false);

// --- #2098: --apply-to-Rejected path (applyRejectionStatus, real sandboxed tracker) ---

function makeSandboxTracker(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'co-invitematch-unit-'));
  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, [
    '# Applications Tracker',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    ...rows,
    '',
  ].join('\n'));
  return { dir, tracker };
}

{
  const sb = makeSandboxTracker([
    '| 1 | 2026-06-01 | Fabrikam | Engineer | 4.0/5 | Applied | ❌ | — | — |',
  ]);
  const applied = applyRejectionStatus(1, { appsFile: sb.tracker });
  eq('applyRejectionStatus (single confident match) reports the Rejected transition', applied.newStatus, 'Rejected');
  eq('applyRejectionStatus (single confident match) reports changed:true', applied.changed, true);
  const content = readFileSync(sb.tracker, 'utf-8');
  eq('applyRejectionStatus actually writes Rejected to the tracker on disk', /\|\s*Rejected\s*\|/.test(content), true);
  rmSync(sb.dir, { recursive: true, force: true });
}

{
  // Re-running against an already-Rejected row must be a safe no-op, not an error.
  const sb = makeSandboxTracker([
    '| 1 | 2026-06-01 | Fabrikam | Engineer | 4.0/5 | Rejected | ❌ | — | — |',
  ]);
  const applied = applyRejectionStatus(1, { appsFile: sb.tracker });
  eq('applyRejectionStatus is idempotent — no-op re-run reports changed:false', applied.changed, false);
  eq('applyRejectionStatus idempotent re-run still reports newStatus Rejected', applied.newStatus, 'Rejected');
  rmSync(sb.dir, { recursive: true, force: true });
}

{
  // A tracker # that doesn't exist must fail structured, not throw uncaught.
  const sb = makeSandboxTracker([
    '| 1 | 2026-06-01 | Fabrikam | Engineer | 4.0/5 | Applied | ❌ | — | — |',
  ]);
  const applied = applyRejectionStatus(999, { appsFile: sb.tracker });
  eq('applyRejectionStatus on a nonexistent tracker # reports a structured error, not a thrown exception', typeof applied.error, 'string');
  rmSync(sb.dir, { recursive: true, force: true });
}

// --- #1960: --apply-to-Interview path (applyInviteStatus, real sandboxed tracker) ---

{
  const sb = makeSandboxTracker([
    '| 1 | 2026-06-01 | Fabrikam | Engineer | 4.0/5 | Applied | ❌ | — | — |',
  ]);
  const applied = applyInviteStatus(1, { date: '2026-06-15', interviewer: 'Jane Doe' }, { appsFile: sb.tracker });
  eq('applyInviteStatus reports the Interview transition', applied.newStatus, 'Interview');
  eq('applyInviteStatus reports changed:true', applied.changed, true);
  const content = readFileSync(sb.tracker, 'utf-8');
  eq('applyInviteStatus actually writes Interview to the tracker on disk', /\|\s*Interview\s*\|/.test(content), true);
  eq('applyInviteStatus records date and interviewer in the notes column', content.includes('Interview: 2026-06-15 with Jane Doe'), true);
  rmSync(sb.dir, { recursive: true, force: true });
}

{
  // Re-running against an already-Interview row must be a safe no-op.
  const sb = makeSandboxTracker([
    '| 1 | 2026-06-01 | Fabrikam | Engineer | 4.0/5 | Interview | ❌ | — | Interview: 2026-06-15 with Jane Doe |',
  ]);
  const applied = applyInviteStatus(1, { date: '2026-06-15', interviewer: 'Jane Doe' }, { appsFile: sb.tracker });
  eq('applyInviteStatus is idempotent — no-op re-run reports changed:false', applied.changed, false);
  eq('applyInviteStatus idempotent re-run still reports newStatus Interview', applied.newStatus, 'Interview');
  rmSync(sb.dir, { recursive: true, force: true });
}

{
  // A tracker # that doesn't exist must fail structured, not throw uncaught.
  const sb = makeSandboxTracker([
    '| 1 | 2026-06-01 | Fabrikam | Engineer | 4.0/5 | Applied | ❌ | — | — |',
  ]);
  const applied = applyInviteStatus(999, {}, { appsFile: sb.tracker });
  eq('applyInviteStatus on a nonexistent tracker # reports a structured error, not a thrown exception', typeof applied.error, 'string');
  rmSync(sb.dir, { recursive: true, force: true });
}

// --- #2100 CodeRabbit major finding: --apply's sole-candidate branch must
// require a confidence gate, not auto-select any single fuzzy match ---

// End-to-end: a company name that only partially overlaps the tracker row
// (a fuzzy, non-exact match) paired with a genuine strong rejection phrase
// still resolves to exactly one candidate — but that candidate must NOT be
// auto-applied, since the company match itself is low-confidence. This is
// the unsafe scenario CodeRabbit named on the old unconditional
// `result.candidates.length === 1` branch (line 768-769).
const fuzzySoleMatchRows = [
  { num: 601, company: 'Example Industries Global Holdings', role: 'Analyst', status: 'Applied', date: '2026-05-01', notes: '' },
];
const fuzzySoleMatchText = 'Company: Example Industries\nWe regret to inform you that we have decided not to move forward with your application for this role.';
const fuzzySoleMatchResult = analyzeInvite(fuzzySoleMatchText, fuzzySoleMatchRows);
eq('weak sole-match fixture: exactly one candidate matched (fuzzy, not exact, company name)', fuzzySoleMatchResult.candidates.length, 1);
eq('weak sole-match fixture: the sole candidate is not an exact company-name match', fuzzySoleMatchResult.candidates[0].nameScore === 1, false);
eq('weak sole-match fixture: classification is still "rejection" (strong phrase present)', fuzzySoleMatchResult.classification, 'rejection');
eq('weak sole-match fixture: phraseStrength is "strong"', fuzzySoleMatchResult.phraseStrength, 'strong');

const fuzzySoleMatchSelection = selectApplyTarget(fuzzySoleMatchResult, null);
eq('selectApplyTarget refuses to auto-apply a sole candidate that is only a fuzzy/partial company-name match, even with a strong rejection phrase', !!fuzzySoleMatchSelection.error, true);
eq('selectApplyTarget refusal on the fuzzy sole-match case uses exit code 2 (same as other non-ambiguous refusals)', fuzzySoleMatchSelection.code, 2);
eq('selectApplyTarget exposes the near-miss candidate so the caller can report it', fuzzySoleMatchSelection.candidate && fuzzySoleMatchSelection.candidate.appNumber, 601);

// The same weak sole match is auto-applied only once an exact company name
// is available to raise it above the confidence bar — confirms the gate is
// actually keyed on nameScore, not some other side effect of the fixture.
const exactSoleMatchRows = [
  { num: 602, company: 'Example Industries', role: 'Analyst', status: 'Applied', date: '2026-05-01', notes: '' },
];
const exactSoleMatchResult = analyzeInvite(fuzzySoleMatchText, exactSoleMatchRows);
const exactSoleMatchSelection = selectApplyTarget(exactSoleMatchResult, null);
eq('selectApplyTarget auto-applies a sole candidate once it is an exact company-name match with a strong rejection phrase', !exactSoleMatchSelection.error && exactSoleMatchSelection.target.appNumber, 602);

// An exact company-name match with only a weak ("unfortunately"-only)
// classification must also refuse — the gate requires BOTH conditions, not
// either one alone.
const exactButWeakText = 'Company: Example Industries\nUnfortunately we need to push your interview to next Tuesday due to a scheduling conflict.';
const exactButWeakResult = analyzeInvite(exactButWeakText, exactSoleMatchRows);
eq('exact-company/weak-phrase fixture does not classify as rejection at all (benign reschedule)', exactButWeakResult.classification === 'rejection', false);
// classifyEmail's own "unfortunately"-alone phrasing already refuses via the
// classification gate above --apply's candidate-selection step; this
// confirms selectApplyTarget is never even reached in that case since the
// CLI's classification check runs first (see the --apply block in
// invite-match.mjs).

// --- maintainer finding, PR #2100 review comment 2026-08-07: realistic
// non-rejection emails must never classify as `rejection`. This is the exact
// asymmetry the review named: a false `rejection` marks a live application
// dead via --apply's irreversible tracker write, while a missed rejection
// only costs one unnecessary follow-up. Full realistic email bodies, not
// isolated phrase fragments, since classifyEmail works on full text. ---

const rescheduleFullEmail = 'Hi Jamie,\n\nThanks for your flexibility — we need to reschedule your interview to next week. Something came up on our end and we want to make sure we can give you our full attention. Would Tuesday or Thursday afternoon work?\n\nSorry for the back and forth.\n\nBest,\nRecruiting Team';
const rescheduleFullResult = classifyEmail(rescheduleFullEmail);
eq('realistic reschedule email does not classify as rejection', rescheduleFullResult.classification === 'rejection', false);
eq('realistic reschedule email does not report phraseStrength "strong"', rescheduleFullResult.phraseStrength === 'strong', false);

const delayApologyFullEmail = 'Hi Alex,\n\nApologies for the delay in getting back to you — we\'re still reviewing candidates for this role and expect to have an update within the next week. Thanks so much for your patience.\n\nBest,\nTalent Acquisition Team';
const delayApologyFullResult = classifyEmail(delayApologyFullEmail);
eq('realistic delay-apology email does not classify as rejection', delayApologyFullResult.classification === 'rejection', false);
eq('realistic delay-apology email does not report phraseStrength "strong"', delayApologyFullResult.phraseStrength === 'strong', false);

const redundancyFullEmail = 'Hi team,\n\nWe regret to inform everyone that, following today\'s town hall, the company will be closing our satellite office as part of a broader restructuring, and several roles across departments are affected. To be clear, this update is unrelated to any individual candidate applications currently in progress — those pipelines continue as normal.\n\nThank you for your understanding.\n\nPeople Team';
const redundancyFullResult = classifyEmail(redundancyFullEmail);
eq('unrelated company-wide redundancy announcement does not classify as rejection', redundancyFullResult.classification === 'rejection', false);
eq('unrelated company-wide redundancy announcement does not report phraseStrength "strong"', redundancyFullResult.phraseStrength === 'strong', false);

// --- extractCompany must not be ASCII-only ---
// COMPANY_LINE_PATTERNS used `[A-Z][\w.,&' -]{1,60}?`, and `\w` is ASCII-only
// in JS: the lazy match could not cross the `e` with an acute accent in a name
// like Nestle, so the terminator it was waiting for never arrived and the whole
// pattern failed. The leading `[A-Z]` refused a non-Latin first letter for the
// same reason. normalizeCompanyName() was already script-preserving (#2517), so
// the miss sat one function earlier: extraction returned null, matchInvite() got
// no company, and an invite from a company sitting right there in the tracker
// produced zero candidates.

const accented = [
  ['Your interview with <accented name>', 'Your interview with Nestl\u00e9', 'Nestl\u00e9'],
  ['Interview at <accented name> for <role>', 'Interview at Nestl\u00e9 for Senior Engineer', 'Nestl\u00e9'],
  ['Phone screen - <accented name>', 'Phone screen - Nestl\u00e9', 'Nestl\u00e9'],
  ['Schedule your interview - <accented name> opportunity', 'Schedule your interview - Nestl\u00e9 opportunity', 'Nestl\u00e9'],
  ['an umlaut mid-name does not truncate the company', 'Your interview with M\u00fcnchen Analytics', 'M\u00fcnchen Analytics'],
  ['a Cyrillic name is extracted, not refused by the leading [A-Z]', 'Your interview with \u042f\u043d\u0434\u0435\u043a\u0441', '\u042f\u043d\u0434\u0435\u043a\u0441'],
  ['a Japanese name is extracted (no case distinction to lead with)', 'Your interview with \u682a\u5f0f\u4f1a\u793e\u65e5\u7acb\u88fd\u4f5c\u6240', '\u682a\u5f0f\u4f1a\u793e\u65e5\u7acb\u88fd\u4f5c\u6240'],
];
for (const [label, text, expected] of accented) {
  eq(`extractCompany: ${label}`, extractCompany(text), expected);
}

// The ASCII phrasings are unchanged by the Unicode classes, including the
// known trailing-clause weakness ("on Monday" is swallowed), which this PR
// deliberately does not touch.
const ascii = [
  ['Your interview with Acme', 'Acme'],
  ['Interview at Acme for Senior Engineer', 'Acme'],
  ['Phone screen - Acme', 'Acme'],
  ['Schedule your interview - Acme opportunity', 'Acme'],
  ['Company: Acme Corporation', 'Acme Corporation'],
  ['Interview at Acme Inc on Monday', 'Acme Inc on Monday'],
  // `\w` (ASCII-only) included `_`; the Unicode replacement class must too,
  // or a company name with an underscore hits the exact same "no reachable
  // terminator" failure this PR fixes for accented and non-Latin names.
  ['Interview with Acme_Corp for Senior Engineer', 'Acme_Corp'],
  ['Your interview with Acme_Corp', 'Acme_Corp'],
  ['Phone screen - Acme_Corp', 'Acme_Corp'],
  ['Nothing that looks like an invite line at all.', null],
];
for (const [text, expected] of ascii) {
  eq(`extractCompany (ASCII unchanged): ${JSON.stringify(text)}`, extractCompany(text), expected);
}

// End to end: the tracker row exists, so the invite must produce a candidate.
// This is what the user actually loses when extraction returns null.
const accentedRows = [
  { num: 301, company: 'Nestl\u00e9', role: 'Data Engineer', status: 'Applied', date: '2026-05-01', notes: '' },
];
const accentedInvite = analyzeInvite('Hi Jamie,\n\nInterview with Nestl\u00e9 for Data Engineer is confirmed.\n\nBest,\nRecruiting', accentedRows);
eq('an accented-company invite yields the company signal', accentedInvite.signals.company, 'Nestl\u00e9');
eq('an accented-company invite matches its tracker row', accentedInvite.candidates.length, 1);
eq('the matched row is the right one', accentedInvite.candidates[0]?.appNumber, 301);

// --- CLI flag-handling & help regression tests (#2854) ---

function runCli(args = []) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT_PATH, ...args], {
      encoding: 'utf-8',
      timeout: 10000,
      cwd: dirname(SCRIPT_PATH),
      stdio: ['pipe', 'pipe', 'pipe'],
      input: '',
    });
    return { status: 0, stdout, stderr: '', error: null };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout ? String(err.stdout) : '',
      stderr: err.stderr ? String(err.stderr) : '',
      error: err,
    };
  }
}

// 1. --help prints usage, documents both --help and -h, and exits 0
const helpResult = runCli(['--help']);
eq('CLI: --help exits with code 0', helpResult.status, 0);
eq('CLI: --help stdout contains Usage block', helpResult.stdout.includes('Usage:\n  node invite-match.mjs'), true);
eq('CLI: --help stdout documents --help', helpResult.stdout.includes('--help'), true);
eq('CLI: --help stdout documents -h', helpResult.stdout.includes('-h'), true);

// 2. -h prints the exact same usage block and exits 0
const hResult = runCli(['-h']);
eq('CLI: -h exits with code 0', hResult.status, 0);
eq('CLI: -h stdout matches --help stdout', hResult.stdout, helpResult.stdout);

// 3. --bogus exits non-zero and error output names --bogus
const bogusResult = runCli(['--bogus']);
eq('CLI: --bogus exits non-zero (code 1)', bogusResult.status, 1);
eq('CLI: --bogus stderr names the unrecognized flag', bogusResult.stderr.includes('--bogus'), true);
eq('CLI: --bogus stderr contains unrecognized flag message', bogusResult.stderr.includes('unrecognized flag(s)'), true);

// 4. --help --bogus exits non-zero and error output names --bogus (unknown-flag check before help exit)
const helpBogusResult = runCli(['--help', '--bogus']);
eq('CLI: --help --bogus exits non-zero (code 1)', helpBogusResult.status, 1);
eq('CLI: --help --bogus stderr names the unrecognized flag', helpBogusResult.stderr.includes('--bogus'), true);
eq('CLI: --help --bogus does not print usage on error', helpBogusResult.stdout.includes('Usage:'), false);

// 5. mistyped flag (e.g. --sumary) is rejected with exit code 1
const mistypedResult = runCli(['--sumary']);
eq('CLI: mistyped flag (--sumary) exits non-zero (code 1)', mistypedResult.status, 1);
eq('CLI: mistyped flag stderr names the mistyped flag', mistypedResult.stderr.includes('--sumary'), true);

// --- Cases ported from invite-match.mjs runSelfTest() (#5182) ---

// normalizeCompanyName: corporate suffixes, branding, whitespace, and Unicode script preservation
eq('strips "Corp." suffix', normalizeCompanyName('Acme Corp.'), 'acme');
eq('strips chained suffixes', normalizeCompanyName('Acme Technologies Inc.'), 'acme');
eq('drops parenthetical branding', normalizeCompanyName('Acme (Example Group)'), 'acme');
eq('"&" normalizes the same as "and"', normalizeCompanyName('Acme & Co') === normalizeCompanyName('Acme and Co'), true);
eq('trims and lowercases whitespace-padded input', normalizeCompanyName('  ACME   '), 'acme');
eq('a Japanese company name survives normalization, minus its trailing legal form', normalizeCompanyName('アクメ株式会社'), 'アクメ');
eq('a Japanese name with no legal form is unchanged', normalizeCompanyName('アクメ'), 'アクメ');
eq('a Cyrillic company name survives normalization and case-folds', normalizeCompanyName('Яндекс'), 'яндекс');
eq('two different non-Latin companies keep distinct keys', normalizeCompanyName('北京字节跳动') !== normalizeCompanyName('アクメ株式会社'), true);
eq('NFKC folds full-width to half-width', normalizeCompanyName('ＡＣＭＥ') === normalizeCompanyName('ACME'), true);
eq('a Korean company name survives normalization', normalizeCompanyName('삼성전자'), '삼성전자');
eq('a Ukrainian company name survives normalization and case-folds', normalizeCompanyName('Київстар'), 'київстар');
eq('an Arabic company name survives normalization, spaces intact', normalizeCompanyName('شركة النور'), 'شركة النور');
eq('a Devanagari name survives normalization', normalizeCompanyName('हिन्दी टेक'), 'हिन्दी टेक');
eq('Devanagari names differing only in matras keep distinct keys', normalizeCompanyName('कंपनी') !== normalizeCompanyName('कपनी'), true);
{
  const nonLatinRows = [
    { num: 1, company: 'アクメ株式会社', role: 'エンジニア', status: 'Applied', notes: '' },
    { num: 2, company: 'Acme Inc', role: 'Engineer', status: 'Applied', notes: '' },
  ];
  const jp = matchInvite({ company: 'アクメ株式会社' }, nonLatinRows);
  eq('an invite from a non-Latin company matches its own tracker row', jp.length === 1 && jp[0].appNumber === 1, true);
  const latin = matchInvite({ company: 'Acme Inc' }, nonLatinRows);
  eq('the Latin path still matches its own row, unchanged', latin.length === 1 && latin[0].appNumber === 2, true);
}

// companySimilarity
eq('identical strings score 1', companySimilarity('acme', 'acme'), 1);
eq('substring containment scores high', companySimilarity('acme example', 'acme') > 0.5, true);
eq('unrelated names score 0', companySimilarity('acme', 'globex'), 0);
eq('empty string never matches', companySimilarity('', 'acme'), 0);

// extractCompany heuristics
eq('extracts from "Company:" line', extractCompany('Company: Example Industries\nRole: Analyst'), 'Example Industries');
eq('extracts from generic "Schedule Your Phone Screen" subject', extractCompany('Schedule Your Phone Screen – Acme Opportunity'), 'Acme');
eq('extracts from "interviewing with X" phrasing', extractCompany('Looking forward to interviewing with Example Corp for the role.'), 'Example Corp');
eq('returns null when nothing plausible is found', extractCompany('no company signal here at all'), null);

// extractDate
eq('extracts ISO date', extractDate('Interview scheduled for 2026-07-09 at 4pm'), '2026-07-09');
eq('extracts named-month date', extractDate('See you on July 9, 2026'), '2026-07-09');
eq('returns null when no date is present', extractDate('no date mentioned'), null);
// A day the calendar does not have is never reported as the interview date.
eq('skips an impossible named-month date', extractDate('Interview on February 31, 2026'), null);
eq('skips a 31st in a 30-day month', extractDate('See you June 31, 2026'), null);
eq('skips an impossible ISO date', extractDate('Ref 2026-13-45'), null);
eq('skips Feb 29 off a leap year', extractDate('Interview on 2027-02-29'), null);
eq('keeps Feb 29 in a leap year', extractDate('Interview on February 29, 2028'), '2028-02-29');
eq('a bad ISO date does not hide a real one after it', extractDate('Ref 2026-02-30. Interview on 2026-07-09'), '2026-07-09');
eq('a bad ISO date does not hide a real named date', extractDate('Ref 2026-02-30. See you on July 9, 2026'), '2026-07-09');
eq('reads a lower-case month name', extractDate('see you on july 9, 2026'), '2026-07-09');

// extractReqId: labels, separator guards, and ReDoS probe
eq('extracts "Req ID:" token', extractReqId('Req ID: R260013984'), 'R260013984');
eq('extracts "Job ID:" token', extractReqId('Job ID: 43683'), '43683');
eq('returns null when no req-like token is present', extractReqId('no id here'), null);
eq('extracts a bare "requisition" label', extractReqId('requisition 26023019'), '26023019');
eq('extracts an abbreviated "Req" label', extractReqId('Req 32807'), '32807');
eq('extracts a letter-prefixed token via the labelled branch', extractReqId('Job Requisition ID: JR1234'), 'JR1234');
eq('returns null for empty text', extractReqId(''), null);
eq('a date after "job" is not a req id', extractReqId('your job application on 2026-08-16'), null);
eq('a colon before "id" does not make a req label', extractReqId('req:id 12345'), null);
eq('a hash before "id" does not make a req label', extractReqId('req#id 999888'), null);
eq('the job branch still requires whitespace before "id"', extractReqId('job#id 43683'), null);
eq('req: followed by id12345 captures the whole token, letters included', extractReqId('req:id12345'), 'id12345');
{
  const redosProbe = `Requisition ${' '.repeat(64000)}x`;
  const redosStart = Date.now();
  eq('a long non-matching run still yields null', extractReqId(redosProbe), null);
  const redosMs = Date.now() - redosStart;
  eq(`extractReqId does not backtrack quadratically (64K-space probe took ${redosMs}ms, was ~2.8s)`, redosMs < 1000, true);
}

// extractPlatform edge cases
eq('returns null for empty text (extractPlatform)', extractPlatform(''), null);

// matchInvite signal and tiebreak variations
{
  const fixtureRows = [
    { num: 101, company: 'Example Industries', role: 'Training Coordinator', status: 'Applied', date: '2026-06-01', notes: 'Req EX9001' },
    { num: 102, company: 'Example Industries', role: 'HR Generalist', status: 'Rejected', date: '2026-05-10', notes: 'Rejected 2026-05-20' },
    { num: 103, company: 'Acme Corp', role: 'Program Coordinator', status: 'Interview', date: '2026-06-15', notes: '' },
    { num: 104, company: 'Globex LLC', role: 'Analyst', status: 'Applied', date: '2026-06-20', notes: '' },
  ];
  const noSignal = matchInvite({ company: null, date: null, reqId: null }, fixtureRows);
  eq('no company signal → no candidates', noSignal.length, 0);

  const acmeMatch = matchInvite({ company: 'Acme Corp.', date: null, reqId: null }, fixtureRows);
  eq('matches "Acme Corp." to the Acme Corp tracker row despite suffix punctuation', acmeMatch.length === 1 && acmeMatch[0].appNumber === 103, true);

  const exampleMatch = matchInvite({ company: 'Example Industries', date: null, reqId: null }, fixtureRows);
  const reqBoosted = matchInvite({ company: 'Example Industries', date: null, reqId: 'EX9001' }, fixtureRows);
  eq('a req ID found in notes boosts that candidate\'s confidence', reqBoosted[0].appNumber === 101 && reqBoosted[0].matchConfidence > exampleMatch[0].matchConfidence, true);

  const noMatch = matchInvite({ company: 'Totally Unrelated Co', date: null, reqId: null }, fixtureRows);
  eq('unrelated company name returns no candidates', noMatch.length, 0);
}

// analyzeInvite end-to-end signal extraction
{
  const fixtureRows = [
    { num: 103, company: 'Acme Corp', role: 'Program Coordinator', status: 'Interview', date: '2026-06-15', notes: '' },
  ];
  const fullText = 'Schedule Your Phone Screen – Acme Opportunity\nInterview scheduled for 2026-07-09.\nJoin via Zoom: https://zoom.us/j/1234567890';
  const res = analyzeInvite(fullText, fixtureRows);
  eq('analyzeInvite extracts company end-to-end', res.signals.company, 'Acme');
  eq('analyzeInvite extracts date end-to-end', res.signals.date, '2026-07-09');
  eq('analyzeInvite extracts platform end-to-end', res.signals.platform, 'Zoom');
  eq('analyzeInvite returns the matched candidate end-to-end', res.candidates.length === 1 && res.candidates[0].appNumber === 103, true);
}

// classifyEmail phrase variants, precedence, and demoted phrases
eq('detects "decided not to move forward" as rejection', classifyEmail('Unfortunately, we have decided not to move forward with your application.').classification, 'rejection');
eq('detects "regret to inform" / "not been selected to advance" as rejection', classifyEmail('Thank you for your interest. We regret to inform you that you have not been selected to advance.').classification, 'rejection');
eq('detects "move forward with other candidates" as rejection', classifyEmail('After careful consideration, we have decided to move forward with other candidates whose qualifications more closely align with this role.').classification, 'rejection');
eq('detects "not able to offer you a position" as rejection', classifyEmail('Unfortunately, we are not able to offer you a position at this time.').classification, 'rejection');
eq('detects invite phrasing as "invite"', classifyEmail('We would like to invite you to schedule your phone screen for next week.').classification, 'invite');
eq('detects "interviewing with" as "invite"', classifyEmail('Looking forward to interviewing with you next Tuesday.').classification, 'invite');
eq('unrelated text classifies as "unknown"', classifyEmail('Thanks for your recent purchase, here is your receipt.').classification, 'unknown');
eq('empty text classifies as "unknown"', classifyEmail('').classification, 'unknown');
eq('rejection language wins when both invite and rejection phrasing appear (references a past interview)', classifyEmail('Thank you for interviewing with us last week. Unfortunately, we will not be moving forward with your application.').classification, 'rejection');

{
  const rescheduleOnly = classifyEmail('Unfortunately we need to push your interview to next Tuesday due to a scheduling conflict.');
  eq('"unfortunately"-only reschedule email classifies as unknown, not invite or rejection', rescheduleOnly.classification, 'unknown');

  const weakPlusStrong = classifyEmail('Unfortunately, we have decided not to move forward with your application at this time.');
  eq('matchedPhrases includes both the weak and strong phrase that co-occurred', weakPlusStrong.matchedPhrases.includes('unfortunately') && weakPlusStrong.matchedPhrases.includes('decided not to move forward'), true);
}

{
  const fixtureRows = [
    { num: 101, company: 'Example Industries', role: 'Training Coordinator', status: 'Applied', date: '2026-06-01', notes: '' },
    { num: 102, company: 'Example Industries', role: 'HR Generalist', status: 'Rejected', date: '2026-05-10', notes: '' },
  ];
  const rejectionText = 'Dear Candidate,\n\nCompany: Example Industries\nThank you for applying. Unfortunately, we have decided not to move forward with your application at this time.';
  const rejectionResult = analyzeInvite(rejectionText, fixtureRows);
  eq('analyzeInvite classifies a rejection email as "rejection"', rejectionResult.classification, 'rejection');
  eq('a rejection email still returns ranked candidates (matching is unaffected by classification), active row ranked first', rejectionResult.candidates.length === 2 && rejectionResult.candidates[0].appNumber === 101, true);
  eq('analyzeInvite exposes matchedPhrases for a rejection classification', Array.isArray(rejectionResult.matchedPhrases) && rejectionResult.matchedPhrases.length > 0, true);
}

{
  const stripeRows = [{ num: 1, company: 'Stripe', role: 'Backend Engineer', status: 'Applied', date: '2026-06-01', notes: '' }];
  const rejection = 'Unfortunately, we have decided not to move forward.';
  const cases = [
    ['interest in', 'Thank you for your interest in Stripe. After careful review, we have decided to move forward with other candidates.', 'rejection'],
    ['applying to role', 'Thank you for applying to the Backend Engineer position at Stripe. Unfortunately, we will not be moving forward with your application.', 'rejection'],
    ['subject application to', `Subject: Your application to Stripe\nHi Jane, ${rejection}`, 'rejection'],
    ['past interview', `Thanks for taking the time to interview with Stripe. ${rejection}`, 'rejection'],
    ['application at', `We have reviewed your application at Stripe. ${rejection}`, 'rejection'],
    ['application with', `We have reviewed your application with Stripe. ${rejection}`, 'rejection'],
    ['recruiting signature', `${rejection}\nThe Stripe Recruiting Team`, 'rejection'],
    ['talent signature', `${rejection}\nThe Stripe Talent Team`, 'rejection'],
    ['confirmed interview', 'Your interview with Stripe is confirmed for 12/22/2026', 'invite'],
    ['interview has', 'Your interview with Stripe has been scheduled for 12/22/2026', 'invite'],
    ['interview will', 'Your interview with Stripe will take place on 12/22/2026', 'invite'],
    ['interview was', 'Your interview with Stripe was confirmed for 12/22/2026', 'invite'],
  ];
  for (const [label, text, classification] of cases) {
    const result = analyzeInvite(text, stripeRows, { clarificationDraft: false });
    eq(`${label}: classifies the email`, result.classification, classification);
    eq(`${label}: extracts the company`, result.signals.company, 'Stripe');
    eq(`${label}: finds one exact match`, result.candidates.map(({ appNumber, nameScore }) => [appNumber, nameScore]), [[1, 1]]);
  }
  const strong = analyzeInvite(cases[0][1], stripeRows, { clarificationDraft: false });
  eq('strong rejection with an exact company: selects the tracker row', selectApplyTarget(strong, null).target?.appNumber, 1);
  const weak = analyzeInvite('Thank you for applying to the Backend Engineer position at Stripe. Unfortunately, you were not successful.', stripeRows, { clarificationDraft: false });
  eq('weak rejection with an exact company: classifies the email', [weak.classification, weak.phraseStrength], ['rejection', 'weak']);
  eq('weak rejection with an exact company: still refuses auto-apply', selectApplyTarget(weak, null).code, 2);
  const unnamed = analyzeInvite(`Thank you for your interest. ${rejection}`, stripeRows, { clarificationDraft: false });
  eq('rejection with no company: extracts no company', unnamed.signals.company, null);
  eq('rejection with no company: refuses auto-apply', selectApplyTarget(unnamed, null).code, 2);
  eq('applying to: does not take a company from a separate sentence', extractCompany('Thank you for applying to our role. We work at Stripe.'), null);
}

{
  const start = performance.now();
  const company = extractCompany(`applying to ${' '.repeat(2000)}x`);
  const elapsed = performance.now() - start;
  eq('applying to: no company without at', company, null);
  eq('applying to: long whitespace without at fails within one second', elapsed < 1_000, true);
}

{
  const company = 'Smith, Jones & Co';
  const row = { num: 1, company, status: 'Applied' };
  for (const phrase of ['your interest in', 'applying to the Backend Engineer position at']) {
    const text = `Thank you for ${phrase} ${company}. Unfortunately, we have decided not to move forward.`;
    const full = analyzeInvite(text, [row], { clarificationDraft: false });
    eq(`${phrase}: preserves the comma in the company name`, full.signals.company, company);
    eq(`${phrase}: selects the full company name`, selectApplyTarget(full, null).target?.appNumber, 1);
    const partial = analyzeInvite(text, [{ ...row, company: 'Smith' }], { clarificationDraft: false });
    eq(`${phrase}: refuses auto-apply to a sole first-segment match`, selectApplyTarget(partial, null).code, 2);
    eq(`${phrase}: keeps a conjunction inside a company name`, extractCompany(`Thank you for ${phrase} Smith, And Jones & Co.`), 'Smith, And Jones & Co');

    for (const starter of ['and we', 'but we', 'we', 'unfortunately we', 'however, we', 'Unfortunately, we']) {
      const clause = analyzeInvite(
        `Thank you for ${phrase} Acme, ${starter} have decided not to move forward.`,
        [{ ...row, company: 'Acme' }],
        { clarificationDraft: false },
      );
      eq(`${phrase}: stops before the comma-led clause (${starter})`, clause.signals.company, 'Acme');
      eq(`${phrase}: selects the exact company before a clause (${starter})`, selectApplyTarget(clause, null).target?.appNumber, 1);
    }
  }
}

// classifyEmail phraseStrength & demoted phrases
eq('a strong rejection phrase reports phraseStrength "strong"', classifyEmail('We are sorry to inform you that we have decided not to move forward with your application.').phraseStrength, 'strong');
eq('an interview-specific invite reports strong phraseStrength', classifyEmail('We would like to invite you to schedule your phone screen.').phraseStrength, 'strong');
eq('an unknown classification reports phraseStrength null', classifyEmail('Thanks for your recent purchase.').phraseStrength, null);
eq('"not successful" alone (demoted phrase, unrelated context) does not classify as rejection', classifyEmail('We are sorry to report the negotiation was not successful.').classification !== 'rejection', true);
eq('"regret to inform" alone (demoted phrase, non-candidate-directed context) does not classify as rejection', classifyEmail('We regret to inform all staff that the downtown office lease will not be renewed.').classification !== 'rejection', true);
eq('"will not be moving forward" alone (demoted phrase, unrelated project context) does not classify as rejection', classifyEmail('Please note the Q3 expansion will not be moving forward due to budget constraints.').classification !== 'rejection', true);
eq('"unable to offer you" alone (demoted phrase, non-rejection context) does not classify as rejection', classifyEmail('We are currently unable to offer you a start date earlier than March.').classification !== 'rejection', true);

// matchInvite nameScore & selectApplyTarget gate variations
{
  const exactNameRows = [{ num: 501, company: 'Example Industries', role: 'Analyst', status: 'Applied', date: null, notes: '' }];
  const exactNameMatch = matchInvite({ company: 'Example Industries', date: null, reqId: null }, exactNameRows);
  eq('matchInvite exposes nameScore 1 for an exact company-name match', exactNameMatch[0].nameScore, 1);
  const fuzzyNameRows = [{ num: 502, company: 'Example Industries Global Holdings', role: 'Analyst', status: 'Applied', date: null, notes: '' }];
  const fuzzyNameMatch = matchInvite({ company: 'Example Industries', date: null, reqId: null }, fuzzyNameRows);
  eq('matchInvite exposes nameScore < 1 for a partial/fuzzy company-name match', fuzzyNameMatch[0].nameScore < 1, true);

  const weakOnlySelection = selectApplyTarget(
    { candidates: [{ appNumber: 502, nameScore: 1 }], phraseStrength: 'weak' },
    null
  );
  eq('selectApplyTarget refuses to auto-apply a sole candidate when the rejection classification is only weak, even with an exact company match', !!weakOnlySelection.error && weakOnlySelection.code === 2, true);

  const idOverrideSelection = selectApplyTarget(
    { candidates: [{ appNumber: 503, nameScore: 0.4 }], phraseStrength: 'weak' },
    503
  );
  eq('selectApplyTarget honors an explicit --id even when the sole-candidate confidence gate would otherwise refuse', !idOverrideSelection.error && idOverrideSelection.target.appNumber === 503, true);

  const noCandidateSelection = selectApplyTarget({ candidates: [], phraseStrength: 'strong' }, null);
  eq('selectApplyTarget refuses with code 2 when no candidates matched', !!noCandidateSelection.error && noCandidateSelection.code === 2, true);

  const ambiguousSelection = selectApplyTarget(
    { candidates: [{ appNumber: 601, nameScore: 1 }, { appNumber: 602, nameScore: 1 }], phraseStrength: 'strong' },
    null
  );
  eq('selectApplyTarget refuses with code 3 when multiple candidates matched', !!ambiguousSelection.error && ambiguousSelection.code === 3, true);
  eq('selectApplyTarget exposes the ranked candidate list on an ambiguous refusal', Array.isArray(ambiguousSelection.candidates) && ambiguousSelection.candidates.length === 2, true);
}

// --- #1960: extractInterviewer & formatInviteNote ---

eq('extractInterviewer: "Interviewer: Jane Doe"', extractInterviewer('Interviewer: Jane Doe'), 'Jane Doe');
eq('extractInterviewer: "Speaking with: Bob Smith"', extractInterviewer('Speaking with: Bob Smith'), 'Bob Smith');
eq('extractInterviewer: conversational speaking with', extractInterviewer('You will be speaking with Sarah Connor on Tuesday'), 'Sarah Connor');
eq('extractInterviewer: conversational meeting with', extractInterviewer('You\'ll be meeting with David Miller to discuss the role'), 'David Miller');
eq('extractInterviewer: preserves accented characters', extractInterviewer('Interviewer: René Descartes'), 'René Descartes');
eq('extractInterviewer: avoids matching the company name', extractInterviewer('Your interview with Acme Corp on Monday', 'Acme Corp'), null);
eq('extractInterviewer: filters out generic non-person phrases', extractInterviewer('Looking forward to speaking with the team'), null);
eq('extractInterviewer: returns null for empty text', extractInterviewer(''), null);

eq('formatInviteNote: date and interviewer combined', formatInviteNote({ date: '2026-06-15', interviewer: 'Jane Doe' }), 'Interview: 2026-06-15 with Jane Doe');
eq('formatInviteNote: date only', formatInviteNote({ date: '2026-06-15', interviewer: null }), 'Interview: 2026-06-15');
eq('formatInviteNote: interviewer only', formatInviteNote({ date: null, interviewer: 'Jane Doe' }), 'Interview with Jane Doe');
eq('formatInviteNote: neither date nor interviewer present', formatInviteNote({}), 'Interview scheduled');

// --- #1960, #5016: extractDate ---

eq('extractDate: normalizes a day-first date with a full month name',
  extractDate('Your interview is on 7 DECEMBER 2026.'), '2026-12-07');
eq('extractDate: skips an invalid day-first date before a valid date',
  extractDate('31 April 2026 or 14 December 2026'), '2026-12-14');
eq('extractDate: rejects a day-first date that does not exist',
  extractDate('31 April 2026'), null);
eq('extractDate: keeps named dates in text order across both formats',
  extractDate('14 December 2026 or December 16, 2026'), '2026-12-14');
eq('extractDate: keeps ISO dates ahead of named dates',
  extractDate('14 December 2026 or 2026-12-16'), '2026-12-16');
eq('extractInterviewDate: takes the day-first interview date from the body',
  extractInterviewDate('Sent: 2026-12-09\n\nYour interview is on 14 December 2026.'),
  '2026-12-14');

eq('extractInterviewDate: ignores email Sent: header date and extracts scheduled interview date',
  extractInterviewDate('Sent: Monday, June 1, 2026 10:00 AM\nSubject: Interview\n\nYour interview with Acme is scheduled for 2026-06-20.'),
  '2026-06-20');
eq('extractInterviewDate: ignores email Date: header date',
  extractInterviewDate('Date: 2026-06-01\n\nWe look forward to speaking with you on June 20, 2026.'),
  '2026-06-20');
eq('extractInterviewDate: returns null when email only contains sent date and no interview date',
  extractInterviewDate('Sent: 2026-06-01\nPlease use this link to book your interview: https://calendly.com/acme'),
  null);
eq('extractInterviewDate: returns null when date refers to application submission rather than interview schedule',
  extractInterviewDate('Thank you for applying on 2026-05-15. We would love to chat!'),
  null);
eq('extractInterviewDate: extracts named date tied to "see you on"',
  extractInterviewDate('See you on July 9, 2026 for the technical screen.'),
  '2026-07-09');

for (const [placement, separator] of [['on the same line', ' '], ['on a later line', '\n']]) {
  eq('extractInterviewDate: finds a confirmation ' + placement + ' after a vague cue',
    extractInterviewDate(['We can hold an interview on a weekday.', 'Your interview on December 14, 2026 is confirmed.'].join(separator)),
    '2026-12-14');
}
eq('extractInterviewDate: ignores the reply deadline after a vague scheduling cue',
  extractInterviewDate('Interview on a weekday, reply by December 12, 2026.'),
  null);
eq('extractInterviewDate: a later cancelled date does not outrank an earlier confirmation',
  extractInterviewDate([
    'We can hold an interview on a weekday.',
    'Confirmed for December 14, 2026.',
    'Your earlier interview on December 7, 2026 was cancelled.',
  ].join('\n')),
  '2026-12-14');
eq('extractInterviewDate: a cancelled date is not read after a vague cue',
  extractInterviewDate([
    'We would like to invite you to interview with Acme.',
    'Your interview on a weekday is not yet scheduled.',
    'Your earlier interview on December 7, 2026 was cancelled.',
  ].join('\n')),
  null);
{
  const vague = 'We would like to invite you to interview with Acme.\nYour interview on a weekday is not yet scheduled.\n';
  for (const [label, line, expected] of [
    ['keeps the new date when it was rescheduled from an earlier one', 'Your interview on December 16, 2026 (rescheduled from December 7, 2026).', '2026-12-16'],
    ['keeps a date that is "not cancelled"', 'Your interview on December 16, 2026 is not cancelled.', '2026-12-16'],
    ['reads a cancellation written before the cue', 'We cancelled your interview on December 7, 2026.', null],
    ['reads a cancellation after a.m.', 'Your interview on December 7, 2026 at 10 a.m. was cancelled.', null],
    ['rejects the old date when "rescheduled from ... to" follows it', 'Your interview on December 7, 2026 was rescheduled from December 7 to December 16.', null],
    ['does not apply an earlier clause\'s cancellation to this date', 'We cancelled the old appointment, but your interview on December 16, 2026 is confirmed.', '2026-12-16'],
    ['does not apply a later clause\'s cancellation to this date', 'Your interview on December 16, 2026 is confirmed, but the old appointment was cancelled.', '2026-12-16'],
    ['keeps the date when "to" after "rescheduled from" is not a date', 'Your interview on December 16, 2026 (rescheduled from December 7, 2026 to accommodate the panel).', '2026-12-16'],
    ['reads a cancellation in a later clause about the same interview', 'Your interview on December 7, 2026 was planned, but has been cancelled.', null],
    ['rejects the old date when the new one has a weekday', 'Your interview on December 7, 2026 was rescheduled from December 7 to Wednesday, December 16.', null],
    ['keeps the date when "we" cancelled another appointment', 'Your interview on December 16, 2026 is confirmed, but we cancelled the old appointment.', '2026-12-16'],
    ['reads "but we cancelled it" as this interview', 'Your interview on December 7, 2026 was planned, but we cancelled it.', null],
  ]) {
    eq('extractInterviewDate: after a vague cue, ' + label, extractInterviewDate(vague + line), expected);
  }
}
eq('extractInterviewDate: after vague cues, the earliest dated mention wins',
  extractInterviewDate([
    'We can hold an interview on a weekday or see you on a call.',
    'See you on December 14, 2026 at 10am.',
    'Your earlier interview on December 7, 2026 was cancelled.',
  ].join('\n')),
  '2026-12-14');
eq('extractInterviewDate: keeps the interview date when the same sentence has an ISO reply deadline',
  extractInterviewDate('Your interview on December 14, 2026, reply by 2026-12-10.'),
  '2026-12-14');

// --- #5016: classifyEmail phraseStrength on invite ---

eq('classifyEmail: strong invite phrase reports phraseStrength "strong"',
  classifyEmail('We would like to invite you to interview with Acme.').phraseStrength,
  'strong');
eq('classifyEmail: weak invite phrase reports phraseStrength "weak"',
  classifyEmail('Please book a time to speak with our recruiter.').phraseStrength,
  'weak');

// --- #1960, #5016: selectApplyTarget invite confidence & safety gates ---

const inviteExactResult = {
  candidates: [{ appNumber: 701, nameScore: 1, status: 'Applied' }],
  classification: 'invite',
  phraseStrength: 'strong',
};
const inviteExactSel = selectApplyTarget(inviteExactResult, null);
eq('selectApplyTarget auto-applies a sole exact-company candidate for invite classification', !inviteExactSel.error && inviteExactSel.target.appNumber, 701);

const inviteClosedRejectedResult = {
  candidates: [{ appNumber: 703, nameScore: 1, status: 'Rejected' }],
  classification: 'invite',
  phraseStrength: 'strong',
};
const inviteClosedRejectedSel = selectApplyTarget(inviteClosedRejectedResult, null);
eq('selectApplyTarget refuses to auto-apply an invite to an already Rejected row', !!inviteClosedRejectedSel.error && inviteClosedRejectedSel.code === 2, true);
eq('selectApplyTarget exposes candidate on closed Rejected refusal', inviteClosedRejectedSel.candidate && inviteClosedRejectedSel.candidate.appNumber, 703);

const inviteClosedDiscardedResult = {
  candidates: [{ appNumber: 704, nameScore: 1, status: 'Discarded' }],
  classification: 'invite',
  phraseStrength: 'strong',
};
const inviteClosedDiscardedSel = selectApplyTarget(inviteClosedDiscardedResult, null);
eq('selectApplyTarget refuses to auto-apply an invite to an already Discarded row', !!inviteClosedDiscardedSel.error && inviteClosedDiscardedSel.code === 2, true);

const inviteClosedSkipResult = {
  candidates: [{ appNumber: 705, nameScore: 1, status: 'Skip' }],
  classification: 'invite',
  phraseStrength: 'strong',
};
const inviteClosedSkipSel = selectApplyTarget(inviteClosedSkipResult, null);
eq('selectApplyTarget refuses to auto-apply an invite to a Skip row', !!inviteClosedSkipSel.error && inviteClosedSkipSel.code === 2, true);

const inviteWeakPhraseResult = {
  candidates: [{ appNumber: 706, nameScore: 1, status: 'Applied' }],
  classification: 'invite',
  phraseStrength: 'weak',
};
const inviteWeakPhraseSel = selectApplyTarget(inviteWeakPhraseResult, null);
eq('selectApplyTarget refuses to auto-apply an invite with only weak phrase strength', !!inviteWeakPhraseSel.error && inviteWeakPhraseSel.code === 2, true);

const inviteClosedOverrideSel = selectApplyTarget(inviteClosedRejectedResult, 703);
eq('selectApplyTarget honors explicit --id to apply invite to closed row', !inviteClosedOverrideSel.error && inviteClosedOverrideSel.target.appNumber, 703);

const inviteFuzzyResult = {
  candidates: [{ appNumber: 702, nameScore: 0.6, status: 'Applied' }],
  classification: 'invite',
  phraseStrength: 'strong',
};
const inviteFuzzySel = selectApplyTarget(inviteFuzzyResult, null);
eq('selectApplyTarget refuses to auto-apply a sole fuzzy candidate for invite classification', !!inviteFuzzySel.error && inviteFuzzySel.code === 2, true);
eq('selectApplyTarget exposes candidate on fuzzy invite refusal', inviteFuzzySel.candidate && inviteFuzzySel.candidate.appNumber, 702);

const inviteIdSel = selectApplyTarget(inviteFuzzyResult, 702);
eq('selectApplyTarget honors explicit --id for invite classification even with fuzzy candidate', !inviteIdSel.error && inviteIdSel.target.appNumber, 702);

// --- #5016: applyStatusUpdate shared helper ---

{
  const sb = makeSandboxTracker([
    '| 1 | 2026-06-01 | Fabrikam | Engineer | 4.0/5 | Applied | ❌ | [Report](reports/042-fabrikam.md) | — |',
  ]);
  const applied = applyStatusUpdate(1, 'Interview', { note: 'Interview scheduled', appsFile: sb.tracker });
  eq('applyStatusUpdate reports newStatus Interview', applied.newStatus, 'Interview');
  eq('applyStatusUpdate records note in tracker', readFileSync(sb.tracker, 'utf-8').includes('Interview scheduled'), true);
  const refused = applyStatusUpdate(1, 'Interview', { expectStatus: 'Applied', appsFile: sb.tracker });
  eq('an already applied interview update remains idempotent', refused.changed, false);
  const oldTracker = readFileSync(sb.tracker, 'utf8');
  const lines = oldTracker.split('\n');
  const originalRow = parseTrackerRow(lines.find(line => line.startsWith('| 1 |')), resolveColumns(lines));
  const replacement = oldTracker.replace('Fabrikam', 'Replacement');
  writeFileSync(sb.tracker, replacement);
  const replaced = applyInviteStatus(1, {}, { expectStatus: 'Interview', expectRow: trackerRowIdentity(originalRow), appsFile: sb.tracker });
  eq('a changed tracker row is refused even when the status matches', replaced.code, 'row-changed');
  eq('refusing the replacement leaves the tracker untouched', readFileSync(sb.tracker, 'utf8'), replacement);
  writeFileSync(sb.tracker, oldTracker);
  applyStatusUpdate(1, 'Rejected', { appsFile: sb.tracker });
  const stale = applyInviteStatus(1, {}, { expectStatus: 'Applied', appsFile: sb.tracker });
  eq('a stale invite cannot reopen a rejected tracker row', stale.code, 'status-changed');
  rmSync(sb.dir, { recursive: true, force: true });
}

// --- #1960: CLI --apply on invite text ---

for (const schedule of ['10 a.m. on June 20, 2026', '10 a.m. 20 June 2026']) {
  const sb = makeSandboxTracker([
    '| 1 | 2026-06-01 | Fabrikam | Engineer | 4.0/5 | Applied | ❌ | — | — |',
  ]);
  const inviteEmail = `Sent: 2026-06-01\n\nSchedule your interview with Fabrikam\nInterview scheduled for ${schedule}. Reply by 2026-06-10.\nInterviewer: Alex Rivera`;
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT_PATH, '--apply'], {
      encoding: 'utf-8',
      cwd: dirname(SCRIPT_PATH),
      env: { ...process.env, CAREER_OPS_TRACKER: sb.tracker },
      input: inviteEmail,
    });
    const parsed = JSON.parse(stdout);
    eq('CLI: --apply on invite text advances status to Interview', parsed.applied.newStatus, 'Interview');
    eq('CLI: --apply on invite text marks changed: true', parsed.applied.changed, true);
    const content = readFileSync(sb.tracker, 'utf-8');
    eq('CLI: --apply on invite text actually writes to tracker file', /\|\s*Interview\s*\|/.test(content), true);
    eq(`CLI: --apply records the scheduled date and interviewer for ${schedule}`, content.includes('Interview: 2026-06-20 with Alex Rivera'), true);
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}


{
  const webinar = analyzeInvite('Company: Fabrikam\nWe would like to invite you to our webinar.', [
    { num: 900, company: 'Fabrikam', role: 'Developer', status: 'Applied' },
  ]);
  eq('a generic webinar invitation is weak', webinar.phraseStrength, 'weak');
  eq('a webinar invitation cannot automatically update the tracker', selectApplyTarget(webinar, null).code, 2);
}

for (const [status, canonical] of [
  ['Rejected', 'Rejected'],
  ['Discarded', 'Discarded'],
  ['SKIP', 'SKIP'],
  ['**Rejected**', 'Rejected'],
  ['Rejected 2026-06-20', 'Rejected'],
  ['**Discarded**', 'Discarded'],
  ['Skip 2026-06-20', 'SKIP'],
  ['rechazado', 'Rejected'],
  ['descartado', 'Discarded'],
  ['Rejected (2026-06-20)', 'Rejected'],
  ['SKIP: 2026-06-20', 'SKIP'],
]) {
  const row = { num: 900, company: 'Fabrikam', role: 'Engineer', status };
  const result = analyzeInvite('Company: Fabrikam\nSchedule your interview with Fabrikam.', [row]);
  const selection = selectApplyTarget(result, null);
  eq(`closed display status ${status} needs explicit confirmation`, selection.code, 2);
  eq(`closed display status ${status} exposes the refused row`, selection.candidate?.appNumber, 900);
  eq(`closed display status ${status} honors explicit --id`, selectApplyTarget(result, 900).target?.appNumber, 900);
  const canonicalMatch = matchInvite({ company: 'Fabrikam' }, [{ ...row, status: canonical }]);
  eq(`closed display status ${status} ranks like ${canonical}`, result.candidates[0].matchConfidence, canonicalMatch[0].matchConfidence);
}

for (const status of ['Applied', 'aplicado', 'Applied (2026-06-20)']) {
  const result = analyzeInvite('Company: Fabrikam\nSchedule your interview with Fabrikam.', [
    { num: 900, company: 'Fabrikam', role: 'Engineer', status },
  ]);
  eq(`active display status ${status} still auto-applies`, selectApplyTarget(result, null).target?.appNumber, 900);
  eq(`active display status ${status} keeps Applied ranking`, result.candidates[0].matchConfidence, 1.05);
}

for (const status of ['rechazado', 'descartado', 'Rejected (2026-06-20)', 'SKIP: 2026-06-20']) {
  const sb = makeSandboxTracker([
    `| 1 | 2026-06-01 | Fabrikam | Engineer | 4.0/5 | ${status} | ❌ | — | — |`,
  ]);
  try {
    const before = readFileSync(sb.tracker, 'utf8');
    const options = {
      encoding: 'utf8',
      cwd: dirname(SCRIPT_PATH),
      env: { ...process.env, CAREER_OPS_TRACKER: sb.tracker },
      input: 'Company: Fabrikam\nSchedule your interview with Fabrikam.',
    };
    const refused = spawnSync(process.execPath, [SCRIPT_PATH, '--apply'], options);
    eq(`CLI: ${status} refuses automatic reopening`, refused.status, 2);
    eq(`CLI: ${status} refusal leaves tracker unchanged`, readFileSync(sb.tracker, 'utf8'), before);
    const confirmed = spawnSync(process.execPath, [SCRIPT_PATH, '--apply', '--id', '1'], options);
    eq(`CLI: ${status} accepts explicit --id`, confirmed.status, 0);
    eq(`CLI: ${status} explicit --id writes Interview`, /\|\s*Interview\s*\|/.test(readFileSync(sb.tracker, 'utf8')), true);
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
}
