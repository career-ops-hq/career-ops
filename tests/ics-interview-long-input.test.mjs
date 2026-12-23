import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIcs, findMeetingUrl } from '../ics-interview.mjs';

// A recruiter-sent .ics is untrusted input. A long CN or a long run of dots
// after a URL used to make parseIcs quadratic (personName's /\S+@\S+/ and the
// /[.,;:!?]+$/ trim in findMeetingUrl): 100k characters took several seconds.
const N = 100000;

const calendar = (...eventProps) => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT',
  'UID:long-input-1',
  'SUMMARY:Interview with Example Co',
  'DTSTART:20270105T150000Z',
  'DTEND:20270105T154500Z',
  ...eventProps,
  'END:VEVENT', 'END:VCALENDAR',
].join('\r\n');

// Ten times the input may take ten times as long, not a hundred. A slow runner
// alone does not fail it: the large run must also take over a second. `check`
// asserts the parsed event at both sizes, so a parse that drops or cuts the
// long value cannot pass by skipping the work being timed.
function assertLinear(label, build, check) {
  const time = (n) => {
    const ics = build(n);
    const started = performance.now();
    const out = parseIcs(ics, { displayZone: 'UTC' });
    const ms = performance.now() - started;
    assert.ok(out.event, `${label}: event parsed`);
    check(out.event, n);
    return ms;
  };
  const small = N / 10;
  const smallRun = Math.max(time(small), 1);
  const largeRun = time(N);
  assert.ok(largeRun < 1000 || largeRun / smallRun < 40,
    `${label} scaled superlinearly: ${Math.round(smallRun)} ms for ${small}, ${Math.round(largeRun)} ms for ${N}`);
}

for (const prop of ['ORGANIZER', 'ATTENDEE']) {
  test(`parseIcs: a long ${prop} CN with no '@' parses in linear time`, () => {
    assertLinear(`${prop} CN`, (n) => calendar(`${prop};CN=${'a'.repeat(n)}:mailto:x@example.com`), (event, n) => {
      const name = 'a'.repeat(n);
      if (prop === 'ORGANIZER') assert.equal(event.organizer, name, `${prop} CN kept whole at ${n}`);
      else assert.deepEqual(event.attendees, [name], `${prop} CN kept whole at ${n}`);
    });
  });
}

for (const prop of ['DESCRIPTION', 'LOCATION']) {
  test(`parseIcs: a URL followed by a long run of dots in ${prop} parses in linear time`, () => {
    assertLinear(`${prop} dot run`, (n) => calendar(`${prop}:https://zoom.us/j/1${'.'.repeat(n)}x`), (event, n) => {
      assert.equal(event.meetingUrl, `https://zoom.us/j/1${'.'.repeat(n)}x`, `${prop} URL kept whole at ${n}`);
    });
  });
}

test('personName still drops a CN that is an address and keeps one that is not', () => {
  const { event } = parseIcs(calendar(
    'ORGANIZER;CN=Jane Doe:mailto:jane@example.com',
    'ATTENDEE;CN=sam@example.com:mailto:sam@example.com',
    'ATTENDEE;CN="Lee, Sam (x@y)":mailto:lee@example.com',
    'ATTENDEE;CN=Pat @ Example:mailto:pat@example.com',
  ), { displayZone: 'UTC' });
  assert.equal(event.organizer, 'Jane Doe');
  assert.deepEqual(event.attendees, ['Pat @ Example']);
});

test('findMeetingUrl still trims sentence punctuation after a URL', () => {
  assert.equal(findMeetingUrl('Join at https://zoom.us/j/123?pwd=abc.'), 'https://zoom.us/j/123?pwd=abc');
  assert.equal(findMeetingUrl('Link: https://meet.google.com/abc-defg-hij!?;'), 'https://meet.google.com/abc-defg-hij');
  assert.equal(findMeetingUrl('See https://example.com/a.b,c'), 'https://example.com/a.b,c');
  assert.equal(findMeetingUrl('no link here'), null);
});
