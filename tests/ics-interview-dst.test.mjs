import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseIcs, parseIcsDate, wallToInstant, buildRow } from '../ics-interview.mjs';

// RFC 5545 section 3.3.5: first occurrence in an overlap, pre-gap offset
// for a nonexistent time. Both hemispheres and a half-hour transition matter.
for (const [zone, wall, utc] of [
  ['Europe/Paris', '20261025T023000', '2026-10-25T00:30:00.000Z'],
  ['Europe/Paris', '20260329T023000', '2026-03-29T01:30:00.000Z'],
  ['America/New_York', '20261101T013000', '2026-11-01T05:30:00.000Z'],
  ['America/New_York', '20260308T023000', '2026-03-08T07:30:00.000Z'],
  ['Australia/Lord_Howe', '20260405T014500', '2026-04-04T14:45:00.000Z'],
  ['Australia/Lord_Howe', '20261004T021500', '2026-10-03T15:45:00.000Z'],
  ['Europe/Paris', '20261025T033000', '2026-10-25T02:30:00.000Z'],
  ['America/New_York', '20260308T033000', '2026-03-08T07:30:00.000Z'],
  ['Asia/Kolkata', '20261025T023000', '2026-10-24T21:00:00.000Z'],
  ['Pacific/Apia', '20111230T120000', '2011-12-30T22:00:00.000Z'],
]) {
  test(`${zone} ${wall} resolves to ${utc}`, () => {
    const date = parseIcsDate(wall, { TZID: zone });
    assert.equal(new Date(wallToInstant(date, zone)).toISOString(), utc);
  });
}

test('a Paris overlap keeps the first start and the actual 120-minute duration in the row', () => {
  const { event } = parseIcs([
    'BEGIN:VCALENDAR', 'BEGIN:VEVENT',
    'DTSTART;TZID=Europe/Paris:20261025T023000',
    'DTEND;TZID=Europe/Paris:20261025T033000',
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n'), { displayZone: 'UTC' });
  assert.equal(event.start.utc, '2026-10-25T00:30:00Z');
  assert.equal(event.end.utc, '2026-10-25T02:30:00Z');
  assert.equal(event.display.start.time, '00:30');
  assert.equal(event.durationMinutes, 120);
  assert.match(buildRow(event), /120 min/);
});

const script = fileURLToPath(new URL('../ics-interview.mjs', import.meta.url));

function readSummary(start, end, zone) {
  const input = [
    'BEGIN:VCALENDAR', 'BEGIN:VEVENT', `DTSTART:${start}`, `DTEND:${end}`,
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  return execFileSync(process.execPath, [script, '--summary', '--tz', zone], {
    input, encoding: 'utf8',
  });
}

for (const [start, end, expected] of [
  ['20261101T054500Z', '20261101T061500Z', '2026-11-01 01:45 EDT - 01:15 EST'],
  ['20260308T064500Z', '20260308T071500Z', '2026-03-08 01:45 EST - 03:15 EDT'],
  ['20261101T034500Z', '20261101T061500Z', '2026-10-31 23:45 EDT - 2026-11-01 01:15 EST'],
]) {
  test(`summary and tracker row show both zone abbreviations for ${start}`, () => {
    const summary = readSummary(start, end, 'America/New_York');
    const zoneLine = summary.match(/In America\/New_York:[ \t]*([^\n]+)/);
    assert.equal(zoneLine?.[1], expected);
    assert.ok(summary.includes(`| ${expected} |`), 'tracker date/time cell');
  });
}

test('UTC summary includes the end date only when the interview crosses midnight', () => {
  const start = '20261105T230000Z';
  const overnight = readSummary(start, '20261106T010000Z', 'UTC');
  assert.match(overnight, /^ *In UTC: +2026-11-05 23:00 UTC - 2026-11-06 01:00$/m);
  assert.ok(overnight.includes('| 2026-11-05 23:00 - 2026-11-06 01:00 UTC |'));

  const sameDay = readSummary(start, '20261105T234500Z', 'UTC');
  assert.match(sameDay, /^ *In UTC: +2026-11-05 23:00 UTC - 23:45$/m);
  assert.ok(sameDay.includes('| 2026-11-05 23:00-23:45 UTC |'));
});

for (const [label, zone, start, duration, endUtc, endTime, minutes] of [
  ['spring calendar day', 'America/New_York', '20260307T090000', 'P1D', '2026-03-08T13:00:00Z', '09:00', 1380],
  ['fall calendar day', 'America/New_York', '20261031T090000', 'P1D', '2026-11-01T14:00:00Z', '09:00', 1500],
  ['calendar week', 'America/New_York', '20260302T090000', 'P1W', '2026-03-09T13:00:00Z', '09:00', 10020],
  ['half-hour shift', 'Australia/Lord_Howe', '20261003T090000', 'P1D', '2026-10-03T22:00:00Z', '09:00', 1410],
  ['calendar day then elapsed hours', 'America/New_York', '20260307T013000', 'P1DT2H', '2026-03-08T08:30:00Z', '04:30', 1560],
  ['24 elapsed hours', 'America/New_York', '20260307T090000', 'PT24H', '2026-03-08T14:00:00Z', '10:00', 1440],
]) {
  test(`DURATION across a clock change: ${label}`, () => {
    const input = [
      'BEGIN:VCALENDAR', 'BEGIN:VEVENT',
      `DTSTART;TZID=${zone}:${start}`, `DURATION:${duration}`,
      'END:VEVENT', 'END:VCALENDAR',
    ].join('\r\n');
    const { event, warnings } = parseIcs(input, { displayZone: zone });
    assert.deepEqual(warnings, []);
    assert.equal(event.end.utc, endUtc);
    assert.equal(event.display.end.time, endTime);
    assert.equal(event.durationMinutes, minutes);
    assert.ok(buildRow(event).includes(`${minutes} min`));
  });
}

for (const [start, duration] of [
  ['America/New_York:20260307T090000', 'P99979480D'],
  ['America/New_York:20260307T090000', '-P99979480D'],
  // Ends in year 99, which Date.UTC would read as 1999.
  ['UTC:10000101T090000', '-P328719D'],
]) {
  test(`DURATION past the readable years is unreadable, not a crash: ${start} ${duration}`, () => {
    const input = [
      'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'SUMMARY:Interview',
      `DTSTART;TZID=${start}`, `DURATION:${duration}`,
      'END:VEVENT', 'END:VCALENDAR',
    ].join('\r\n');
    const { event, warnings } = parseIcs(input, { displayZone: 'UTC' });
    assert.deepEqual(warnings.map((w) => w.code), ['bad-duration']);
    assert.equal(event.summary, 'Interview');
    assert.equal(event.durationMinutes, null);
  });
}
