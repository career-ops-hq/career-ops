// tests/interview-called-off-after-but.test.mjs — a cancellation told after "but".
//
// "Your interview was scheduled for 11.01.2027 at 14:00, but has been cancelled"
// was read as an invitation, because the search for the cancellation stopped at
// every "but", not only at one that turns to another meeting.
// Run: node --test tests/interview-called-off-after-but.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { inviteEvidence } from '../lib/invite-evidence.mjs';

// A proposed time counts up to 90 days ahead, so the dates are relative.
const dayIn = (days) => {
  const date = new Date(Date.now() + days * 864e5);
  const pad = (number) => String(number).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`;
};
const day = dayIn(20);
const later = dayIn(27);
const read = (text) => inviteEvidence({ subject: 'Your interview with Acme', text, from: 'Jane Doe <jane@acme.example>' });

const CALLED_OFF = [
  `Your interview was scheduled for ${day} at 14:00, but has been cancelled.`,
  `Your interview was scheduled for ${day} at 14:00 but had to be cancelled.`,
  `Your interview on ${day} at 14:00 was confirmed but is now cancelled.`,
  `Your interview was scheduled for ${day} at 14:00, however it has been cancelled.`,
  `Your interview was scheduled for ${day} at 14:00, but unfortunately it was cancelled.`,
  `Your interview was scheduled for ${day} at 14:00, but we had to cancel it.`,
  `Your interview was scheduled for ${day} at 14:00, but we unfortunately have to cancel.`,
  `Your interview was scheduled for ${day} at 14:00, but we have cancelled it.`,
  `Your interview was scheduled for ${day} at 14:00, but we've now called it off.`,
  `Your interview on ${day} at 14:00 has unfortunately been cancelled.`,
  `Your interview on ${day} at 14:00 was confirmed and has now been cancelled.`,
  `Your interview on ${day} at 14:00 was confirmed and then was cancelled.`,
  `Your interview on ${day} at 14:00 was confirmed and unfortunately was cancelled.`,
  `Your interview on ${day} at 14:00 was confirmed and now it has been cancelled.`,
  `Your interview on ${day} at 14:00 was confirmed and it had to be cancelled.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr wurde bestätigt und es wurde leider abgesagt.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr wurde bestätigt und es wurde wegen Krankheit abgesagt.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr wurde bestätigt und es wurde wegen der Erkrankung des Interviewers abgesagt.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr wurde bestätigt und es wurde wegen Krankheit der Interviewerin abgesagt.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr wurde bestätigt und es wurde wegen Krankheit der Kollegen abgesagt.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr wurde bestätigt und es wurde wegen Krankheit der Interviewer abgesagt.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr wurde bestätigt und es ist wegen Krankheit abgesagt worden.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr wurde bestätigt und es musste wegen Krankheit abgesagt werden.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr wurde bestätigt und dann abgesagt.`,
  `Your interview on ${day} at 14:00 with Jane and the team has been cancelled.`,
  `Your interview on ${day} at 14:00 has now been cancelled.`,
  `Ihr Vorstellungsgespräch war für den ${day} um 14:00 Uhr geplant, wurde aber abgesagt.`,
  `Ihr Vorstellungsgespräch war für den ${day} um 14:00 Uhr geplant, wurde aber wegen Krankheit abgesagt.`,
  `Ihr Vorstellungsgespräch war für den ${day} um 14:00 Uhr geplant, aber wurde leider abgesagt.`,
  `Ihr Vorstellungsgespräch war für den ${day} um 14:00 Uhr geplant, aber wir müssen es leider absagen.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr mussten wir jedoch absagen.`,
];
for (const text of CALLED_OFF) {
  test(`called off: ${text.replaceAll(day, 'DAY')}`, () => {
    const evidence = read(text);
    assert.equal(evidence.calledOff, true, evidence.reasons.join('; '));
    assert.equal(evidence.invite, false, evidence.reasons.join('; '));
    assert.equal(evidence.when, '');
  });
}

const STILL_ON = [
  `Your interview on ${day} at 14:00 is confirmed, but our planning meeting was cancelled.`,
  `Your interview on ${day} at 14:00 is confirmed, but the office tour has been cancelled.`,
  `Your interview on ${day} at 14:00 is confirmed, but we had to cancel the office tour.`,
  `Your interview on ${day} at 14:00 is confirmed, but we have cancelled the office tour.`,
  `Your interview on ${day} at 14:00 is confirmed and the office tour has now been cancelled.`,
  `Your interview on ${day} at 14:00 is confirmed and then our tour was cancelled.`,
  `Your interview on ${day} at 14:00 is confirmed and since it is raining, the office tour has now been cancelled.`,
  `Your interview on ${day} at 14:00 is confirmed and now it is raining, the office tour has now been cancelled.`,
  `Your interview on ${day} at 14:00 is confirmed and it was because of the cancelled tour that our meeting has now been cancelled.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr wurde bestätigt und es wurde wegen Krankheit der Rundgang abgesagt.`,
  `Your interview on ${day} at 14:00 is confirmed and this week the office tour has been cancelled.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr ist bestätigt und die Führung wurde abgesagt.`,
  `Your interview on ${day} at 14:00 is confirmed, but we called, and nobody answered.`,
  `Your interview on ${day} at 14:00 is confirmed, but we have to call.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr ist bestätigt und die Führung wurde aber abgesagt.`,
  `Your interview on ${day} at 14:00 is confirmed, but it is cancelled if you do not reply.`,
  `Your interview on ${day} at 14:00 was moved, but has not been cancelled.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr ist bestätigt, aber die Führung wurde abgesagt.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr ist bestätigt, die Führung wurde aber abgesagt.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr ist bestätigt, jedoch wurde die Führung abgesagt.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr ist bestätigt, den Rundgang mussten wir jedoch absagen.`,
  `Ihr Vorstellungsgespräch am ${day} um 14:00 Uhr wurde verlegt, wurde aber nicht abgesagt.`,
];
for (const text of STILL_ON) {
  test(`still an interview: ${text.replaceAll(day, 'DAY')}`, () => {
    const evidence = read(text);
    assert.equal(evidence.calledOff, false);
    assert.equal(evidence.invite, true, evidence.reasons.join('; '));
  });
}

test('a slot that was arranged earlier is no replacement', () => {
  for (const text of [
    `We had scheduled a new slot for you on ${day} at 14:00, but your interview has been cancelled.`,
    `We had scheduled a new slot for you on January 19, 2027 at 14:00, but your interview has been cancelled.`,
    `A new slot was booked for ${day} at 14:00, but your interview has been cancelled.`,
  ]) {
    const evidence = read(text);
    assert.equal(evidence.calledOff, true, text);
    assert.equal(evidence.when, '', text);
  }
});

test('a slot that hangs on a condition is no offer', () => {
  for (const text of [
    `If a new slot works out on ${later} at 10:00, we will let you know.`,
    `If a slot opens, we will notify you; the new interview would be on ${later} at 10:00.`,
  ]) assert.equal(read(`Your interview has been cancelled. ${text}`).calledOff, true, text);
});

test('a new slot offered beside the old one is a replacement', () => {
  const evidence = read(`Your interview was scheduled for ${day} at 14:00, we can offer a new slot on ${later} at 10:00, but your interview on ${day} has been cancelled.`);
  assert.equal(evidence.invite, true, evidence.reasons.join('; '));
  assert.equal(evidence.when, `${later.split('.').reverse().join('-')}T10:00`);
});

test('a new slot stays an offer when the reader may ask for another time', () => {
  const iso = later.split('.').reverse().join('-');
  for (const ending of ['; if another time suits you better, tell us.', ', but if another time works better, tell us.', '; if a slot opens earlier, we will call you.']) {
    const evidence = read(`Your interview on ${day} at 14:00 has been cancelled. We can offer a new slot on ${later} at 10:00${ending}`);
    assert.equal(evidence.invite, true, ending);
    assert.equal(evidence.when, `${iso}T10:00`, ending);
  }
});

test('a long hostile text stays fast', () => {
  const started = performance.now();
  for (const unit of ['your interview but ', 'your interview, wurde aber ', 'ihr termin aber es ', 'your interview, but it was ', 'a new slot had ']) read(unit.repeat(1000));
  assert.ok(performance.now() - started < 3000);
});
