// tests/invite-evidence-time-formats.test.mjs — lib/invite-evidence.mjs reads
// an ISO date followed by a time, a time written before the date, and a date
// followed by "from <time> to <time>" (#10693). The format, not the language:
// French invites are #9887.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inviteEvidence, parseProposedTime, formatWallTime } from '../lib/invite-evidence.mjs';

const REF = new Date('2026-12-30T10:00:00Z');
const when = (text) => formatWallTime(parseProposedTime(text, REF));

test('an ISO date followed by a time is read', () => {
  assert.equal(when('2027-01-04 at 15:00'), '2027-01-04T15:00');
  assert.equal(when('2027-01-04 15:00'), '2027-01-04T15:00');
  assert.equal(when('2027-01-04 at 3:00 pm'), '2027-01-04T15:00');
  assert.equal(when('the call is on 2027-01-04 at 09:30'), '2027-01-04T09:30');
  assert.equal(when('2027-13-04 at 15:00'), '', 'a month past 12 is not a date');
  assert.equal(when('2027-02-31 at 15:00'), '', 'a day the month does not have is not a date');
});

test('a time written before the date is read', () => {
  assert.equal(when('3pm on January 4'), '2027-01-04T15:00');
  assert.equal(when('3:00 PM on Monday, January 4'), '2027-01-04T15:00');
  assert.equal(when('9:30 am on January 4, 2027'), '2027-01-04T09:30');
  assert.equal(when('3pm on January 4 and 4pm on January 5'), '2027-01-04T15:00', 'the first time in text order');
});

test('a date followed by a "from ... to ..." range is read from its start', () => {
  assert.equal(when('January 4 from 3pm to 4pm'), '2027-01-04T15:00');
  assert.equal(when('January 4 from 3:00 pm to 4:00 pm'), '2027-01-04T15:00');
  assert.equal(when('January 4 at 3pm'), '2027-01-04T15:00', 'the existing "at" form still reads');
});

test('the six reported lines count as an invite with the proposed time', () => {
  const date = new Date('2026-12-30T10:00:00Z');
  for (const text of [
    'January 4 at 3pm',
    '2027-01-04 at 15:00',
    '2027-01-04 15:00',
    '3pm on January 4',
    '3:00 PM on Monday, January 4',
    'January 4 from 3pm to 4pm',
  ]) {
    const r = inviteEvidence({
      subject: 'Interview',
      text: `Your interview is confirmed for ${text}.`,
      from: 'hr@acme.example',
      date,
    });
    assert.equal(r.invite, true, text);
    assert.equal(r.score, 5, text);
    assert.equal(r.when, '2027-01-04T15:00', text);
  }
});

test('an ISO date with no time is not a proposed time', () => {
  assert.equal(when('2027-01-04'), '');
  assert.equal(when('see you on 2027-01-04.'), '');
});

test('a word-separated range is read from its start, sharing the meridiem', () => {
  assert.equal(when('3pm to 4pm on January 4'), '2027-01-04T15:00');
  assert.equal(when('January 4 from 3:00 to 4:00 pm'), '2027-01-04T15:00');
  assert.equal(when('January 4 from 3pm to 4'), '2027-01-04T15:00');
  assert.equal(when('January 4 from 15:00 to 16:00'), '2027-01-04T15:00');
  assert.equal(when('January 4 from 3:00 to 4:00 pm at our office'), '2027-01-04T15:00');
});

test('a date and time on opposite sides of a sentence break are not one appointment', () => {
  assert.equal(when('2027-01-04. At 15:00 our office closes.'), '');
  assert.equal(when('3pm. On January 4 our office reopens.'), '');
  for (const text of ['2027-01-04. At 15:00 our office closes.', '3pm. On January 4 our office reopens.']) {
    const r = inviteEvidence({
      subject: 'Interview',
      text,
      from: 'hr@acme.example',
      hasCalendar: true,
      date: REF,
    });
    assert.equal(r.when, '', text);
  }
});

test('a date whose own dot ends a day or month word still reads with its time', () => {
  assert.equal(when('4. January 2027 at 15:00'), '2027-01-04T15:00');
  assert.equal(when('04.01.2027. Time: 15:00'), '2027-01-04T15:00');
  assert.equal(when('4 January 2027. Time: 3pm'), '2027-01-04T15:00');
  assert.equal(when('4 Jan. Monday 15:00'), '2027-01-04T15:00');
  const r = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview is confirmed\nDate: 4. January 2027 at 15:00',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(r.invite, true);
  assert.equal(r.score, 5);
  assert.equal(r.when, '2027-01-04T15:00');
});

test('a range end does not consume the start of another appointment', () => {
  assert.equal(when('Your interview dates: 1 October at 10:00 - 4 January at 15:00'), '2027-01-04T15:00');
  assert.equal(when('January 4 from 3pm to 4'), '2027-01-04T15:00');
  const r = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview dates: 1 October at 10:00 - 4 January at 15:00',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(r.invite, true);
  assert.equal(r.when, '2027-01-04T15:00');
});
