import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIcs, dateTimeCell, parseDurationMinutes } from '../ics-interview.mjs';

function invite(start, end) {
  const text = [
    'BEGIN:VCALENDAR', 'BEGIN:VEVENT', start, end, 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  return parseIcs(text, { displayZone: 'UTC' });
}

test('rounding the length to minutes does not move the interview into tomorrow', () => {
  const start = 'DTSTART:20261225T233000Z';
  const { event } = invite(start, 'DURATION:PT29M30S');
  const { event: explicit } = invite(start, 'DTEND:20261225T235930Z');
  assert.equal(event.end.utc, '2026-12-25T23:59:30Z');
  assert.equal(dateTimeCell(event), dateTimeCell(explicit));
  assert.equal(event.durationMinutes, 30);
  assert.equal(parseDurationMinutes('PT29M30S'), 30);
  assert.equal(parseDurationMinutes('-PT30S'), -1);
});

test('elapsed seconds follow the calendar day across a spring clock change', () => {
  const { event } = invite('DTSTART;TZID=America/New_York:20260307T090045', 'DURATION:P1DT20S');
  assert.equal(event.end.utc, '2026-03-08T13:01:05Z');
  assert.equal(event.durationMinutes, 1380);
});

for (const start of ['DTSTART:20261225T233000Z', 'DTSTART:20261225T233000']) {
  test(`negative seconds warn before rounding to zero for ${start}`, () => {
    const { event, warnings } = invite(start, 'DURATION:-PT20S');
    assert.equal(event.durationMinutes, null);
    assert.ok(warnings.some((w) => w.code === 'negative-duration'));
  });
}
