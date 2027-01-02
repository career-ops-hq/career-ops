/**
 * tests/email-wrapped-lines.test.mjs — an email reads the same whether or not
 * its sentences wrap. Mail programs break a line at the margin and may put two
 * spaces, a tab or a no-break space between words. classifyEmail()
 * (invite-match.mjs) and classifyReply() (reply-matcher.mjs) compare phrases
 * written with single spaces, so "decided not to move / forward with your
 * application" was no rejection, and "not to invite you to / a phone screen"
 * was an invitation. Both now read the text through joinWrappedLines(), and so
 * does the evidence pass they hand it to.
 *
 * A line break still separates wherever it may be a real one: a blank line, a
 * line that opens with a capital, a quoted or labelled line and the line after
 * it, and the line after one that ends in a colon. A cancellation counts in
 * every reading: joined, as written, and with a line that opens with "if" apart.
 *
 * Run: node test-all.mjs --only email-wrapped-lines
 */

import * as invites from '../invite-match.mjs';
import * as replies from '../reply-matcher.mjs';
import { cancellationReadings, joinWrappedLines } from '../lib/invite-evidence.mjs';
import { pass, fail } from './helpers.mjs';

console.log('\nemail readers — wrapped lines and runs of spaces');

// An interview time counts only near today's date, so the readers run with the
// clock at a fixed day. It is put back after each call: suites can share a process.
const NOW = Date.parse('2026-12-31T12:00:00Z');
const onFixedDay = (reader) => (...args) => {
  const RealDate = globalThis.Date;
  globalThis.Date = class extends RealDate {
    constructor(...parts) { super(...(parts.length ? parts : [NOW])); }
    static now() { return NOW; }
  };
  try { return reader(...args); } finally { globalThis.Date = RealDate; }
};
const classifyEmail = onFixedDay(invites.classifyEmail);
const analyzeInvite = onFixedDay(invites.analyzeInvite);
const classifyReply = onFixedDay(replies.classifyReply);

const show = (s) => JSON.stringify(s);
const same = (label, got, want) => {
  if (got === want) pass(label);
  else fail(`${label}: expected ${show(want)}, got ${show(got)}`);
};

// ── joinWrappedLines ───────────────────────────────────────────────
for (const [label, text, want] of [
  ['a line that goes on in lower case is joined', 'decided not to move\nforward', 'decided not to move forward'],
  ['a Windows line end is joined too', 'decided not to move\r\nforward', 'decided not to move forward'],
  ['spaces around the break are dropped', 'decided not to move  \n   forward', 'decided not to move forward'],
  ['every wrapped line of a paragraph is joined', 'we have\ndecided not\nto move\nforward', 'we have decided not to move forward'],
  ['two spaces are one', 'not to  move forward', 'not to move forward'],
  ['a tab is a space', 'not to\tmove forward', 'not to move forward'],
  ['a no-break space is a space', 'not to\u00a0move forward', 'not to move forward'],
  ['a narrow no-break space is a space', 'not to\u202fmove forward', 'not to move forward'],
  ['a blank line stays', 'decided not to move\n\nforward', 'decided not to move\n\nforward'],
  ['a line of spaces is a blank line', 'decided not to move\n \t\nforward', 'decided not to move\n\nforward'],
  ['a quoted line stays', 'decided not to move\n> forward', 'decided not to move\n> forward'],
  ['the line after a quoted line stays', '> is the interview still on?\nsorry, it is not', '> is the interview still on?\nsorry, it is not'],
  ['the line after a line that ends in a colon stays', 'On Tue, 5 Jan 2027, Sam Poe wrote:\nhi Jane', 'On Tue, 5 Jan 2027, Sam Poe wrote:\nhi Jane'],
  ['a lower-case "on ... wrote:" line stays, and so does the line after it', 'no news about your interview\non Tue, 29 Dec 2026 at 10:00, Sam wrote:\nhi Jane', 'no news about your interview\non Tue, 29 Dec 2026 at 10:00, Sam wrote:\nhi Jane'],
  ['"on ..." stays when "wrote:" is on the next line', 'no news about your interview\non Tue, 29 Dec 2026 at 10:00, Sam Poe <sam@example.com>\nwrote:\nhi Jane', 'no news about your interview\non Tue, 29 Dec 2026 at 10:00, Sam Poe <sam@example.com>\nwrote:\nhi Jane'],
  ['"on ..." stays when the header runs over three lines', 'no news about your interview\non Tue, 29 Dec 2026 at 10:00, Sam Poe\n<sam@example.com>\nwrote:\nhi Jane', 'no news about your interview\non Tue, 29 Dec 2026 at 10:00, Sam Poe\n<sam@example.com>\nwrote:\nhi Jane'],
  ['"on ... wrote:" stays when quoted lines follow', 'no news about your interview\non Tue, 29 Dec 2026 at 10:00, Sam wrote:\n> hi Jane', 'no news about your interview\non Tue, 29 Dec 2026 at 10:00, Sam wrote:\n> hi Jane'],
  ['a line that opens with "on" and is no email header is joined', 'invite you to an interview\non tuesday at 10:00', 'invite you to an interview on tuesday at 10:00'],
  ['a wrapped "on ..." line right above a header is joined', 'looking forward to meeting you\non 12 January 2027 at 10:00\nOn Tue, 29 Dec 2026, Sam wrote:\nhi Jane', 'looking forward to meeting you on 12 January 2027 at 10:00\nOn Tue, 29 Dec 2026, Sam wrote:\nhi Jane'],
  ['a line that opens with "if" is joined like any other', 'invite you to an interview\nif there is a match', 'invite you to an interview if there is a match'],
  ['a line that opens with a capital stays', 'the interview\nWith kind regards', 'the interview\nWith kind regards'],
  ['a line that opens with a digit stays', 'call us on\n555 0100', 'call us on\n555 0100'],
  ['a list item stays', 'we offer\n- phone screen', 'we offer\n- phone screen'],
  ['a labelled line stays', 'From: Jane\nto: sam@example.com\nsubject: hello', 'From: Jane\nto: sam@example.com\nsubject: hello'],
  ['the line after a labelled line stays', 'Subject: Invitation to interview\nhi Sam', 'Subject: Invitation to interview\nhi Sam'],
  ['a folded header line stays', 'Subject: Invitation to\n interview', 'Subject: Invitation to\n interview'],
  ['a link on its own line stays', 'book a time here\nhttps://example.com/book', 'book a time here\nhttps://example.com/book'],
  ['the second line after a label is joined again', 'Subject: hello\nwe have decided not to move\nforward', 'Subject: hello\nwe have decided not to move forward'],
  ['text on one line is unchanged', 'We have decided not to move forward.', 'We have decided not to move forward.'],
  ['no text gives no text', '', ''],
]) same(`joinWrappedLines: ${label}`, joinWrappedLines(text), want);
same('joinWrappedLines: a missing value gives no text', joinWrappedLines(undefined), '');

// ── cancellationReadings ───────────────────────────────────────────
const readings = (text) => show(cancellationReadings(text));
same('cancellationReadings: text on one line has no other reading', readings('Your interview has been cancelled.'), '[]');
same('cancellationReadings: a missing value has none', readings(undefined), '[]');
same('cancellationReadings: the text as written, and with the "if" line apart',
  readings('your interview\nhas been cancelled\nif you have any\nquestions'),
  show(['your interview\nhas been cancelled\nif you have any\nquestions', 'your interview has been cancelled\nif you have any questions']));
same('cancellationReadings: "unless", "falls", "wenn" and "sollten" open a line that stays apart',
  readings('a\nunless b\nfalls c\nwenn d\nsollten e'), show(['a\nunless b\nfalls c\nwenn d\nsollten e']));
same('cancellationReadings: a word that only starts like "if" is joined', readings('not to move\niffy as it sounds'), show(['not to move\niffy as it sounds']));

// A long wrapped paragraph is read in one pass: quadratic work here would take minutes.
{
  const lines = 200000;
  const started = Date.now();
  const joined = joinWrappedLines(Array(lines).fill('and so on').join('\n'));
  const ms = Date.now() - started;
  if (joined.length === lines * 10 - 1 && ms < 5000) pass(`joinWrappedLines: ${lines} wrapped lines in ${ms} ms`);
  else fail(`joinWrappedLines: ${lines} wrapped lines took ${ms} ms and gave ${joined.length} characters`);
}

// ── The same text, laid out differently, gets the same answer ──────
// Each space before a lower-case word is replaced in turn by a line break, a
// Windows line end, an indented line break, two spaces, a tab and a no-break space.
const GAPS = [['a line break', '\n'], ['a Windows line end', '\r\n'], ['an indented line break', ' \n   '],
  ['two spaces', '  '], ['a tab', '\t'], ['a no-break space', '\u00a0']];
function layouts(sentence) {
  const out = [];
  for (const m of sentence.matchAll(/ (?=\p{Ll})/gu)) {
    for (const [name, gap] of GAPS) out.push({ name, text: sentence.slice(0, m.index) + gap + sentence.slice(m.index + 1) });
  }
  return out;
}

const HEADERS = 'From: Jane Roe <jane@acme.example>\nSubject: Your application to Acme Robotics\n\n';
const emailAnswer = (body) => {
  const { classification, phraseStrength, matchedPhrases } = classifyEmail(HEADERS + body);
  return `${classification} ${phraseStrength} [${matchedPhrases.join(', ')}]`;
};
const replyAnswer = (body) => {
  const { type, suggestedTrackerUpdate, evidence } = classifyReply({
    from: 'Jane Roe <jane@acme.example>', subject: 'Your application to Acme Robotics', body_snippet: body,
  });
  return `${type} -> ${suggestedTrackerUpdate} [${evidence.join(', ')}]`;
};

function expectSameInEveryLayout(reader, answer, sentence, wantStart) {
  const want = answer(sentence);
  if (!want.startsWith(wantStart)) {
    fail(`${reader}: on one line ${show(sentence)} should be ${wantStart}, got ${want}`);
    return;
  }
  const off = layouts(sentence).filter(({ text }) => answer(text) !== want);
  if (!off.length) pass(`${reader}: ${wantStart} in every layout: ${sentence}`);
  else fail(`${reader}: ${show(sentence)} is ${want} on one line, but ${answer(off[0].text)} with ${off[0].name}: ${show(off[0].text)} (${off.length} layouts differ)`);
}

for (const [sentence, want] of [
  ['After careful review we have decided not to move forward with your application.', 'rejection strong'],
  ['Unfortunately, you have not been selected.', 'rejection weak'],
  ['We would like to schedule your interview for next week.', 'invite strong'],
  ['Our recruiter would like to set up a time to talk.', 'invite weak'],
  // A refusal stays one however it wraps.
  ['We have decided not to invite you to a phone screen.', 'unknown'],
  ['We may invite you to interview in the future.', 'unknown'],
  ['Should another position become available, we would like to invite you to interview.', 'unknown'],
  ['We are unable to schedule your interview at this time.', 'unknown'],
]) expectSameInEveryLayout('classifyEmail', emailAnswer, sentence, want);

for (const [sentence, want] of [
  ['After careful review we have decided not to move forward with your application.', 'Rejected -> Rejected'],
  ['We are sorry to say that the position has been filled.', 'Rejected -> Rejected'],
  ['We are pleased to offer you the position and will send the offer letter today.', 'Offer -> Offer'],
  ['We would like to do a phone screen with you next week.', 'Interview -> Interview'],
  ['To go on, please complete the form we sent you.', 'Need Action -> Responded'],
  ['We have decided not to invite you to a phone screen.', 'Unknown -> Needs Review'],
  ['We may invite you to interview in the future.', 'Unknown -> Needs Review'],
]) expectSameInEveryLayout('classifyReply', replyAnswer, sentence, want);

// analyzeInvite() adds the evidence pass, which reads sentences: it gets the same text.
const analyzeAnswer = (body) => analyzeInvite(HEADERS + body, []).classification;
for (const [sentence, want] of [
  ['After careful review we have decided not to move forward with your application.', 'rejection'],
  ['We would like to invite you to an interview next week.', 'invite'],
  ['We may invite you to interview in the future.', 'unknown'],
  ['If there is a match, we will invite you to an interview.', 'unknown'],
  ['If your profile is a match, we will invite you to interview.', 'unknown'],
  ['We have decided not to invite you to a phone screen.', 'unknown'],
]) expectSameInEveryLayout('analyzeInvite', analyzeAnswer, sentence, want);

// The case from the report: the break falls inside "not to move / forward".
{
  const wrapped = 'Thank you for applying to Acme Robotics. After careful review we have decided not to move\nforward with your application.';
  same('classifyEmail: a rejection wrapped inside its phrase is a strong rejection', emailAnswer(wrapped), 'rejection strong [decided not to move forward]');
  same('classifyReply: a rejection wrapped inside its phrase is Rejected, not a receipt',
    replyAnswer(wrapped).split(' [')[0], 'Rejected -> Rejected');
  same('analyzeInvite: a rejection wrapped inside its phrase is a rejection', analyzeAnswer(wrapped), 'rejection');
}

// ── A real line break still separates ──────────────────────────────
// None of these is a rejection or an invitation on one line either: the words
// only meet across the break.
for (const [label, body] of [
  ['two paragraphs', 'Our podcast: why we decided not to move\n\nforward with your application is the title of episode 12.'],
  ['a quoted earlier email', 'Please see below.\n> we have decided not to move\n> forward with your application.'],
  ['a closing line in capitals', 'I look forward to the interview\nWith kind regards,\nJane'],
  ['a signature', 'Thank you for your time on the phone\nScreen Design Team, Acme Robotics'],
  ['a list', 'What we cover:\n- how to schedule your\n- interview travel'],
]) {
  same(`classifyEmail: ${label} does not make a phrase`, emailAnswer(body).split(' ')[0], 'unknown');
  const reply = replyAnswer(body);
  if (!/^(?:Rejected|Interview|Offer)\b/.test(reply) && !/-> (?:Rejected|Interview|Offer)\b/.test(reply)) pass(`classifyReply: ${label} does not make a phrase`);
  else fail(`classifyReply: ${label} made a phrase: ${reply}`);
}

// ── A reply typed in lower case under a quoted email ───────────────
// The line under a quoted line, or under "On ... wrote:", is not part of it.
{
  const head = 'From: Jane Roe <jane@acme.example>\nSubject: Re: Invitation to interview\n\nHi Sam,\n\n';
  const tail = '\n\nJane Roe\nAcme Robotics';
  const reply = (subject, body) => {
    const { type, suggestedTrackerUpdate } = classifyReply({ from: 'Jane Roe <jane@acme.example>', subject, body_snippet: body });
    return `${type} -> ${suggestedTrackerUpdate}`;
  };

  const calledOff = `${head}> I look forward to the interview on 12.01.2027 at 10:00.\nunfortunately your interview with Acme Robotics has been cancelled.${tail}`;
  same('analyzeInvite: a cancellation typed under a quoted line still cancels', analyzeInvite(calledOff, []).classification, 'unknown');
  same('classifyReply: a cancellation typed under a quoted line still cancels',
    reply('Re: Invitation to interview', '> I look forward to the interview on 12.01.2027 at 10:00.\nsorry, your interview has been cancelled.'), 'Unknown -> Needs Review');

  const noCall = `${head}> Could we do a phone screen first?\nwe cannot set up a phone screen with you as the team is travelling. Please schedule your interview with Acme Robotics.${tail}`;
  if (analyzeInvite(noCall, []).refusedCall) pass('analyzeInvite: a refused call typed under a quoted line is still found');
  else fail('analyzeInvite: a refused call typed under a quoted line was read as part of the quote');

  const overflow = 'Subject: Invitation to interview - Acme Robotics\n\nHi Sam,\n\nGood news: the role at Acme Robotics is open again. Please schedule your interview here.\n\nJane Roe\n\n'
    + '> Thank you for applying to Acme Robotics. After careful review we have decided not to move\nforward with your application.\n> Jane';
  same('classifyEmail: the last words of a quoted line, pushed onto the next, do not finish its phrase', emailAnswer(overflow).split(' [')[0], 'invite strong');
  same('classifyReply: a question quoted above the answer does not make a rejection',
    reply('Your application to Acme Robotics', '> I wanted to ask whether you have decided not to move\nforward to scheduling? yes, and we will be in touch.'), 'Unknown -> Needs Review');

  const earlier = 'Subject: Invitation to interview - Acme Robotics\n\nHi Sam,\n\nPlease schedule your interview with Acme Robotics here: https://calendly.com/acme/30min\n\nJane Roe\n\n'
    + 'On Tue, 5 Jan 2027, Sam Poe <sam@example.com> wrote:\nhi Jane, the recruiter told me that Acme Robotics cannot set up a phone screen with me as the team is travelling. is that right?\n';
  const read = analyzeInvite(earlier, []);
  if (read.classification === 'invite' && !read.refusedCall) pass('analyzeInvite: an earlier email in lower case under "On ... wrote:" is still the earlier email');
  else fail(`analyzeInvite: an earlier email in lower case under "On ... wrote:" was read as the reply: ${read.classification}, refused call ${show(read.refusedCall)}`);

  // The same with "on ... wrote:" in lower case, right under the reply's last line.
  const earlierLower = 'Subject: Invitation to interview - Acme Robotics\n\nHi Sam,\n\nPlease schedule your interview with Acme Robotics.\n'
    + 'on Tue, 5 Jan 2027, Sam wrote:\nhi Jane, Acme cannot set up a phone screen with me as the team is travelling.\n';
  const readLower = analyzeInvite(earlierLower, []);
  if (readLower.classification === 'invite' && !readLower.refusedCall) pass('analyzeInvite: an earlier email under a lower-case "on ... wrote:" is still the earlier email');
  else fail(`analyzeInvite: an earlier email under a lower-case "on ... wrote:" was read as the reply: ${readLower.classification}, refused call ${show(readLower.refusedCall)}`);

  // Its send time is not a time offered for an interview, quoted with ">" or not.
  for (const old of ['hi Jane, is there any news?', '> hi Jane, is there any news?']) {
    const { type, suggestedTrackerUpdate } = classifyReply({
      from: 'Jane Roe <jane@acme.example>', subject: 'Re: Interview at Acme Robotics', received_at: '2026-12-30T12:00:00Z',
      body_snippet: `Hi Sam,\n\nThanks for your patience, there is no news yet about your interview\non Tue, 29 Dec 2026 at 10:00, Sam wrote:\n${old}`,
    });
    same(`classifyReply: the send time of an earlier email under a lower-case "on ... wrote:" is no interview time: ${show(old)}`, `${type} -> ${suggestedTrackerUpdate}`, 'Unknown -> Needs Review');
  }

  // "... has been cancelled" over a line that opens with "if" reads "cancelled
  // if ...", a condition, once joined. A cancellation found in another reading
  // counts, so the email is left for the user to read.
  for (const body of [
    'Your interview with Acme Robotics has been cancelled\nif you have any questions, just reply to this mail',
    'We cancelled your interview\nif you have any questions, just reply to this mail',
    'Your interview with Acme Robotics is cancelled,\nif you have any questions, just reply to this mail',
    'Your interview on 12.01.2027 at 10:00 is cancelled\nif you have any questions, just reply to this mail',
    'Your interview on 12.01.2027 at 10:00 is cancelled\nif you do not confirm by Friday.',
    'Ihr Vorstellungsgespräch ist abgesagt\nwenn Sie Fragen haben, schreiben Sie uns',
    // The cancellation itself wraps, too.
    'We are sorry to tell you that your interview\non Tuesday 12 January at 10:00 has been cancelled\nif you have any questions, just reply.',
    'Ihr Vorstellungsgespräch\nam Dienstag, 12. Januar um 10:00 Uhr wurde abgesagt\nfalls Sie Fragen haben, melden Sie sich gern.',
  ]) {
    same(`analyzeInvite: a cancellation holds when the next line opens with "if": ${show(body)}`,
      analyzeInvite(head + body + tail, []).classification, 'unknown');
    same(`classifyReply: a cancellation holds when the next line opens with "if": ${show(body)}`,
      reply('Re: Invitation to interview', body), 'Unknown -> Needs Review');
  }
  // And a cancellation that itself wraps is found in the joined text.
  same('analyzeInvite: a cancellation that wraps before "has been cancelled" cancels',
    analyzeInvite(`${head}Unfortunately your interview with Acme Robotics\nhas been cancelled.${tail}`, []).classification, 'unknown');
  same('classifyReply: a cancellation that wraps before "has been cancelled" cancels',
    reply('Re: Invitation to interview', 'Your interview with Acme Robotics\nhas been cancelled.'), 'Unknown -> Needs Review');
  // The words of the line above can turn a cancellation into a condition once
  // joined ("whether ... your interview has been cancelled"): the text as written
  // is one of the readings, and analyzeInvite() returns the evidence that found it.
  {
    const body = 'I am not sure whether my last mail reached you\nyour interview on 12.01.2027 at 10:00 has been cancelled.';
    const read = analyzeInvite(head + body + tail, []);
    same('analyzeInvite: a cancellation under a line with "whether" still cancels', read.classification, 'unknown');
    same('analyzeInvite: and its evidence says so', read.inviteEvidence.calledOff, true);
    same('classifyReply: a cancellation under a line with "whether" still cancels', reply('Re: Invitation to interview', body), 'Unknown -> Needs Review');
  }
  // A condition under a refusal still holds when the two lines are joined.
  for (const body of [
    'There is no deadline for this role\nif selected, a recruiter will contact you to schedule an interview.',
    'We cannot schedule an interview yet\nif selected, we will contact you to schedule an interview.',
  ]) {
    const { type, suggestedTrackerUpdate } = classifyReply({ from: 'Jane Roe <jane@acme.example>', subject: 'Your application to Acme Robotics', body_snippet: body });
    same(`classifyReply: "if selected" under a refusal is no invitation: ${show(body)}`, `${type} -> ${suggestedTrackerUpdate}`, 'Unknown -> Needs Review');
  }
  // A time that only a joined line puts into the interview's sentence is not
  // the interview's time: --apply writes no date from it.
  for (const [label, body, when] of [
    ['a date on the next line is not taken as the interview time', 'Please schedule your interview\nour office is closed on 12.01.2027 at 10:00.', ''],
    ['a time on the interview\'s own line is kept', 'Please schedule your interview on 12.01.2027 at 10:00\nand bring your id.', '2027-01-12T10:00'],
  ]) {
    const result = analyzeInvite(`Subject: Interview at Acme\nDate: Thu, 31 Dec 2026 12:00:00 +0000\n\n${body}`, []);
    same(`analyzeInvite: ${label}`, `${result.classification} ${result.inviteEvidence.when}`.trim(), `invite ${when}`.trim());
    same(`analyzeInvite: ${label}, in the reasons too`, result.inviteEvidence.reasons.some((r) => r.includes('proposed time')), when !== '');
  }
  // Nor does it make the email an invitation.
  {
    const body = 'There is no news about your interview\nour office is closed on 12.01.2027 at 10:00.';
    const result = analyzeInvite(`Subject: Interview update\nDate: Thu, 31 Dec 2026 12:00:00 +0000\n\n${body}`, []);
    same('analyzeInvite: a date on the next line makes no invitation', `${result.classification} ${result.inviteEvidence.invite}`, 'unknown false');
    const { type, suggestedTrackerUpdate } = classifyReply({ from: 'Jane Roe <jane@acme.example>', subject: 'Your application to Acme Robotics', body_snippet: body, received_at: '2026-12-31T12:00:00Z' });
    same('classifyReply: a date on the next line makes no invitation', `${type} -> ${suggestedTrackerUpdate}`, 'Unknown -> Needs Review');
  }
  for (const [label, subject, body, inviteOf, reply] of [
    ['a date on the next line outranks no refusal', 'Re: Interview scheduled', 'We have decided not to invite you to interview.\nThank you for your interest in the interview\nour office is closed on 12.01.2027 at 10:00.', 'unknown', 'Unknown -> Needs Review'],
    ['a new time after a wrapped cancellation still invites', 'Re: Invitation to interview', 'Your interview has been\ncancelled. We can offer you a new slot on 14.01.2027 at 14:00.', 'invite', 'Interview -> Interview'],
    ['a date on the next line outweighs no receipt', 'Your application to Acme Robotics', 'Thank you for your application. We will write to you once your interview is scheduled\nour office is closed on 12.01.2027 at 10:00.', 'unknown', 'Unknown -> Needs Review'],
    ['a time on its own line still outweighs a receipt', 'Your application to Acme Robotics', 'Thank you for your application. The phone screen call is on 12.01.2027 at 10:00. Please confirm your\navailability.', 'invite', 'Interview -> Interview'],
    ['another date on the line before keeps the interview', 'Your application to Acme Robotics', 'We received your answer on 01.01.2027 at 09:00\nyour interview is on 12.01.2027 at 14:00.', 'unknown', 'Interview -> Interview'],
  ]) {
    const result = analyzeInvite(`Subject: ${subject}\nDate: Thu, 31 Dec 2026 12:00:00 +0000\n\n${body}`, []);
    same(`analyzeInvite: ${label}`, `${result.classification} ${result.inviteEvidence.when}`.trim(), inviteOf);
    const { type, suggestedTrackerUpdate } = classifyReply({ from: 'Jane Roe <jane@acme.example>', subject, body_snippet: body, received_at: '2026-12-31T12:00:00Z' });
    same(`classifyReply: ${label}`, `${type} -> ${suggestedTrackerUpdate}`, reply);
  }
  // An invitation that depends on a condition stays none when the "if" is on the next line.
  {
    const body = 'Thank you for your application.\nWe would like to\ninvite you to an interview\nif your profile matches the role.';
    same('analyzeInvite: a wrapped invitation over "if your profile matches" is no invitation',
      analyzeInvite(`Subject: Your application at Acme\n\n${body}`, []).classification, 'unknown');
    same('classifyReply: a wrapped invitation over "if your profile matches" is no invitation',
      reply('Your application at Acme', body), 'Unknown -> Needs Review');
  }
  // On one line a rule about not confirming cancels nothing, as before.
  same('classifyReply: a rule about not confirming, on one line, cancels nothing',
    reply('Re: Invitation to interview', 'Your interview on 12.01.2027 at 10:00 is cancelled if you do not confirm by Friday.'), 'Interview -> Interview');

  // The subject is read the same way as the body.
  same('classifyReply: a no-break space in the subject', reply('Interview\u00a0invitation', 'Details will follow.'), 'Interview -> Interview');
  same('classifyReply: a tab in the subject', reply('Position has been\tfilled', 'Details will follow.'), 'Rejected -> Rejected');
}

// A header block in lower case keeps its lines, so the subject is still known as
// the subject: kept from the thread, it does not outvote the body that refuses.
{
  const text = 'from: Jane Roe <jane@acme.example>\nto: sam@example.com\nsubject: Re: Invitation to interview\nhi Sam,\nwe have decided not to invite you to interview.';
  same('classifyEmail: a kept subject under lower-case headers does not outvote the refusal', classifyEmail(text).classification, 'unknown');
  same('analyzeInvite: a kept subject under lower-case headers does not outvote the refusal', analyzeInvite(text, []).classification, 'unknown');
}
