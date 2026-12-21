import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The --summary labels are padded to a 22-character column. A display zone
// long enough to fill it ("In America/Los_Angeles:" is 23 characters) printed
// its value with no space at all: "In America/Los_Angeles:2027-01-15 09:00 PST".

const script = fileURLToPath(new URL('../ics-interview.mjs', import.meta.url));

function readSummary(zone) {
  const input = [
    'BEGIN:VCALENDAR', 'BEGIN:VEVENT',
    'DTSTART:20270115T170000Z', 'DTEND:20270115T174500Z',
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  return execFileSync(process.execPath, [script, '--summary', '--tz', zone], {
    input, encoding: 'utf8',
  });
}

for (const [zone, expected] of [
  ['America/Los_Angeles', '2027-01-15 09:00 PST - 09:45'],
  ['Australia/Melbourne', '2027-01-16 04:00 GMT+11 - 04:45'],
  ['America/Argentina/Buenos_Aires', '2027-01-15 14:00 GMT-3 - 14:45'],
]) {
  test(`a long display zone (${zone}) keeps a space between label and value`, () => {
    const summary = readSummary(zone);
    const label = `In ${zone}:`;
    assert.ok(label.length >= 22, 'the label fills the padded column');
    assert.ok(summary.includes(`  ${label} ${expected}\n`), summary);
  });
}

test('a short display zone keeps the value aligned with the other labels', () => {
  const summary = readSummary('America/Chicago');
  const valueColumn = (prefix) => {
    const row = summary.split('\n').find((l) => l.startsWith(`  ${prefix}`));
    assert.ok(row, `no "${prefix}" row in:\n${summary}`);
    return row.length - row.slice(2 + prefix.length).trimStart().length;
  };
  assert.equal(valueColumn('In America/Chicago:'), valueColumn('Length:'));
  assert.equal(valueColumn('Length:'), 24);
});
