/**
 * tests/invite-match-refused-call.test.mjs — an email that says no to a call ("we
 * cannot set up a phone screen with you") still names a phone screen, so it reads
 * as an invite. `invite-match.mjs --apply` then moved the row to Interview. The
 * reading stays, because an interview may still stand, but the refusing sentence
 * comes with it as `refusedCall`, and --apply waits for --id.
 *
 * Run: node test-all.mjs --only invite-match-refused-call
 */

import { mkdtempSync, writeFileSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import { analyzeInvite, selectApplyTarget } from '../invite-match.mjs';
import { findRefusedCall } from '../lib/invite-evidence.mjs';
import { pass, fail, rmSync } from './helpers.mjs';

console.log('\ninvite-match.mjs — an email that says no to a call');

const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'invite-match.mjs');
const refusedCallSentence = (text) => findRefusedCall(text)?.shown ?? '';
const check = (label, ok, got = '') => (ok ? pass(label) : fail(`${label}${got === '' ? '' : `: got ${JSON.stringify(got)}`}`));

for (const text of [
  'We cannot schedule an interview with you at this time.',
  "We're not able to set up a phone screen with you at this time.",
  'We\u2019re not able to set up a phone screen with you.',
  'Unfortunately, we will not be scheduling a technical interview with you.',
  'We have decided not to set up a call.',
  'We have decided against arranging an interview.',
  'We are no longer able to offer you an interview.',
  'We will not, at this time, be arranging a video interview.',
  'I cannot book you in for an interview with the team.',
  'Acme is unable to arrange a phone interview.',
  'It is not possible for us to schedule another interview.',
  'An interview cannot be arranged for this role.',
  'We cannot set up a phone screen, but we can host you in our office.',
  'We are unable to schedule\nan interview with you.',
  'We will not be moving forward with a phone screen.',
  'We have decided against a phone screen.',
  'A phone screen is not possible at this time.',
  'You have not been selected for a phone screen.',
  'We are not able to schedule a 30-minute phone screen with you.',
  'Thank you for your interest, but unfortunately Acme is unable to set up a phone screen.',
  'Thank you for applying and unfortunately Acme cannot set up a phone screen.',
  'We cannot hold your interview on Friday as the role has been filled.',
  'We cannot schedule an interview this month because hiring is paused.',
  'We cannot set up a phone screen with you, as the role was filled before we reached your application.',
  'We will not be scheduling interviews over the coming months.',
  'Thank you for applying, but it is not possible to schedule a phone screen with you.',
]) check(`says no: ${text.replaceAll('\n', ' / ')}`, refusedCallSentence(`Hi Sam,\n\n${text}\n\nThanks,\nJordan`) === text.replaceAll('\n', ' ').replaceAll('\u2019', "'"), refusedCallSentence(`Hi Sam,\n\n${text}`));

for (const text of [
  'We would like to invite you to an interview.',
  "We can't wait to schedule your interview.",
  "Please don't hesitate to schedule a call with us.",
  'Please do not book a call before Monday.',
  'Do not schedule a call with anyone else.',
  'You cannot schedule an interview by phone.',
  'If we cannot set up a phone screen this week, we will find another day.',
  'We have not received your availability yet, please schedule a call.',
  'We have not yet scheduled your phone screen.',
  'We are not able to offer travel costs for the interview.',
  'We cannot schedule an interview until you complete the assessment.',
  "Why can't we schedule a call?",
  'Reply here if you want to change the time, or are unable to schedule an interview in January.',
  'Contact me if you need help, have questions, or cannot schedule your interview online.',
  "Sorry I couldn't give you a call yesterday.",
  'I see you have not been scheduled for a phone screen, so please schedule your interview now.',
  'We are unable to offer interview feedback to every candidate.',
  'We are not able to set up screen sharing.',
  'Acme does not conduct interviews over chat, and never asks for payment.',
  'We do not offer phone interviews, so please plan to join us in the office.',
  'Please note that interviews cannot be booked through this address.',
  "We can't schedule the interview for Tuesday, so please send me your availability.",
  'Sorry we were not able to schedule an interview sooner.',
  "We can't schedule your interview yet.",
  'We are not yet able to set up a phone screen with you.',
  '-----Original Message-----\nI cannot schedule a call this month, sorry. We cannot schedule an interview.',
  'On Tue, 5 Jan 2027, Sam Taylor wrote:\nI cannot schedule a call.',
  '> We cannot schedule an interview with you.',
]) check(`no refusal: ${text}`, refusedCallSentence(`Hi Sam,\n\n${text}\n\nThanks,\nJordan`) === '', refusedCallSentence(text));

// The warning is one line of plain text, whatever the email holds.
{
  const said = refusedCallSentence(`We cannot\u001b[31m schedule. We cannot schedule an interview\u001b[2J\u202e with ${'you '.repeat(200)}`);
  check('the sentence holds no control characters and at most 200 characters', said.length > 0 && said.length <= 200 && !/[\p{Cc}\p{Cf}]/u.test(said), said);
}

const analyze = (text) => analyzeInvite(text, [], { });
{
  const r = analyze('We cannot set up a phone screen with you.');
  check('a refused call still reads as an invite', r.classification === 'invite', r.classification);
  check('... with the sentence as a warning', r.refusedCall === 'We cannot set up a phone screen with you.', r.refusedCall);
  check('... and without a clarification draft', r.clarificationDraft?.skipped === true && /says no to a call/.test(r.clarificationDraft.skipReason), r.clarificationDraft);
}
{
  const long = refusedCallSentence(`Thank you for your interest in the ${'very '.repeat(60)}senior role, but we cannot set up a phone screen with you.`);
  check('a long sentence is shown from its refusal on', long === '... cannot set up a phone screen with you.', long);
}
{
  const when = new Date(Date.now() + 14 * 864e5);
  const day = `${when.getDate()} ${when.toLocaleString('en-US', { month: 'long' })} ${when.getFullYear()} at 10:00`;
  const later = day.replace('10:00', '15:00');
  const subject = 'Subject: Re: Invitation to interview\n\n';
  check('a refused time is no live interview', analyze(`${subject}We cannot hold the interview on ${day} because the role was filled.`).refusedCall !== null);
  check('a new time beside a refused one is a live interview', analyze(`${subject}We cannot hold the interview on ${day}. Can we do ${later} instead?`).refusedCall === null);
  check('... also on a "When:" line', analyze(`${subject}We cannot hold the interview on ${day}.\nWhen: ${later}`).refusedCall === null);
  check('a "When:" line with the refused time is no new time', analyze(`${subject}We cannot hold the interview on ${day}.\nWhen: ${day}`).refusedCall !== null);
  check('... also in the refusing sentence', analyze(`${subject}We cannot hold the interview on ${day}, but can meet on ${later}.`).refusedCall === null);
  check('two refused times are no new time', analyze(`${subject}We cannot hold the interview on ${day}. We cannot hold the interview on ${later}.`).refusedCall !== null);
  check('a time about something else is no interview', analyze(`${subject}We cannot set up a phone screen. The role was filled on ${day}.`).refusedCall !== null);
  check("the subject's time is no new time", analyze(`Subject: Re: Invitation to interview on ${day}\n\nWe cannot set up a phone screen.`).refusedCall !== null);
  const link = 'https://calendly.com/acme/interview';
  check('a booking link in the new message is a live interview', analyze(`${subject}We cannot set up a phone screen, but you can book an interview here: ${link}`).refusedCall === null);
  check('... also in the refusing sentence', analyze(`${subject}We are not able to book your interview for you, please pick a time at ${link}`).refusedCall === null);
  check('... also with an HTML-escaped query', analyze(`${subject}We cannot offer an onsite interview, please book a video interview: ${link}?month=2027-01&amp;name=Sam`).refusedCall === null);
  check('a cancelled time after "so" is no new time', analyze(`${subject}We cannot hold your interview, so the call on ${day} is cancelled.`).refusedCall !== null);
  for (const [name, old] of [['>', `On Mon, 4 Jan 2027, Jordan wrote:\n> Book your interview here: ${link}`],
    ['Original Message', `-----Original Message-----\nBook your interview here: ${link}`], ['time', `On Mon, 4 Jan 2027, Jordan wrote:\n> Your interview is on ${day}.`]]) {
    check(`the quoted invitation is no live interview (${name})`, analyze(`${subject}We cannot set up a phone screen with you.\n\n${old}`).refusedCall !== null);
  }
  check('a Date: header is no new time', analyze(`From: Jordan Reyes <jordan@acme.example>\nDate: ${later}\n${subject}We cannot hold the interview on ${day} because the role was filled.`).refusedCall !== null);
  check('another time is a live interview', analyze(`${subject}We cannot set up a phone screen. Your interview is on ${later}.`).refusedCall === null);
}
check('an invite has no warning', analyze('We would like to invite you to a phone screen.').refusedCall === null);
check('an email that is no invite has no warning', analyze('Thank you for your application.').refusedCall === null);
check('a booking link is a live interview', analyze('We cannot set up a phone screen by email. Schedule your interview here: https://calendly.com/acme/interview').refusedCall === null);

// --apply waits for --id, also when the subject alone would be enough to apply.
const target = { appNumber: 12, company: 'Acme', role: 'Designer', status: 'Applied', nameScore: 1 };
const refused = { classification: 'invite', phraseStrength: 'strong', candidates: [target], refusedCall: 'We cannot set up a call.' };
check('no --id: not applied, and the sentence is shown', /We cannot set up a call\./.test(selectApplyTarget(refused, null).error || ''));
check('--id applies as before', selectApplyTarget(refused, 12).target === target);
check('without the warning a strong invite applies', selectApplyTarget({ ...refused, refusedCall: null }, null).target === target);

check('an answer below a quote is read', refusedCallSentence('On Tue, 5 Jan 2027, Sam Taylor wrote:\n> Any news?\n\nWe cannot set up a phone screen with you.') !== '');
{
  const two = selectApplyTarget({ ...refused, candidates: [target, { ...target, appNumber: 13 }] }, null);
  check('two rows: still ambiguous, and the sentence is shown', two.code === 3 && two.candidates.length === 2 && /We cannot set up a call\./.test(two.error), two.error);
}

const dir = mkdtempSync(join(tmpdir(), 'co-refused-call-'));
try {
  const tracker = join(dir, 'applications.md');
  const mail = join(dir, 'mail.txt');
  const rows = '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 12 | 2026-12-10 | Acme | Product Designer | 4.2/5 | Applied | | | |\n';
  writeFileSync(tracker, rows);
  writeFileSync(mail, 'From: Jordan Reyes <jordan@acme.example>\nSubject: Re: Invitation to interview at Acme\n\nHi Sam,\n\nUnfortunately, we cannot set up a phone screen with you at this time.\n\nBest regards,\nJordan\n');
  const run = (...args) => spawnSync(process.execPath, [SCRIPT_PATH, '--file', mail, '--apply', '--summary', ...args],
    { encoding: 'utf-8', input: '', timeout: 60000, env: { ...process.env, CAREER_OPS_TRACKER: tracker } });
  const plain = run();
  check('--apply leaves the row as it is', plain.status === 2 && readFileSync(tracker, 'utf-8') === rows, plain.stderr);
  check('... and shows the sentence and how to apply', /cannot set up a phone screen/.test(plain.stderr) && /--id 12/.test(plain.stderr) && /WARNING: this email says no to a call/.test(plain.stdout), plain.stderr);
  const named = run('--id', '12');
  check('--apply --id 12 moves it', named.status === 0 && /\| Interview \|/.test(readFileSync(tracker, 'utf-8')), named.stderr);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
