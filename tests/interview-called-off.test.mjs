// tests/interview-called-off.test.mjs — an email that cancels an interview.
//
// "Your interview scheduled for 11.01.2027 at 14:00 has been cancelled" keeps the
// subject and the time of the invitation, so it scored as one: reply-matcher
// suggested Interview and invite-match --apply wrote it.
// Run: node --test tests/interview-called-off.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inviteEvidence } from '../lib/invite-evidence.mjs';
import { classifyReply } from '../reply-matcher.mjs';
import { analyzeInvite } from '../invite-match.mjs';

// A proposed time counts up to 90 days ahead, so the dates are relative.
const dayIn = (days) => {
  const date = new Date(Date.now() + days * 864e5);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`;
};
const day = dayIn(20);
const later = dayIn(27);
// The same day written out: "18. January 2027".
const spelled = (dotted, locale) => {
  const [d, m, y] = dotted.split('.').map(Number);
  return `${d}. ${new Date(y, m - 1, d).toLocaleString(locale, { month: 'long' })} ${y}`;
};
const from = 'Jane Doe <jane@acme.example>';

const readAll = (subject, text) => {
  const body = `Company: Acme\n${text}`;
  return {
    evidence: inviteEvidence({ subject, text: body, from }),
    reply: classifyReply({ subject, body_snippet: body, from }),
    match: analyzeInvite(`Subject: ${subject}\n\n${body}`, []),
  };
};

const CALLED_OFF = [
  ['a slot that may open', 'Your interview with Acme', `Your interview on ${day} at 14:00 was cancelled. If a slot opens on ${later} at 10:00, we will let you know.`],
  ['passive', 'Invitation to interview', `Your interview scheduled for ${day} at 14:00 has been cancelled.`],
  ['American spelling', 'Your interview with Acme', `Your interview on ${day} at 14:00 was canceled.`],
  ['active', 'Re: Invitation to interview', `We have to cancel your interview on ${day} at 14:00. The position is on hold.`],
  ['called off', 'Your interview with Acme', `The interview on ${day} at 14:00 has been called off.`],
  ['phone screen', 'Your interview with Acme', `Your phone screen on ${day} at 14:00 has been cancelled.`],
  ['German passive', 'Einladung zum Vorstellungsgespräch', `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr wurde leider abgesagt.`],
  ['German active', 'Einladung zum Vorstellungsgespräch', `Leider müssen wir Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr absagen.`],
  ['the invitation quoted below', 'Re: Invitation to interview', `Your interview has been cancelled.\n\n> We would like to invite you to an interview on ${day} at 14:00.`],
  ['the old meeting link', 'Your interview with Acme', `Your interview on ${day} at 14:00 has been cancelled.\nhttps://meet.google.com/abc-defg-hij`],
  ['a reason that says "should"', 'Your interview with Acme', `Your interview on ${day} at 14:00 has been cancelled as the role should be filled internally.`],
  ['a closing "if"', 'Your interview with Acme', `Your interview on ${day} at 14:00 has been cancelled, please write to us if you have questions.`],
  ['a closing "if" right after the comma', 'Your interview with Acme', `Your interview on ${day} at 14:00 has been cancelled, if you have questions please write to us.`],
  ['German, with the month spelled out', 'Einladung zum Vorstellungsgespräch', `Ihr Vorstellungsgespräch am ${spelled(day, 'de')} um 14:00 Uhr wurde leider abgesagt.`],
  ['an unrelated date after it', 'Your interview with Acme', `Your interview on ${day} at 14:00 has been cancelled. Our office is closed on ${later} at 09:00.`],
  ['the old booking link', 'Your interview with Acme', `Your interview on ${day} at 14:00 has been cancelled. Our old booking link was https://calendly.com/acme/interview for reference.`],
  ['the booking link in the quoted message', 'Your interview with Acme', `Your interview on ${day} at 14:00 has been cancelled.\n> Book your interview: https://calendly.com/acme/interview`],
];
for (const [name, subject, text] of CALLED_OFF) {
  test(`called off: ${name}`, () => {
    const { evidence, reply, match } = readAll(subject, text);
    assert.equal(evidence.invite, false, evidence.reasons.join('; '));
    assert.equal(evidence.calledOff, true);
    assert.equal(evidence.when, '');
    assert.equal(reply.suggestedTrackerUpdate, 'Needs Review');
    assert.notEqual(match.classification, 'invite');
  });
}

const STILL_ON = [
  ['another meeting cancelled', 'Invitation to interview', `Your interview on ${day} at 14:00 is confirmed, but our internal planning meeting was cancelled.`],
  ['"has to be", on a condition', 'Your interview with Acme', `Your interview on ${day} at 14:00 has to be cancelled, if you cannot make it.`],
  ['"we have to", on a condition', 'Invitation to interview', `Your interview is on ${day} at 14:00. We have to cancel your interview, if you cannot make it.`],
  ['not cancelled', 'Your interview with Acme', `Your interview on ${day} at 14:00 has not been cancelled.`],
  ['how to cancel', 'Invitation to interview', `Your interview is on ${day} at 14:00. If you need to cancel your interview, let us know.`],
  ['a cancellation that did not happen yet', 'Invitation to interview', `Your interview is on ${day} at 14:00. If your interview is cancelled, we will call you.`],
  ['a general rule', 'Invitation to interview', `We would like to invite you to an interview on ${day} at 14:00. Cancelled interviews cannot be rebooked.`],
  ['a new time', 'Your interview with Acme', `Your interview on ${day} at 14:00 was cancelled. The new time is ${later} at 10:00.`],
  ['a booking link', 'Your interview with Acme', `Your interview on ${day} at 14:00 was cancelled. Please choose another slot: https://calendly.com/acme/interview`],
  ['a new invitation', 'Your interview with Acme', `Your interview on ${day} at 14:00 was cancelled. We would like to invite you to an interview with another team.`],
  ['another meeting was cancelled', 'Invitation to interview', 'Our internal planning meeting was cancelled. Your interview is confirmed.'],
  ['a cancellation only in the quoted message', 'Invitation to interview', 'Your interview is confirmed.\n> Your interview has been cancelled.'],
  ['a replacement in the same sentence', 'Your interview with Acme', 'Your interview was cancelled, but we would like to invite you to an interview with another team.'],
  ['a new time in the same sentence', 'Your interview with Acme', `Your interview on ${day} at 14:00 was cancelled and moved to ${later} at 10:00.`],
  ['a new time with a dotted day', 'Your interview with Acme', `Your interview on ${day} at 14:00 was cancelled. The new time is ${spelled(later, 'en')} at 10:00.`],
  ['a condition after a comma', 'Einladung zum Vorstellungsgespräch', `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr wird abgesagt, wenn Sie nicht bestätigen.`],
  ['a rule about not confirming', 'Invitation to interview', `Your interview is on ${day} at 14:00. Your interview is cancelled if you do not confirm.`],
];
for (const [name, subject, text] of STILL_ON) {
  test(`still an interview: ${name}`, () => {
    const { evidence, reply } = readAll(subject, text);
    assert.equal(evidence.invite, true, evidence.reasons.join('; '));
    assert.equal(evidence.calledOff, false);
    assert.equal(reply.suggestedTrackerUpdate, 'Interview');
  });
}

test('the new time is the one returned', () => {
  for (const written of [later, spelled(later, 'en')]) {
    const { evidence } = readAll('Your interview with Acme', `Your interview on ${day} at 14:00 was cancelled. The new time is ${written} at 10:00.`);
    assert.equal(evidence.when, `${later.split('.').reverse().join('-')}T10:00`, written);
  }
});

test('--apply leaves the tracker alone on a cancellation', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const folder = mkdtempSync(join(tmpdir(), 'co-called-off-'));
  const tracker = join(folder, 'applications.md');
  const table = [
    '# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    '| 1 | 2026-06-01 | Acme | Engineer | 4.0/5 | Applied | ❌ | — | — |', '',
  ].join('\n');
  writeFileSync(tracker, table);
  const {
    CAREER_OPS_ROOT, CAREER_OPS_DATA_DIR, CAREER_OPS_PROFILE, CAREER_OPS_FOLLOWUPS, ...environment
  } = process.env;
  try {
    const run = spawnSync(process.execPath, [join(root, 'invite-match.mjs'), '--apply', '--id', '1'], {
      encoding: 'utf-8',
      cwd: folder,
      env: { ...environment, CAREER_OPS_TRACKER: tracker },
      input: `Subject: Invitation to interview\n\nCompany: Acme\nYour interview scheduled for ${day} at 14:00 has been cancelled.`,
    });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /requires an interview invite or rejection/);
    assert.equal(readFileSync(tracker, 'utf-8'), table);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('another interview offered before the cancellation still invites', () => {
  const text = 'We would like to invite you to an interview with another team, but your interview with sales was cancelled.';
  assert.equal(inviteEvidence({ subject: 'Invitation to interview', text, from }).invite, true);
});

test('a new time on the line after its label still invites', () => {
  const text = `Your interview on ${day} at 14:00 was cancelled.\nThe new time is:\n${later} at 10:00.`;
  const evidence = inviteEvidence({ subject: 'Invitation to interview', text, from });
  assert.equal(evidence.invite, true, evidence.reasons.join('; '));
  assert.equal(evidence.when.slice(0, 10), later.split('.').reverse().join('-'));
});

test('a new booking link after the old one still invites, and is the one returned', () => {
  const text = 'Your interview was cancelled.\nOld link: https://calendly.com/acme/old\nUse this new booking link: https://calendly.com/acme/new';
  const evidence = inviteEvidence({ subject: 'Invitation to interview', text, from });
  assert.equal(evidence.invite, true, evidence.reasons.join('; '));
  assert.equal(evidence.bookingLink, 'https://calendly.com/acme/new');
});
