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
 * quoted line, a line that opens with a capital, and a labelled line.
 *
 * Run: node test-all.mjs --only email-wrapped-lines
 */

import { classifyEmail, analyzeInvite } from '../invite-match.mjs';
import { classifyReply } from '../reply-matcher.mjs';
import { joinWrappedLines } from '../lib/invite-evidence.mjs';
import { pass, fail } from './helpers.mjs';

console.log('\nemail readers — wrapped lines and runs of spaces');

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

// A header block in lower case keeps its lines, so the subject is still known as
// the subject: kept from the thread, it does not outvote the body that refuses.
{
  const text = 'from: Jane Roe <jane@acme.example>\nto: sam@example.com\nsubject: Re: Invitation to interview\nhi Sam,\nwe have decided not to invite you to interview.';
  same('classifyEmail: a kept subject under lower-case headers does not outvote the refusal', classifyEmail(text).classification, 'unknown');
  same('analyzeInvite: a kept subject under lower-case headers does not outvote the refusal', analyzeInvite(text, []).classification, 'unknown');
}
