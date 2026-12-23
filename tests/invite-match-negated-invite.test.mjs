/**
 * tests/invite-match-negated-invite.test.mjs — an invite phrase that the email
 * negates ("we have decided not to invite you to interview") or puts off to some
 * future role ("we may invite you to interview in the future") is not an invite.
 * Read as a strong invite, a rejection let `invite-match.mjs --apply` move the
 * row to Interview.
 *
 * Run: node test-all.mjs --only invite-match-negated-invite
 */

import { mkdtempSync, writeFileSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { tmpdir } from 'os';
import { execFileSync } from 'child_process';
import { classifyEmail, analyzeInvite } from '../invite-match.mjs';
import { inviteEvidence, outsideSpans } from '../lib/invite-evidence.mjs';
import { pass, fail, rmSync } from './helpers.mjs';

console.log('\ninvite-match.mjs — negated and future invite phrases');

const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'invite-match.mjs');

function expectClass(label, text, expected) {
  const { classification } = classifyEmail(text);
  if (classification === expected) pass(label);
  else fail(`${label}: expected ${expected}, got ${classification} for ${JSON.stringify(text)}`);
}

// A negation before the phrase, with only the words a refusal puts between them.
for (const text of [
  'We regret to inform you that we have decided not to invite you to interview for this role.',
  'We are unable to invite you to interview at this time.',
  'Unfortunately we will not be able to schedule your interview.',
  "We won't be able to schedule your interview for this position.",
  'We are not in a position to invite you to interview.',
  'We are no longer able to invite you to a phone screen.',
  'We will never invite you to interview again.',
  'We have decided not to invite you to interview with the team.',
  'We are not able at this time to invite you to interview.',
  'Unfortunately we cannot at this stage invite you to interview.',
  'You have not been selected to interview with the hiring manager.',
  'There will be no invitation to interview.',
  'We will not be extending an invitation to interview.',
  'We do not plan to invite you to interview.',
  'We will not, at this time, invite you to interview.',
  'We have decided not to invite you to\ninterview for this role.',
  'We will not proceed to invite you to interview.',
  'We would have liked to invite you to interview, but the role was filled.',
  "We'd hoped to invite you to interview later in the year.",
  'We have decided not to invite you to schedule a call.',
  'We are not going to invite you to book a time with the team.',
  'After checking whether your experience fits, we have decided not to invite you to interview.',
  'We cannot invite you to interview although your phone screen went well.',
  'We cannot invite you to a phone screen and a video interview.',
  'We have decided not to invite you to interview and the reason is budget.',
  // A refused scheduling refuses the rest of its clause, as "invite you" does.
  'We cannot schedule an interview with you at this time.',
  'We cannot set up a phone screen or schedule your interview.',
  'We cannot set up a phone screen as we have selected another candidate.',
  "We're not able to set up a phone screen with you at this time.",
  'We cannot book you in for an interview with the team.',
  // Polite wording around it, and the usual reasons, change nothing.
  "From: Jordan Reyes <jordan@acme.example>\nSubject: Your application to Acme\n\nHi Sam,\n\nThank you for your interest in the Product Designer role at Acme. Unfortunately, we cannot set up a phone screen with you as we have selected another candidate.\nWe wish you the best of luck in your search.\n\nKind regards,\nJordan Reyes\nTalent Team, Acme",
  'We would like to inform you that we cannot schedule an interview with you.',
  'We cannot set up a phone screen as the position is no longer available.',
  'We cannot schedule an interview with you but will keep your resume on file.',
]) expectClass(`negated invite is not an invite: ${text}`, text, 'unknown');

// An invite deferred to a future role.
for (const text of [
  'The position has been filled. We may invite you to interview in the future.',
  'We will keep your details on file and may invite you to interview for future openings.',
  'We would like to invite you to interview for future opportunities that match your profile.',
  'In the future, we may invite you to interview.',
  'Should a future opening arise, we may invite you to interview.',
  'We may invite you to interview, should a future opening arise.',
  'We may invite you to interview, in the future, for other roles.',
  'We may invite you to interview should a suitable role open up.',
  'Should another position become available, we would like to invite you to interview.',
]) expectClass(`future-role invite is not an invite: ${text}`, text, 'unknown');

// Real invites keep their classification: a negation that does not govern the
// phrase, one after it, or one in another clause.
for (const [text, strength] of [
  ["Don't forget to schedule your interview using the link below.", 'strong'],
  ['If you have not yet, please schedule your interview here.', 'strong'],
  ['We would like to invite you to interview. We cannot wait to meet you.', 'strong'],
  ['We will not be able to meet on Monday, so please schedule your interview for Tuesday.', 'strong'],
  ['We decided not to invite you to interview for the PM role, but we invite you to interview for the CSM role.', 'strong'],
  ['Looking forward to interviewing with you next Tuesday.', 'weak'],
  ['In the future, please schedule your interview via the portal.', 'strong'],
  ['We are excited to invite you to interview, and we will keep you in mind for future roles too.', 'strong'],
  ['If you are unable to schedule your interview online, call us.', 'strong'],
  ['If you cannot schedule your interview using the link, reply here.', 'strong'],
  ['In the future we may change this format; for now, please schedule your interview below.', 'strong'],
  ['In the future, recruiters might reach out directly. For now, schedule your interview using this link.', 'strong'],
  ['Your interview is scheduled for Tuesday, a chance to discuss future opportunities at Fabrikam.', 'strong'],
  ["I'd like to set up a time to chat about the role and future opportunities on the team.", 'weak'],
  ['If you are in the U.S. and unable to schedule your interview online, please call us.', 'strong'],
  ['If you are in the US and unable to schedule your interview online, please call us.', 'strong'],
  ['We would like to invite you to interview for our current opening; if another role opens, we can discuss that too.', 'strong'],
  ['Unfortunately we cannot invite you to our office, so we would like to invite you to interview by video.', 'strong'],
  ['We cannot invite you to our office but would like to invite you to interview by video.', 'strong'],
  ['We cannot invite you to our office, but would like to invite you to interview by video.', 'strong'],
  ['You may schedule your interview now, and we will keep you in mind for future roles too.', 'strong'],
  ['If you are in the U.S., unable to schedule your interview online, please call us.', 'strong'],
  ['We cannot invite you to our Staff Engineer role and the hiring team would like to set up a call.', 'weak'],
  ["We can't wait to schedule an interview with you.", 'weak'],
  ['Please schedule an interview with our recruiter using the link below.', 'weak'],
  ['If you cannot schedule an interview online, please book a time with our recruiter.', 'weak'],
  ['We cannot schedule an interview on Friday, but would like to set up a call on Monday.', 'weak'],
  ['We were unable to schedule your interview automatically, so please book a time here.', 'weak'],
  // A scheduling the email puts off, asks about or replaces is not refused.
  ['We cannot schedule an interview on Monday and would like to set up a call on Tuesday at 10:00 instead.', 'weak'],
  ["We haven't yet been able to schedule an interview with you, please reply with your availability.", 'weak'],
  ["We still haven't been able to set up a phone screen with you. Could you share your availability?", 'weak'],
  ['Why not set up a phone screen on Tuesday at 3pm?', 'weak'],
  ['You may book a call with me to discuss suitable opportunities and an interview with the team.', 'weak'],
  ['We cannot schedule an interview with you on 12 January; 14 January works for us.', 'weak'],
  ['We cannot schedule an interview with you on January 12th, Jan 14 works for us.', 'weak'],
  ['We cannot schedule an interview with you on the 12th of January.', 'weak'],
  ['We cannot set up a phone screen with you yet.', 'weak'],
  ['We cannot set up a phone screen with you on Jan. 12.', 'weak'],
  ['We cannot set up a phone screen on Mon.', 'weak'],
  ['We cannot set up a phone screen on Thu, Fri works for us.', 'weak'],
  ['We cannot set up a phone screen, Fri works for us.', 'weak'],
  ['We cannot set up a phone screen, but Tue. would work.', 'weak'],
  ['We cannot set up a phone screen but have no problem making ourselves available for a video interview.', 'weak'],
  ['We cannot set up a phone screen but do not have a problem being available for a video interview.', 'weak'],
  ["We cannot set up a phone screen but don't have any issues making ourselves available for a video interview.", 'weak'],
  // Only a negation right at "available" denies it, and a meeting after "but" is an offer however it is worded.
  ['We cannot set up a phone screen but have no doubt all of you are available for a video interview.', 'weak'],
  ['We cannot set up a phone screen but please join us for a video interview.', 'weak'],
  ['We cannot set up a phone screen but can do a video interview.', 'weak'],
  ['We cannot set up a phone screen and can offer a video interview.', 'weak'],
  ['We cannot set up a phone screen, please join us for a video interview.', 'weak'],
  ['We cannot arrange a call unless you book a time in the portal.', 'weak'],
  // Anything beside the refusal that is not known to be polite wording keeps the
  // email's phrases, a live offer or not: the ways to word an offer have no end.
  ['We cannot set up a phone screen. Please come to our office on Tuesday at 10:00.', 'weak'],
  ['We are unable to set up a phone screen. Our hiring manager will ring you tomorrow.', 'weak'],
  ['We cannot set up a phone screen with you, but we can host you in our office.', 'weak'],
  ['We cannot set up a phone screen from this address; ring us or book an interview at reception.', 'weak'],
  ['We cannot set up a phone screen unless you reply to this email.', 'weak'],
  ['We cannot set up a phone screen for the Data Analyst role.', 'weak'],
  ['I understand you cannot set up a phone screen this week. No problem, we are flexible.', 'weak'],
  ['We cannot set up a phone screen soon enough!', 'weak'],
  // Refusing a format, one more round or a time leaves an interview standing.
  ['We will not be arranging a video interview with you.', 'weak'],
  ['We are unable to schedule another interview with you.', 'weak'],
  ['We will not be scheduling a technical interview with you.', 'weak'],
  ['We cannot schedule an interview with you as other candidates are still being considered.', 'weak'],
  ['We cannot schedule an interview with you as the role is on hold.', 'weak'],
  ['We are not able to schedule a further phone screen with you.', 'weak'],
  ['We cannot set up a phone screen at the moment.', 'weak'],
  ['We cannot set up a phone screen at this time. Thank you for your patience.', 'weak'],
  ['We cannot schedule an interview until you complete the assessment for the phone screen.', 'weak'],
  ['We cannot set up your phone screen right now. Thank you for your patience.', 'weak'],
  ['We cannot set up a phone screen with you.\n\nKind regards,\nJordan\nSchedule Your Next Interview', 'weak'],
  ['We cannot set up a phone screen with you.\n\nKind regards,\nJordan\nReserve A Slot', 'weak'],
  ['Hi Sam\nOnsite Interview Tomorrow!\nWe cannot set up a phone screen with you.', 'weak'],
  ['Date: Tuesday at 10:00\nTo: Main Street Office\n\nWe cannot set up a phone screen with you.', 'weak'],
  ['No problem, evenings are fine.\n\n> I am unable to set up a phone screen during work hours.', 'weak'],
  ['We would like to thank you for your time on Monday, but we cannot set up a phone screen with you.', 'weak'],
  ['We are still reviewing applications; regrettably we cannot set up a phone screen with you.', 'weak'],
  ['We cannot set up a phone screen because our interviewers aren\u2019t available.', 'weak'],
  ['We cannot set up a phone screen as our panel sat with other candidates.', 'weak'],
  ['We would like to have your feedback by 12 January, but cannot set up a phone screen with you.', 'weak'],
  ['We would like to hold your application until 12 January, but cannot set up a phone screen with you.', 'weak'],
  ['We cannot set up a phone screen because our interviewers are never available.', 'weak'],
  ['We cannot set up a phone screen as we do not have anyone available.', 'weak'],
  ['We are still reviewing applications, but cannot set up a phone screen with you.', 'weak'],
  ['We are still reviewing applications and cannot set up a phone screen with you.', 'weak'],
  ['We cannot set up a phone screen until you pick a slot.', 'weak'],
  ['We cannot arrange a call except by having you book a time in the portal.', 'weak'],
  ['We cannot arrange a call as you have to book a time in the portal.', 'weak'],
  ['We cannot arrange a call other than a phone screen with our recruiter.', 'weak'],
  ['We cannot set up a phone screen but do not anticipate any problems being available for a video interview.', 'weak'],
  ['We cannot set up a phone screen but have no problem arranging a video interview if everyone is available.', 'weak'],
  ['We cannot set up a phone screen but have no conflicts and are available for a video interview.', 'weak'],
  ['We cannot set up a phone screen but have no conflicts on our side and are available for a video interview.', 'weak'],
  ['We cannot set up a phone screen but have no problem if everyone is available.', 'weak'],
  ['We cannot set up a phone screen but expect no trouble being available for a video interview.', 'weak'],
  // Whether a dated meeting beside the refusal is past, or refused as well, is
  // not worked out: a wrong guess would lose a live one.
  ['Thank you for the interview on Monday, but we cannot schedule a second interview with you.', 'weak'],
  ['We cannot set up a phone screen but will not be arranging a video interview.', 'weak'],
  ['We cannot set up a phone screen but have not yet been able to schedule a video interview.', 'weak'],
  // A confirmed meeting keeps the invite, whatever else its sentence dates.
  ['Your interview is confirmed, please send the form by January 12, but we cannot set up a phone screen.', 'weak'],
  ['We cannot set up a phone screen as no slot is booked, please send your availability.', 'weak'],
  ['We cannot set up a phone screen as we have not received your availability.', 'weak'],
  ['We cannot set up a phone screen on the portal but we are available for a chat.', 'weak'],
  ['We would like to hold the interview on Jan. 12, but cannot set up a phone screen with the team.', 'weak'],
  ['We still cannot set up a phone screen with you.', 'weak'],
  ['We still, unfortunately, cannot set up a phone screen with you.', 'weak'],
  ["We haven't yet, despite trying, been able to set up a phone screen with you.", 'weak'],
]) {
  const r = classifyEmail(text);
  if (r.classification === 'invite' && r.phraseStrength === strength) pass(`invite kept (${strength}): ${text}`);
  else fail(`invite kept (${strength}): ${text}: got ${r.classification}/${r.phraseStrength}`);
}

// Nor does it weaken an invite the same email gives: the subject stays a strong phrase.
{
  const slot = new Date(Date.now() + 20 * 864e5);
  const day = `${String(slot.getDate()).padStart(2, '0')}.${String(slot.getMonth() + 1).padStart(2, '0')}.${slot.getFullYear()}`;
  const r = analyzeInvite(`Subject: Invitation to interview\n\nYour interview is on ${day} at 10:00. We cannot arrange a further call.`, [], { clarificationDraft: false });
  if (r.classification === 'invite' && r.phraseStrength === 'strong') pass('a refused call keeps a dated invitation strong');
  else fail(`a refused call keeps a dated invitation strong: got ${r.classification}/${r.phraseStrength}`);
}
// The subject counts too: one that names an interview may be about a live one,
// kept in a reply or not.
for (const [subject, expected] of [
  ['Your application to Acme', 'unknown'],
  ['Re: Your application', 'unknown'],
  ['Re: Invitation to interview', 'invite'],
  ['Re: Your interview', 'invite'],
  ['Re: Phone screen', 'invite'],
  ['Re: Your onsite interview', 'invite'],
  ['Re: Schedule your interview with Acme', 'invite'],
  ['Your application for the Platform Engineer role', 'unknown'],
  ['Your application at Acme - Second Round', 'invite'],
  ['Your application at Reserve A Slot', 'invite'],
  ['Onsite interview Tuesday 10:00', 'invite'],
  ['Invitation to interview for the Platform Engineer role', 'invite'],
  ['Updated invitation: Interview @ Tue Jan 12, 2027 10am - 11am (CET)', 'invite'],
  ['Would you come to our office next week?', 'invite'],
]) {
  const r = analyzeInvite(`From: Jordan Reyes <talent@acme.example>\nSubject: ${subject}\n\nHi Sam,\n\nWe cannot set up a phone screen with you.\n\nBest,\nJordan`, [], { clarificationDraft: false });
  if (r.classification === expected) pass(`a refused call under "${subject}" is ${expected}`);
  else fail(`a refused call under "${subject}": expected ${expected}, got ${r.classification}`);
}
// A name counts only when the From: line gives it. Anything else where a name goes
// may be a button or an offer, whatever words it uses.
for (const [body, expected] of [
  ['We cannot set up a phone screen with you.\n\nThanks,\nJordan', 'unknown'],
  ['We cannot set up a phone screen with you\n\nBest regards,\nJordan Reyes\nTalent Acquisition Partner, Acme', 'unknown'],
  ['We cannot set up a phone screen with you.\n\nBest regards,\nThe Acme Recruiting Team', 'unknown'],
  ['Thank you for your interest in Acme. We cannot set up a phone screen with you.', 'unknown'],
  ['Thank you for applying for the Platform Engineer role at Acme. We cannot set up a phone screen with you.', 'unknown'],
  ['We cannot set up a phone screen with you.\n\nThanks,\nReserve A Slot', 'invite'],
  ['We cannot set up a phone screen with you.\n\nThanks,\nReschedule', 'invite'],
  ['We cannot set up a phone screen with you.\n\nThanks,\nJordan\nReserve A Slot', 'invite'],
  ['We cannot set up a phone screen with you.\n\nThanks,\nJordan Will Ring Shortly', 'invite'],
  ['We cannot set up a phone screen with you.\n\nThanks,\nTalent Team\nView Available Times', 'invite'],
  ['We cannot set up a phone screen with you.\n\nThanks,\nDana', 'invite'],
  ['Thank you for your interest in the Second Round. We cannot set up a phone screen with you.', 'invite'],
  ['Hi Sam Great News!\nWe cannot set up a phone screen with you.', 'invite'],
  // Text that was cut off: the rest may hold the offer.
  ['We cannot set up a phone screen with you', 'invite'],
  ['We cannot set up a phone screen with you...', 'invite'],
  ['We cannot set up a phone screen with you.\n\n[Message clipped]  View entire message', 'invite'],
]) {
  const r = analyzeInvite(`From: Jordan Reyes <jordan@acme.example>\nSubject: Your application\n\n${body}`, [], { clarificationDraft: false });
  const said = body.replace(/\n+/g, ' / ');
  if (r.classification === expected) pass(`${expected}: ${said}`);
  else fail(`${said}: expected ${expected}, got ${r.classification}`);
}
// The headers of a pasted email hold names, addresses and dates, or it is not read.
for (const [headers, expected] of [
  ['From: "Jordan Reyes" <jordan@acme.example>\nTo: Sam Taylor <sam@mail.example>, hr@acme.example\nDate: Tue, 5 Jan 2027 10:00:00 +0000\nSubject: Your application', 'unknown'],
  ['From: Jordan Reyes <jordan@acme.example>\nDate: Tue, 5 Jan 2027 10:00:00 +0000', 'invite'],
  ['From: Interview confirmed Friday <jobs@acme.example>\nSubject: Your application', 'invite'],
  ['From: Jordan Reyes <jordan@acme.example>\nTo: book your onsite, write to dana@acme.example\nSubject: Your application', 'invite'],
  ['From: Jordan Reyes <jordan@acme.example>\nDate: 12 January 2027, onsite in Berlin\nSubject: Your application', 'invite'],
]) {
  const r = analyzeInvite(`${headers}\n\nWe cannot set up a phone screen with you.`, [], { clarificationDraft: false });
  if (r.classification === expected) pass(`${expected} under ${headers.split('\n').join(' / ')}`);
  else fail(`under ${headers.split('\n').join(' / ')}: expected ${expected}, got ${r.classification}`);
}
// A word of the sender's domain is a name after "at" or a comma, not on its own.
for (const [domain, signature, expected] of [['fabrikam.example', 'Talent Team, Fabrikam', 'unknown'], ['join.example', 'Join The Team', 'invite'], ['schedule.example', 'Schedule', 'invite']]) {
  const r = analyzeInvite(`From: talent@${domain}\nSubject: Your application\n\nWe cannot set up a phone screen with you.\n\nBest,\n${signature}`, [], { clarificationDraft: false });
  if (r.classification === expected) pass(`${expected}: signed "${signature}" from ${domain}`);
  else fail(`signed "${signature}" from ${domain}: expected ${expected}, got ${r.classification}`);
}
// A long recipient list is read in one pass, not once per way to split it.
{
  const to = Array.from({ length: 40 }, (_, i) => `Sam Taylor <sam${i}@mail.example>`).join(', ');
  const started = Date.now();
  analyzeInvite(`From: Jordan Reyes <jordan@acme.example>\nTo: ${to},\nSubject: Your application\n\nWe would like to invite you to an interview. Details to follow.`, [], { clarificationDraft: false });
  if (Date.now() - started < 5000) pass('a long recipient list is read quickly');
  else fail(`a long recipient list took ${Date.now() - started} ms`);
}
// An excerpt cannot show that the rest of the email offers nothing, so only a
// caller that holds the whole email is told that the call is refused.
{
  const text = 'We cannot set up a phone screen with you.';
  const [excerpt, whole] = [false, true].map((wholeEmail) => inviteEvidence({ subject: 'Your application', text, wholeEmail }).refusedCall);
  if (!inviteEvidence({ subject: 'Your application', text }).refusedCall && !excerpt && whole) pass('only a whole email is read as a refused call');
  else fail(`only a whole email is read as a refused call: got excerpt=${excerpt} whole=${whole}`);
}
// A refused call leaves the time to the reading it always had: a past interview
// the body mentions does not replace the one the subject confirms.
{
  const e = inviteEvidence({ subject: 'Your interview on 12 January 2027 at 10:00', from: 'Jordan Reyes <jordan@acme.example>',
    text: 'Thank you for the interview on 4 January 2027 at 14:00. We cannot set up a call for the Data Analyst role.', date: new Date('2027-01-05T09:00:00Z') });
  if (e.invite && e.when === '2027-01-12T10:00') pass('a refused call keeps the time in the subject');
  else fail(`a refused call keeps the time in the subject: got invite=${e.invite} when=${e.when}`);
}
// A rescheduling keeps its proposed time: the scheduling it calls off is not
// a refusal of the call it proposes.
for (const text of [
  'We could not set up the call on Monday so we propose a call on 12.01.2027 at 10:00.',
  'We were unable to arrange the interview on Monday as the panel was out and would like to hold the interview on 12.01.2027 at 10:00.',
  // The proposal may come first.
  'We would like to hold the interview on 12.01.2027 at 10:00, but cannot set up a phone screen with the team.',
  'We can hold the interview on 12.01.2027 at 10:00, but cannot set up a phone screen with the team.',
  'We would like to have a call on 12.01.2027 at 10:00, but cannot set up a phone screen with the team.',
  // So may a confirmed meeting, with its time on either side.
  'Your interview is confirmed for 12.01.2027 at 10:00, but we cannot set up a phone screen.',
  'Your interview on 12.01.2027 at 10:00 is confirmed, but we cannot set up a phone screen.',
  'Your interview with Jordan on 12.01.2027 at 10:00 is confirmed, but we cannot set up a phone screen.',
  'Your interview with Will on 12.01.2027 at 10:00 is confirmed, but we cannot set up a phone screen.',
  'Your interview is confirmed, on January 12 at 10:00, but we cannot set up a phone screen.',
  'We can confirm your interview on 12.01.2027 at 10:00, but cannot set up a phone screen.',
  // A slot the email states is live, however it is worded.
  'Your interview will be held on 12.01.2027 at 10:00, but we cannot set up a phone screen.',
  'Your interview on 12.01.2027 at 10:00 goes ahead, but we cannot set up a phone screen.',
  'Your interview was moved to 12.01.2027 at 10:00, but we cannot set up a phone screen.',
  'We look forward to your interview on 12.01.2027 at 10:00, but we cannot set up a phone screen.',
  'Thank you for confirming your interview on 12.01.2027 at 10:00, but we cannot set up a phone screen.',
  'See you on 12.01.2027 at 10:00 for the interview, but we cannot set up a phone screen.',
  // A "was", a "held" or a "thank you" does not make it past.
  'Thank you for the upcoming interview scheduled for 12.01.2027 at 10:00, but we cannot set up a phone screen.',
  'Your interview (12.01.2027 at 10:00) is being held as planned, but we cannot set up a phone screen.',
  'We can hold the interview on 12.01.2027 at 10:00 as was agreed, but cannot set up a phone screen.',
  'Thank you for your flexibility: we can hold the interview on 12.01.2027 at 10:00, but cannot set up a phone screen.',
  'Thank you for agreeing to the interview on 12.01.2027 at 10:00, but we cannot set up a phone screen.',
  'Your interview on 12.01.2027 at 10:00 goes ahead with the panel you were asking for, but we cannot set up a phone screen.',
  'We were able to move your interview to 12.01.2027 at 10:00, but we cannot set up a phone screen.',
  'Your interview was on hold but is now on 12.01.2027 at 10:00, but we cannot set up a phone screen.',
  'Thank you for the call on Monday, your interview is on 12.01.2027 at 10:00, but we cannot set up a phone screen.',
  'Your Product Designer interview is on 12 January 2027 at 10:00; we cannot set up a call for the Data Analyst role.',
  'Your interview is on 12.01.2027 at 10:00, but we cannot set up a phone screen.',
  'Your interview will take place on 12.01.2027 at 10:00, but we cannot set up a phone screen.',
  'Your interview (12.01.2027 at 10:00) is confirmed, but we cannot set up a phone screen.',
  'Your interview slot on 12.01.2027 at 10:00 is confirmed, but we cannot set up a phone screen.',
  'Your interview via video on 12.01.2027 at 10:00 is confirmed, but we cannot set up a phone screen.',
  // What the meeting is about does not change what is confirmed.
  'Your interview about the assessment on 12.01.2027 at 10:00 is confirmed, but we cannot set up a phone screen.',
  'Your interview on 12.01.2027 at 10:00 about the assessment is confirmed, but we cannot set up a phone screen.',
  'There is no change, your interview is confirmed for 12.01.2027 at 10:00, but we cannot set up a phone screen.',
  'We propose an interview on 12.01.2027 at 10:00 as we cannot set up a phone screen with the team.',
]) {
  const e = inviteEvidence({ subject: 'Interview', from: 'Jordan Reyes <jordan@acme.example>', text, date: new Date('2027-01-05T09:00:00Z') });
  if (e.invite && e.when === '2027-01-12T10:00') pass(`rescheduling keeps its time: ${text}`);
  else fail(`rescheduling keeps its time: ${text}: got invite=${e.invite} when=${e.when}`);
}

// End to end: --apply on a refusal must refuse to write and leave the Applied
// row alone. The second email's subject reads as an invite, so the evidence
// pass must not count the refused phrase as a direct invitation either, even
// when the row is named with --id.
const ROW = '| 1 | 2026-06-01 | Fabrikam | Customer Success Manager | 4.2/5 | Applied | ❌ | — | — |';
const REFUSAL = 'Thank you for applying for the Customer Success Manager role at Fabrikam. We regret to inform you that we have decided not to invite you to interview for this role.';
for (const [label, subject, args] of [
  ['--apply', 'Your application to Fabrikam', ['--apply']],
  ['--apply --id 1 with an invite-like subject', 'Your application to Fabrikam - interview request', ['--apply', '--id', '1']],
]) {
  const email = ['From: Fabrikam Talent <talent@fabrikam.example>', `Subject: ${subject}`, '', REFUSAL].join('\n');
  const dir = mkdtempSync(join(tmpdir(), 'co-invitematch-negated-'));
  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, [
    '# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    ROW, '',
  ].join('\n'));
  let status = 0;
  let stderr = '';
  try {
    execFileSync(process.execPath, [SCRIPT_PATH, ...args], {
      encoding: 'utf-8',
      cwd: dirname(SCRIPT_PATH),
      env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '' },
      input: email,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    status = err.status;
    stderr = String(err.stderr || '');
  }
  const after = readFileSync(tracker, 'utf-8');
  if (status === 1 && stderr.includes('classified as "unknown"') && after.includes(ROW)) {
    pass(`CLI: ${label} on a "decided not to invite you" email refuses and leaves the Applied row unchanged`);
  } else {
    fail(`CLI: ${label} on a "decided not to invite you" email: exit ${status}, stderr ${JSON.stringify(stderr.slice(0, 160))}, row ${after.split('\n').find((l) => l.startsWith('| 1 '))}`);
  }
  rmSync(dir, { recursive: true, force: true });
  const analyzed = analyzeInvite(email, [{ num: 1, company: 'Fabrikam', role: 'Customer Success Manager', status: 'Applied', date: '2026-06-01', notes: '' }]);
  if (analyzed.classification === 'unknown' && analyzed.clarificationDraft === null) pass(`analyzeInvite: ${label} email is not an invite and drafts nothing`);
  else fail(`analyzeInvite: ${label} email: ${analyzed.classification}, draft ${analyzed.clarificationDraft ? 'present' : 'none'}, evidence ${JSON.stringify(analyzed.inviteEvidence?.reasons)}`);
}

// The evidence pass reads the refusal's whole clause, and a refusal with no
// live invitation outweighs an invite-like subject (both found by a property
// test).
for (const [subject, body] of [
  ['Interview request', 'We have decided not to invite you to schedule a call.'],
  ['Invitation to interview', 'We have decided not to invite you to interview.'],
  ['Invitation to interview', 'We have decided not to schedule your interview.'],
  ['Invitation to interview', 'We have decided not to move you forward to the next round.'],
  ['Re: Invitation to interview', 'Thank you for your patience. Unfortunately we will not be able to schedule your interview.'],
]) {
  const r = analyzeInvite(`From: Fabrikam Talent <talent@fabrikam.example>\nSubject: ${subject}\n\n${body}`, [], { clarificationDraft: false });
  if (r.classification !== 'invite') pass(`analyzeInvite: "${body}" under "${subject}" is not an invite`);
  else fail(`analyzeInvite: "${body}" under "${subject}" read as an invite: ${JSON.stringify(r.inviteEvidence?.reasons)}`);
}
// A real invite that declines one format and offers another keeps the evidence.
{
  const r = analyzeInvite('From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Invitation to interview\n\nUnfortunately we cannot invite you to our office, so please pick a time for a video interview.', [], { clarificationDraft: false });
  if (r.classification === 'invite') pass('analyzeInvite: declining one format and offering another stays an invite');
  else fail(`analyzeInvite: declining one format and offering another: ${r.classification} ${JSON.stringify(r.inviteEvidence?.reasons)}`);
}
// A condition in a German invite that a line break splits still counts, and a
// booking link or an interview time stays an invitation when the email refuses
// something else. The time is a few days ahead: the pass only reads times near
// the email's date.
const soon = new Date(Date.now() + 5 * 864e5);
const SOON = `${String(soon.getDate()).padStart(2, '0')}.${String(soon.getMonth() + 1).padStart(2, '0')}.${soon.getFullYear()}`;
for (const [label, subject, body, expected] of [
  ['a conditional German invite split by a line break', 'Interview', 'Wir würden Sie gerne\nzu einem Gespräch einladen, falls Ihr Profil passt.', 'unknown'],
  ['an office refusal next to a booking link', 'Video interview', 'Thank you for applying. We cannot invite you to our office. Book your video interview here: https://calendly.com/fabrikam/interview', 'invite'],
  ['a refusal for another role next to a booking link', 'Invitation to interview', 'There is no invitation for the Staff Engineer role. For the Backend Engineer role, pick a slot here: https://calendly.com/fabrikam/interview', 'invite'],
  ['a refusal for another role next to an interview time', 'Invitation to interview', `There is no invitation for the Staff Engineer role. Your interview for the Backend Engineer role is on ${SOON} at 10:00.`, 'invite'],
  ['a refusal that holds the interview time', 'Invitation to interview', `Date: Mon, 21 Dec 2026 10:00:00 +0000\n\nUnfortunately we will not be able to schedule your interview on ${SOON} at 10:00.`, 'unknown'],
]) {
  const r = analyzeInvite(`From: Fabrikam Talent <talent@fabrikam.example>\nSubject: ${subject}\n\n${body}`, [], { clarificationDraft: false });
  if (r.classification === expected) pass(`analyzeInvite: ${label} is ${expected}`);
  else fail(`analyzeInvite: ${label}: expected ${expected}, got ${r.classification} ${JSON.stringify(r.inviteEvidence?.reasons)}`);
}
// A time counts as a live invitation only outside every refusal and only when
// tied to the interview; the subject's time, a header line and a date before
// the refusal in its own sentence do not. A refusal past the evidence pass's
// 20,000-character slice still counts, and so does one of this module's own
// phrases next to a direct one.
const later = new Date(Date.now() + 6 * 864e5);
const LATER = `${String(later.getDate()).padStart(2, '0')}.${String(later.getMonth() + 1).padStart(2, '0')}.${later.getFullYear()}`;
for (const [label, text, expected] of [
  ['a refusal after 20,000 characters', `From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Invitation to interview\n\nCompany: Fabrikam\n${'x '.repeat(10000)}\nWe cannot invite you to interview.`, 'unknown'],
  ['a refused phone screen joined to a direct phrase', 'From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Interview\n\nWe have decided not to offer a phone screen and please book a time for an interview.', 'unknown'],
  ['a Betreff header that carries the time', `Betreff: Invitation to interview ${SOON} at 10:00\n\nWe cannot invite you to interview.`, 'unknown'],
  ['an indented Subject header that carries the time', `  Subject: Invitation to interview ${SOON} at 10:00\n\nWe cannot invite you to interview.`, 'unknown'],
  ['a date before the refusal in its sentence', `From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Invitation to interview\n\nOn ${SOON} at 10:00, we cannot invite you to interview.`, 'unknown'],
  ['a refused time next to an office-closure time', `From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Invitation to interview\n\nWe cannot invite you to interview on ${SOON} at 10:00. Our office is closed on ${LATER} at 11:00.`, 'unknown'],
  ['a thank-you for an earlier interview before "but" and a refusal', `From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Invitation to interview\n\nThank you for the interview on ${SOON} at 10:00, but we will not invite you to a second interview.`, 'unknown'],
  ['a date before "however" and a refusal', `From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Invitation to interview\n\nOn ${SOON} at 11:00, however, we cannot invite you to interview.`, 'unknown'],
  ['a quoted invitation under a refusal', `From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Re: Invitation to interview\n\nWe cannot invite you to interview after all.\n\n> Your interview for the Backend Engineer role is on ${SOON} at 10:00.`, 'unknown'],
  ['a confirmed Date: label above a withdrawal', `From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Invitation to interview\n\nYour interview has been confirmed\nDate: ${SOON} at 10:00\n\nUnfortunately we cannot invite you to interview after all.`, 'unknown'],
  ['a confirmed When: label above a withdrawal', `From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Invitation to interview\n\nYour interview has been confirmed\nWhen: ${SOON} at 10:00\n\nUnfortunately we cannot invite you to interview after all.`, 'unknown'],
  ['a confirmed When: label above a withdrawal, under an Interview subject', `From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Interview\n\nYour interview has been confirmed\nWhen: ${SOON} at 10:00\n\nUnfortunately we cannot invite you to interview after all.`, 'unknown'],
]) {
  const r = analyzeInvite(text, [], { clarificationDraft: false });
  if (r.classification === expected) pass(`analyzeInvite: ${label} is ${expected}`);
  else fail(`analyzeInvite: ${label}: expected ${expected}, got ${r.classification} ${JSON.stringify(r.inviteEvidence?.reasons)}`);
}
{
  const r = analyzeInvite(`From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Invitation to interview\n\nWe cannot invite you to interview on ${SOON} at 10:00. Your interview for the Backend Engineer role is on ${LATER} at 11:00.`, [], { clarificationDraft: false });
  const want = `${later.getFullYear()}-${String(later.getMonth() + 1).padStart(2, '0')}-${String(later.getDate()).padStart(2, '0')}T11:00`;
  if (r.classification === 'invite' && r.inviteEvidence?.when === want) pass('analyzeInvite: the time returned is the live one, not the refused one');
  else fail(`analyzeInvite: returned time: ${r.classification} ${r.inviteEvidence?.when} (want ${want})`);
}
// A Date: line under "Your interview has been confirmed" labels the interview
// time, so blanking pasted headers keeps it; the subject's time does not lead.
{
  const want = `${later.getFullYear()}-${String(later.getMonth() + 1).padStart(2, '0')}-${String(later.getDate()).padStart(2, '0')}T11:00`;
  for (const [label, text] of [
    ['a confirmed Date: label beside a refusal', `From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Invitation to interview\n\nWe cannot invite you to our office.\nWe would like to invite you to interview by video.\nYour interview has been confirmed\nDate: ${LATER} at 11:00`],
    ['a confirmed Date: label beside a refusal, not the subject time', `From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Invitation to interview ${SOON} at 10:00\n\nWe cannot invite you to our office.\nWe would like to invite you to interview by video.\nYour interview has been confirmed\nDate: ${LATER} at 11:00`],
    ['a body time after a refusal, not the subject time', `From: Fabrikam Talent <talent@fabrikam.example>\nSubject: Invitation to interview ${SOON} at 10:00\n\nThere is no invitation for the Staff Engineer role.\nYour interview for the Backend Engineer role is on ${LATER} at 11:00.`],
  ]) {
    const r = analyzeInvite(text, [], { clarificationDraft: false });
    if (r.classification === 'invite' && r.inviteEvidence?.when === want) pass(`analyzeInvite: ${label} keeps the time`);
    else fail(`analyzeInvite: ${label}: ${r.classification} ${r.inviteEvidence?.when} (want ${want})`);
  }
}
// A wish that cancels, or a prerequisite about an interview or a meeting,
// stays in the refusal; a wish to meet and an assessment request end it.
for (const [text, expected] of [
  ['We cannot invite you to our office and would like to cancel your phone screen.', 'unknown'],
  ['We cannot invite you to our office and would like to extend our apologies for cancelling your phone screen.', 'unknown'],
  ['We cannot invite you to our office and would like to have your phone screen cancelled.', 'unknown'],
  ['We cannot invite you to our office and would like to offer you detailed phone screen feedback.', 'unknown'],
  ['We cannot invite you to interview until we have reviewed your phone screen.', 'unknown'],
  ['Subject: Re: Interview invitation\n\nWe cannot invite you to interview until after our internal meeting on 12 January 2027 at 10:00.', 'unknown'],
  ['We cannot invite you to our office and would like to invite you to a video interview.', 'invite'],
]) {
  expectClass(`${expected === 'invite' ? 'a wish to meet ends the refusal' : 'stays refused'}: ${text.slice(0, 60)}…`, text, expected);
}
// outsideSpans keeps exactly the hits no span overlaps; touching is not overlap.
{
  const spans = [{ start: 30, end: 40 }, { start: 5, end: 10 }, { start: 8, end: 15 }];
  const hits = [[0, 5], [4, 6], [15, 20], [14, 16], [25, 30], [39, 50], [40, 45]].map(([start, end]) => ({ start, end }));
  const kept = outsideSpans(hits, spans).map((h) => `${h.start}-${h.end}`).join(',');
  const brute = hits.filter((h) => !spans.some((r) => h.start < r.end && h.end > r.start)).map((h) => `${h.start}-${h.end}`).join(',');
  if (kept === brute && kept === '0-5,15-20,25-30,40-45') pass('outsideSpans keeps the hits no span overlaps');
  else fail(`outsideSpans: ${kept} (brute force ${brute})`);
  if (outsideSpans(hits, []).length === hits.length) pass('outsideSpans with no spans keeps every hit');
  else fail('outsideSpans with no spans dropped a hit');
}
