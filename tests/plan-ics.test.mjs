// tests/plan-ics.test.mjs — plan-ics.mjs writes an interview prep plan's time
// blocks as an .ics that ics-interview.mjs (and any calendar) reads back.
//
// Run:  node --test tests/plan-ics.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildCalendar, escapeText, parseWall, planEvents } from '../plan-ics.mjs';
import { parseIcs } from '../ics-interview.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'plan-ics.mjs');

const PLAN = {
  company: 'Northwind Grocers',
  role: 'Data Analyst',
  interview: { start: '2026-12-03T14:00', minutes: 60 },
  blocks: [
    { start: '2026-12-02T09:00', minutes: 90, title: 'Lock your narrative', notes: 'Timeline; why Northwind, in one line' },
    { start: '2026-12-02T11:00', minutes: 60, title: 'SQL window functions' },
  ],
};

function run(args, input) {
  const env = { ...process.env, CAREER_OPS_ROOT: mkdtempSync(join(tmpdir(), 'plan-ics-root-')) };
  try {
    return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf-8', env, input, timeout: 60_000 });
  } finally {
    rmSync(env.CAREER_OPS_ROOT, { recursive: true, force: true });
  }
}

test('blocks and the interview become events in UTC, in the plan zone', () => {
  const { events, warnings } = planEvents(PLAN, 'Europe/Lisbon');
  assert.deepEqual(warnings, []);
  assert.equal(events.length, 3);
  // Lisbon is UTC+0 in December; New York is UTC-5.
  assert.equal(new Date(events[0].startMs).toISOString(), '2026-12-02T09:00:00.000Z');
  assert.equal(new Date(planEvents(PLAN, 'America/New_York').events[0].startMs).toISOString(), '2026-12-02T14:00:00.000Z');
  assert.equal(events[0].endMs - events[0].startMs, 90 * 60000);
  assert.equal(events[2].summary, 'Interview: Northwind Grocers — Data Analyst');
});

test('UIDs are stable per company, role and block number', () => {
  const a = planEvents(PLAN, 'UTC').events.map((e) => e.uid);
  const moved = { ...PLAN, blocks: PLAN.blocks.map((b) => ({ ...b, start: b.start.replace('T09', 'T08').replace('T11', 'T10') })) };
  assert.deepEqual(planEvents(moved, 'UTC').events.map((e) => e.uid), a);
  assert.match(a[0], /^plan-northwind-grocers-data-analyst-[0-9a-f]{10}-1@career-ops$/);
  assert.match(a[2], /^interview-northwind-grocers-data-analyst-[0-9a-f]{10}@career-ops$/);
  // Different pairs that slug the same keep different UIDs.
  const one = planEvents({ company: 'A-B', role: 'C', blocks: [PLAN.blocks[0]] }, 'UTC').events[0].uid;
  const two = planEvents({ company: 'A', role: 'B-C', blocks: [PLAN.blocks[0]] }, 'UTC').events[0].uid;
  assert.notEqual(one, two);
});

test('the calendar reads back through ics-interview.mjs', () => {
  const text = buildCalendar(planEvents(PLAN, 'Europe/Lisbon').events, { now: Date.UTC(2026, 11, 1) });
  assert.ok(text.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'));
  assert.ok(text.endsWith('END:VCALENDAR\r\n'));
  assert.equal(text.split('BEGIN:VEVENT').length - 1, 3);
  assert.match(text, /DTSTAMP:20261201T000000Z/);
  const { event } = parseIcs(text, { displayZone: 'Europe/Lisbon' });
  assert.equal(event.summary, 'Prep: Lock your narrative (Northwind Grocers)');
  assert.equal(event.durationMinutes, 90);
  assert.equal(event.display.start.time, '09:00');
});

test('text is escaped and long lines are folded at 75 octets without splitting a character', () => {
  assert.equal(escapeText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
  // Folding is contacts.mjs's foldLine(), shared with the vCard export.
  const notes = `${'é'.repeat(60)} ${'项'.repeat(40)}`;
  const text = buildCalendar(planEvents({ ...PLAN, blocks: [{ ...PLAN.blocks[0], notes }] }, 'UTC').events, { now: 0 });
  const lines = text.split('\r\n');
  for (const line of lines) assert.ok(Buffer.byteLength(line, 'utf8') <= 75, line);
  assert.ok(lines.some((line) => line.startsWith(' ')), 'the long DESCRIPTION was not folded');
  assert.ok(text.replace(/\r\n /g, '').includes(`\r\nDESCRIPTION:${notes}\r\n`));
});

test('impossible times, bad lengths and missing fields are all reported', () => {
  assert.equal(parseWall('2026-02-31T09:00'), null);
  assert.equal(parseWall('2026-12-02 09:00'), null);
  assert.deepEqual(parseWall('2026-12-02T09:05'), { y: 2026, mo: 12, d: 2, h: 9, mi: 5, s: 0 });
  assert.throws(
    () => planEvents({ company: 'A', blocks: [{ start: '2026-02-31T09:00', minutes: 0, title: '' }] }, 'UTC'),
    (err) => ['"role" is missing', '"start" must be a real', '"minutes" must be a whole number', '"title" is missing']
      .every((part) => err.message.includes(part)),
  );
});

test('a time the clocks skip is reported, not moved an hour later', () => {
  // New York skips 02:00-03:00 on 2027-03-14; Lord Howe skips 02:00-02:30 on 2026-10-04.
  const at = (start, zone, where = 'blocks') => () => planEvents(where === 'blocks'
    ? { company: 'A', role: 'B', blocks: [{ start, minutes: 30, title: 'T' }] }
    : { company: 'A', role: 'B', blocks: [{ start: '2027-03-13T09:00', minutes: 30, title: 'T' }], interview: { start, minutes: 60 } }, zone);
  assert.throws(at('2027-03-14T02:30', 'America/New_York'), /block 1: "2027-03-14T02:30" does not exist in America\/New_York/);
  assert.throws(at('2027-03-14T02:00', 'America/New_York', 'interview'), /interview: "2027-03-14T02:00" does not exist/);
  assert.throws(at('2026-10-04T02:15', 'Australia/Lord_Howe'), /does not exist in Australia\/Lord_Howe/);
  assert.equal(new Date(planEvents({ company: 'A', role: 'B', blocks: [{ start: '2026-10-04T02:30', minutes: 30, title: 'T' }] }, 'Australia/Lord_Howe').events[0].startMs).toISOString(), '2026-10-03T15:30:00.000Z');
  // Either side of the gap, midnight, and a repeated hour (its first occurrence) are fine.
  for (const start of ['2027-03-14T01:59', '2027-03-14T03:00', '2027-03-14T00:00', '2027-11-07T01:30']) {
    assert.doesNotThrow(at(start, 'America/New_York'), start);
  }
  assert.equal(new Date(planEvents({ company: 'A', role: 'B', blocks: [{ start: '2027-11-07T01:30', minutes: 30, title: 'T' }] }, 'America/New_York').events[0].startMs).toISOString(), '2027-11-07T05:30:00.000Z');
});

test('a time the clocks repeat is read as its first occurrence, with a warning', () => {
  const plan = { company: 'A', role: 'B', blocks: [{ start: '2027-11-06T09:00', minutes: 30, title: 'T' }], interview: { start: '2027-11-07T01:30', minutes: 60 } };
  const { events, warnings } = planEvents(plan, 'America/New_York');
  assert.equal(new Date(events.at(-1).startMs).toISOString(), '2027-11-07T05:30:00.000Z');
  assert.deepEqual(warnings, ['interview: "2027-11-07T01:30" happens twice in America/New_York (the clocks go back); it is read as the first one']);
  // Lord Howe goes back 30 minutes: 01:30-01:59 repeat, 02:00 does not.
  const at = (start) => planEvents({ company: 'A', role: 'B', blocks: [{ start, minutes: 30, title: 'T' }] }, 'Australia/Lord_Howe').warnings;
  assert.equal(at('2027-04-04T01:45').length, 1);
  assert.deepEqual(at('2027-04-04T02:00'), []);
  assert.deepEqual(at('2027-04-04T01:29'), []);
  assert.deepEqual(planEvents(PLAN, 'America/New_York').warnings, []);
});

test('overlapping blocks and a block running into the interview are warned about', () => {
  const plan = {
    ...PLAN,
    blocks: [...PLAN.blocks, { start: '2026-12-02T11:30', minutes: 30, title: 'Overlap' }, { start: '2026-12-03T13:30', minutes: 60, title: 'Too late' }],
  };
  const { warnings } = planEvents(plan, 'UTC');
  assert.ok(warnings.some((w) => w.includes('overlap')), warnings.join('\n'));
  // A long block overlaps a later one even when a short block sits between them.
  const nested = planEvents({ company: 'A', role: 'B', blocks: [
    { start: '2026-12-02T09:00', minutes: 180, title: 'Long' },
    { start: '2026-12-02T09:30', minutes: 30, title: 'Short' },
    { start: '2026-12-02T10:30', minutes: 30, title: 'Later' },
    { start: '2026-12-02T12:00', minutes: 30, title: 'Touching' },
  ] }, 'UTC').warnings;
  assert.ok(nested.some((w) => w.includes('"Prep: Long (A)" and "Prep: Later (A)" overlap')), nested.join('\n'));
  assert.ok(!nested.some((w) => w.includes('Touching')), nested.join('\n'));
  assert.ok(warnings.some((w) => w.includes('"Prep: Too late (Northwind Grocers)" ends after the interview starts')), warnings.join('\n'));
});

test('the CLI writes --out, reads stdin, and fails on a bad plan', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-ics-'));
  try {
    const planPath = join(dir, 'plan.json');
    const out = join(dir, 'plan.ics');
    writeFileSync(planPath, JSON.stringify(PLAN));
    const done = run([planPath, '--out', out, '--tz', 'Europe/Lisbon']);
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stderr, /Wrote 3 event\(s\)/);
    assert.match(readFileSync(out, 'utf-8'), /DTSTART:20261202T090000Z/);

    const piped = run(['-', '--tz=UTC'], JSON.stringify(PLAN));
    assert.equal(piped.status, 0, piped.stderr);
    assert.match(piped.stdout, /^BEGIN:VCALENDAR/);

    const bad = run(['-'], JSON.stringify({ company: 'A', role: 'B', blocks: [] }));
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /"blocks" must be a non-empty list/);
    assert.equal(run([]).status, 2);
    assert.equal(run([planPath, '--bogus']).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a relative --out lands in the data root, not the working directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'plan-ics-dataroot-'));
  try {
    // interview-prep/ does not exist yet: it is created.
    const done = spawnSync(process.execPath, [SCRIPT, '-', '--tz=UTC', '--out', 'interview-prep/plan.ics'], {
      encoding: 'utf-8', input: JSON.stringify(PLAN), cwd: tmpdir(), timeout: 60_000,
      env: { ...process.env, CAREER_OPS_ROOT: root },
    });
    assert.equal(done.status, 0, done.stderr);
    assert.match(readFileSync(join(root, 'interview-prep', 'plan.ics'), 'utf-8'), /^BEGIN:VCALENDAR/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an --out that cannot be written stops with a message, not a stack trace', () => {
  const root = mkdtempSync(join(tmpdir(), 'plan-ics-unwritable-'));
  try {
    writeFileSync(join(root, 'interview-prep'), 'a file where the folder should be');
    const done = spawnSync(process.execPath, [SCRIPT, '-', '--tz=UTC', '--out', 'interview-prep/plan.ics'], {
      encoding: 'utf-8', input: JSON.stringify(PLAN), timeout: 60_000,
      env: { ...process.env, CAREER_OPS_ROOT: root },
    });
    assert.equal(done.status, 1);
    assert.match(done.stderr, /plan-ics: cannot write .*plan\.ics \((?:EEXIST|ENOTDIR)\)/);
    assert.doesNotMatch(done.stderr, /\n\s+at /);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
