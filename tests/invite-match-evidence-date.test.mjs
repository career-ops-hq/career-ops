// tests/invite-match-evidence-date.test.mjs — the interview date --apply writes.
//
// extractInterviewDate() reads ISO and English month-name dates. The evidence
// pass reads more ("11.01.2027 at 14:00", "am 11. Januar 2027 um 14:00 Uhr") and
// reported the time, while --apply wrote "Interview scheduled" with no date.
// Run: node --test tests/invite-match-evidence-date.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeInvite, trackerInterviewDate } from '../invite-match.mjs';

// The evidence pass accepts a time up to 90 days ahead, so the date is relative.
const inTwentyDays = new Date(Date.now() + 20 * 864e5);
const pad = (n) => String(n).padStart(2, '0');
const day = pad(inTwentyDays.getDate());
const month = pad(inTwentyDays.getMonth() + 1);
const year = inTwentyDays.getFullYear();
const iso = `${year}-${month}-${day}`;
const dotted = `${day}.${month}.${year}`;
const dateFor = (text) => trackerInterviewDate(analyzeInvite(text, []), text);

test('a time only the evidence pass reads gives the tracker its date', () => {
  assert.equal(dateFor(`Subject: Invitation to interview\n\nWe would like to invite you to an interview on ${dotted} at 14:00.`), iso);
  assert.equal(dateFor(`Betreff: Einladung zum Vorstellungsgespräch\n\nWir möchten Sie zu einem Vorstellungsgespräch am ${dotted} um 14:00 Uhr einladen.`), iso);
});

test('the date tied to the interview wording still comes first', () => {
  assert.equal(dateFor(`Subject: Invitation to interview\n\nYour interview is scheduled for ${iso}. Our office call line is open on 05.01.2099 at 10:00.`), iso);
});

test('an interview the email calls off gives no date', () => {
  for (const text of [
    `Subject: Your interview with Acme\n\nYour interview on ${dotted} at 14:00 was cancelled.`,
    `Subject: Your interview with Acme\n\nYour interview on ${dotted} at 14:00 has been postponed.`,
    `Betreff: Vorstellungsgespräch\n\nIhr Vorstellungsgespräch am ${dotted} um 14:00 Uhr wurde leider abgesagt.`,
    `Betreff: Vorstellungsgespräch\n\nIhr Vorstellungsgespräch am ${dotted} um 14:00 Uhr muss verschoben werden.`,
  ]) assert.equal(dateFor(text), null, text);
});

test('"not cancelled" keeps the date', () => {
  assert.equal(dateFor(`Subject: Your interview with Acme\n\nYour interview on ${dotted} at 14:00 is confirmed and was not cancelled.`), iso);
});

test('German "nicht abgesagt" and a conditional keep the date', () => {
  const subject = 'Betreff: Einladung zum Vorstellungsgespräch';
  assert.equal(dateFor(`${subject}\n\nIhr Vorstellungsgespräch am ${dotted} um 14:00 Uhr wurde nicht abgesagt.`), iso);
  assert.equal(dateFor(`${subject}\n\nIhr Vorstellungsgespräch ist am ${dotted} um 14:00 Uhr. Falls Sie den Termin verschieben möchten, melden Sie sich.`), iso);
});

test('a call-off stated after a conditional clause gives no date', () => {
  const invitation = `Subject: Invitation to interview\n\nWe would like to invite you to an interview on ${dotted} at 14:00.`;
  const einladung = `Betreff: Einladung zum Vorstellungsgespräch\n\nIhr Vorstellungsgespräch ist am ${dotted} um 14:00 Uhr.`;
  assert.equal(dateFor(`${invitation} If you already arranged travel, please note that this interview has been cancelled.`), null);
  assert.equal(dateFor(`${einladung} Falls Sie schon gebucht haben, der Termin wurde leider abgesagt.`), null);
  assert.equal(dateFor(`${invitation} If you have not heard, your interview is cancelled.`), null);
  // The call-off that only follows from the condition has not happened.
  assert.equal(dateFor(`${invitation} If you have not confirmed by Friday, your interview is cancelled.`), iso);
  assert.equal(dateFor(`${einladung} Falls Sie verhindert sind, haben wir nichts gegen ein Verschieben des Termins.`), iso);
  assert.equal(dateFor(`${invitation} If you do not confirm, your interview will be cancelled.`), iso);
  assert.equal(dateFor(`${invitation} If this time does not suit you, the interview can be rescheduled.`), iso);
});

test('"das absagen" calls the interview off, "das Absagen" only names it', () => {
  const einladung = `Betreff: Einladung zum Vorstellungsgespräch\n\nIhr Vorstellungsgespräch ist am ${dotted} um 14:00 Uhr.`;
  assert.equal(dateFor(`${einladung} Leider müssen wir das absagen.`), null);
  assert.equal(dateFor(`${einladung} Leider müssen wir das verschieben.`), null);
  assert.equal(dateFor(`${einladung} Falls Sie schon gebucht haben, wir mussten das leider absagen.`), null);
  assert.equal(dateFor(`${einladung} Falls Sie schon gebucht haben, WURDE IHR TERMIN VERSCHOBEN.`), null);
  assert.equal(dateFor(`${einladung} Das Absagen ist über den Link möglich.`), iso);
});

test('a step already taken is no condition, a deadline ahead is one', () => {
  const invitation = `Subject: Invitation to interview\n\nWe would like to invite you to an interview on ${dotted} at 14:00.`;
  assert.equal(dateFor(`${invitation} If you already booked, your interview is cancelled.`), null);
  assert.equal(dateFor(`${invitation} If you've already booked travel, your interview is now cancelled.`), null);
  assert.equal(dateFor(`${invitation} If you have not heard by email, your interview is cancelled.`), null);
  assert.equal(dateFor(`${invitation} If you have not heard from us by tomorrow, your interview is cancelled.`), iso);
  assert.equal(dateFor(`${invitation} If you already booked travel, your interview is cancelled if you do not confirm by Friday.`), iso);
  assert.equal(dateFor(`${invitation} If you already booked, no other interview will be cancelled.`), iso);
});

test('a date the interview is "rescheduled from" is not written', () => {
  assert.equal(dateFor(`Subject: Invitation to interview\n\nYour interview has been rescheduled from ${dotted} at 14:00. A new date will follow.`), null);
});

test('an invite with no date has none', () => {
  assert.equal(dateFor('Subject: Invitation to interview\n\nWe would like to invite you to an interview. When are you available?'), null);
});

test('--apply writes that date in the tracker row', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const folder = mkdtempSync(join(tmpdir(), 'co-invite-date-'));
  const tracker = join(folder, 'applications.md');
  writeFileSync(tracker, [
    '# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    '| 1 | 2026-06-01 | Fabrikam | Engineer | 4.0/5 | Applied | ❌ | — | — |', '',
  ].join('\n'));
  const {
    CAREER_OPS_ROOT, CAREER_OPS_DATA_DIR, CAREER_OPS_PROFILE, CAREER_OPS_FOLLOWUPS, ...environment
  } = process.env;
  try {
    execFileSync(process.execPath, [join(root, 'invite-match.mjs'), '--apply', '--id', '1'], {
      encoding: 'utf-8',
      cwd: folder,
      env: { ...environment, CAREER_OPS_TRACKER: tracker },
      input: `Subject: Invitation to interview\n\nCompany: Fabrikam\nWe would like to invite you to an interview on ${dotted} at 14:00.`,
    });
    assert.match(readFileSync(tracker, 'utf-8'), new RegExp(`\\| Interview \\|.*Interview: ${iso}`));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
