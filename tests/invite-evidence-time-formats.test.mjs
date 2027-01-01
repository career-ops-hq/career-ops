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

test('an ISO date range followed by a time reads the later date', () => {
  assert.equal(when('2027-01-04 to 2027-01-05 at 10am'), '2027-01-05T10:00');
  assert.equal(when('2027-01-04 - 2027-01-05 15:00'), '2027-01-05T15:00');
  assert.equal(when('2027-01-04 to 2027-01-05'), '', 'a date range without a time is not a time');
  assert.equal(when('2027-01-04T15:00:00Z'), '2027-01-04T15:00');
  assert.equal(when('2027-01-04T15:00-05:00'), '2027-01-04T15:00');
  const r = inviteEvidence({
    subject: 'Interview invitation',
    text: 'Your interview window is 2027-01-04 to 2027-01-05 at 10am',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(r.invite, true);
  assert.equal(r.when, '2027-01-05T10:00');
});

test('version, price and duration text after a date is not a time', () => {
  for (const text of [
    'Updated 2027-01-04 (v2.10)',
    'Updated 2027-01-04 cost is $12.50',
    'Deadline 2027-01-04 score 9.50',
    'Deadline 2027-01-04 for 10h',
    'Release 2027-01-04, 2.30 patch',
  ]) assert.equal(when(text), '', text);
  const r = inviteEvidence({
    subject: 'Interview invitation',
    text: 'Please schedule your interview for 2027-01-04 (v2.10)',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(r.when, '');
});

test('version, price and duration text before "on <date>" is not a time', () => {
  for (const text of [
    'We offer 12.50 on January 4',
    'Version 2.10 on January 4',
    '10h on January 4',
  ]) assert.equal(when(text), '', text);
});

test('a time before an abbreviated month ending in a dot is read', () => {
  assert.equal(when('3pm on Jan. 4'), '2027-01-04T15:00');
  assert.equal(when('1:00pm to 2:00pm on Jan. 4, 2027'), '2027-01-04T13:00');
  assert.equal(when('Please reply by Jan. 4. 9am on Jan 5 works'), '2027-01-05T09:00');
  assert.equal(when('Call at 3pm. On Jan. 4 we decide'), '');
});

test('a day followed by another digit is not a day', () => {
  assert.equal(when('3pm on January 100'), '');
  assert.equal(when('3pm on January 10'), '2027-01-10T15:00');
  const r = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview is confirmed for 3pm on January 100.',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(r.when, '');
});

test('the time-first pattern stays fast on a long whitespace run', () => {
  for (const n of [800, 1600]) {
    const started = performance.now();
    parseProposedTime(`Interview 3${' '.repeat(n)}to 4${' '.repeat(n)}x`, REF);
    const ms = performance.now() - started;
    assert.ok(ms < 1000, `n=${n} took ${ms.toFixed(0)}ms`);
  }
});

test('a dotted clock with a meridiem keeps its hour and minutes', () => {
  assert.equal(when('9.00am on January 4'), '2027-01-04T09:00', 'the minutes do not start the match');
  assert.equal(when('3.15pm on January 4'), '2027-01-04T15:15');
  assert.equal(when('3.00pm on January 4'), '2027-01-04T15:00');
  assert.equal(when('2027-01-04 at 3.00pm'), '2027-01-04T15:00');
  assert.equal(when('2027-01-04 at 9.15am'), '2027-01-04T09:15');
  assert.equal(when('3.15 on January 4'), '', 'a dot without a meridiem is a decimal');
  assert.equal(when('2027-01-04 at 9.00'), '', 'a dot without a meridiem is a decimal');
  assert.equal(when('3.00 to 4.00pm on January 4'), '2027-01-04T15:00', 'a dotted range shares its meridiem');
  assert.equal(when('2027-01-04 at 3.00 to 4.00pm'), '2027-01-04T15:00', 'an ISO dotted range shares its meridiem');
  assert.equal(when('3.00 to 4.00 on January 4'), '', 'a dotted range with no meridiem is decimal text');
  assert.equal(when('2027-01-04 at 3.00 to 4.00'), '', 'an ISO dotted range with no meridiem is decimal text');
  const r = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview is confirmed for 9.00am on January 4.',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(r.invite, true);
  assert.equal(r.when, '2027-01-04T09:00');
});

test('a cancelled interview does not report its old time', () => {
  const link = 'https://calendly.com/acme/new';
  const cancelled = 'Your interview on 2027-01-04 at 15:00 has been cancelled. Please book a new time here: ' + link;
  const r = inviteEvidence({ subject: 'Interview', text: cancelled, from: 'hr@acme.example', date: REF });
  assert.equal(r.invite, true);
  assert.equal(r.when, '', 'no live time is offered');
  assert.equal(r.bookingLink, link, 'the live booking link stays');
  const moved = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview on 2027-01-04 at 15:00 has been cancelled. The new time is 2027-01-05 at 10:00.',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(moved.invite, true);
  assert.equal(moved.when, '2027-01-05T10:00');
  const calledOff = inviteEvidence({
    subject: 'Update',
    text: 'Your interview on 2027-01-04 at 15:00 has been cancelled.',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(calledOff.calledOff, true);
  assert.equal(calledOff.when, '');
});

test('an abbreviated-month replacement time after a cancellation is read', () => {
  const moved = inviteEvidence({
    subject: 'Update',
    text: 'Your interview has been cancelled. I am confirming your interview for 5 Jan. 2027 at 10:00.',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(moved.invite, true);
  assert.equal(moved.when, '2027-01-05T10:00', 'the replacement date keeps its abbreviated month');
  const calledOff = inviteEvidence({
    subject: 'Update',
    text: 'Your interview on 5 Jan. 2027 at 10:00 has been cancelled.',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(calledOff.invite, false);
  assert.equal(calledOff.calledOff, true);
  assert.equal(calledOff.when, '', 'the cancelled time is not offered again');
});

test('a sentence-opening "At" after an abbreviated month keeps its sentence break', () => {
  const r = inviteEvidence({
    subject: 'Interview',
    text: 'We have to cancel your interview on 5 Jan. At the new interview on January 6 at 10:00 we will discuss the role.',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(r.invite, true, 'the replacement invitation counts');
  assert.equal(r.calledOff, false);
  assert.equal(r.when, '2027-01-06T10:00');
  const moved = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview has been cancelled. The new time is 5 Jan. at 10:00.',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(moved.invite, true, 'a lowercase connector still folds the month dot');
  assert.equal(moved.when, '2027-01-05T10:00');
});

test('a time-first clock with seconds keeps its hour and minutes', () => {
  assert.equal(when('10:05:00 AM on January 4'), '2027-01-04T10:05');
  assert.equal(when('10:05 AM on January 4'), '2027-01-04T10:05');
  const r = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview is confirmed for 10:05:00 AM on January 4.',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(r.invite, true);
  assert.equal(r.when, '2027-01-04T10:05');
});

test('time-first seconds outside 00-59 reject the match', () => {
  assert.equal(when('10:05:59 AM on January 4'), '2027-01-04T10:05');
  assert.equal(when('10:05:60 AM on January 4'), '');
  assert.equal(when('10:05:99 AM on January 4'), '');
  const r = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview is confirmed for 10:05:99 AM on January 4.',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(r.when, '', 'an out-of-range seconds field is not ignored');
});

test('a reply-by deadline is not read as the interview time', () => {
  for (const deadline of ['no later than', 'by', 'before', 'until']) {
    assert.equal(when(`Please confirm your interview ${deadline} 5pm on January 2.`), '', deadline);
  }
  const text = 'Please confirm your interview no later than 5pm on January 2. We will meet January 6 at 11:00.';
  assert.equal(when(text), '2027-01-06T11:00', 'a later appointment time still reads');
  const r = inviteEvidence({ subject: 'Interview', text, from: 'hr@acme.example', date: REF });
  assert.equal(r.when, '', 'the January 2 deadline is not the interview time');
  assert.equal(r.invite, false);
  const confirmed = inviteEvidence({
    subject: 'Interview',
    text: 'Please confirm your interview no later than 5pm on January 2. Your interview is January 6 at 11:00.',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(confirmed.invite, true);
  assert.equal(confirmed.when, '2027-01-06T11:00', 'the later appointment time still becomes when');
});

test('a labeled replacement time survives a refusal in the same email', () => {
  const r = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview was cancelled. We cannot invite you to our office. We would like to invite you to another interview.\nYour interview is confirmed\nDate: 5 January 2027 at 10:00',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(r.invite, true);
  assert.equal(r.calledOff, false);
  assert.equal(r.when, '2027-01-05T10:00');
});

test('a calendar fallback reads only live offered text after a cancellation', () => {
  const r = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview was cancelled. We would like to invite you to another interview.\n5 January 2027 at 10:00',
    from: 'hr@acme.example',
    date: REF,
    hasCalendar: true,
  });
  assert.equal(r.invite, true);
  assert.equal(r.calledOff, false);
  assert.equal(r.when, '2027-01-05T10:00');

  const cancelledOnly = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview on 2027-01-04 at 15:00 has been cancelled.',
    from: 'hr@acme.example',
    date: REF,
    hasCalendar: true,
  });
  assert.equal(cancelledOnly.invite, false);
  assert.equal(cancelledOnly.calledOff, true);
  assert.equal(cancelledOnly.when, '', 'a cancelled time is not restored');
});

test('a labeled replacement time after a cancellation is read from live text only', () => {
  const moved = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview was cancelled. We would like to invite you to another interview.\nYour interview is confirmed\nDate: 5 January 2027 at 10:00',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(moved.invite, true);
  assert.equal(moved.when, '2027-01-05T10:00');

  const cancelledOnly = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview on 2027-01-04 at 15:00 has been cancelled.\nYour interview is confirmed\nDate: 5 January 2027 at 10:00',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(cancelledOnly.calledOff, true);
  assert.equal(cancelledOnly.when, '', 'a canceled-only mail does not keep a time');
});

test('maintainer deadline, PM seconds and invalid ISO suffix cases', () => {
  assert.equal(when('Please confirm your interview by 2027-01-02 at 17:00.'), '');
  assert.equal(when('2027-01-04 at 3:05:00 PM'), '2027-01-04T15:05');
  assert.equal(when('2027-01-04T15:00:59Z'), '2027-01-04T15:00');
  assert.equal(when('2027-01-04T15:00+05:00'), '2027-01-04T15:00');
  assert.equal(when('2027-01-04T15:00:99Z'), '');
  assert.equal(when('2027-01-04T15:00+99:99'), '');
});

test('compact ISO offsets with or without a colon are accepted', () => {
  assert.equal(when('2027-01-04T15:00+0500'), '2027-01-04T15:00');
  assert.equal(when('2027-01-04T15:00-0500'), '2027-01-04T15:00');
  assert.equal(when('2027-01-04T15:00+05:00'), '2027-01-04T15:00');
  assert.equal(when('2027-01-04T15:00-05:00'), '2027-01-04T15:00');
  assert.equal(when('2027-01-04T15:00-0530'), '2027-01-04T15:00');
  assert.equal(when('2027-01-04T15:00+0000'), '2027-01-04T15:00');
  const r = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview is confirmed for 2027-01-04T15:00+0500.',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(r.invite, true);
  assert.equal(r.score, 5);
  assert.equal(r.when, '2027-01-04T15:00');
  const neg = inviteEvidence({
    subject: 'Interview',
    text: 'Your interview is confirmed for 2027-01-04T15:00-0500.',
    from: 'hr@acme.example',
    date: REF,
  });
  assert.equal(neg.invite, true);
  assert.equal(neg.when, '2027-01-04T15:00');
});

test('out-of-range compact offsets are still rejected', () => {
  assert.equal(when('2027-01-04T15:00+2500'), '');
  assert.equal(when('2027-01-04T15:00-2500'), '');
  assert.equal(when('2027-01-04T15:00+0575'), '');
  assert.equal(when('2027-01-04T15:00-0599'), '');
});
