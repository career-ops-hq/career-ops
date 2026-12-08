// panelist-roles.mjs: names with particles, abbreviated titles, bracketed titles
// and calendar attendee entries that are not people. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePanel, extractPanelists, loadTable, trimTitle } from '../panelist-roles.mjs';

const table = loadTable();
const pairs = (text) => extractPanelists(text, table).map((p) => [p.name, p.title]);

test('two particles in a row stay part of the name', () => {
  assert.deepEqual(pairs('Ana María de la Cruz - Engineering Manager'), [['Ana María de la Cruz', 'Engineering Manager']]);
  assert.deepEqual(pairs('Pieter van der Berg - Hiring Manager'), [['Pieter van der Berg', 'Hiring Manager']]);
  assert.deepEqual(pairs('Rui dos Santos, Staff Engineer'), [['Rui dos Santos', 'Staff Engineer']]);
});

test('a period after a leading title abbreviation does not end the title', () => {
  assert.deepEqual(pairs('Wei Chen - Sr. Recruiter'), [['Wei Chen', 'Sr. Recruiter']]);
  assert.equal(trimTitle('Asst. Director of Data. Please join at 3pm'), 'Asst. Director of Data');
  // a period after the last word of a title still ends it
  assert.deepEqual(pairs('Jane Doe - VP. Please join us at 3pm'), [['Jane Doe', 'VP']]);
  assert.deepEqual(pairs('Jane Doe - Sr. Recruiter. Please join'), [['Jane Doe', 'Sr. Recruiter']]);
});

test('a period after a completed abbreviated title ends the sentence', () => {
  assert.equal(trimTitle('Account Exec. Please contact the recruiter for directions.'), 'Account Exec');
  assert.equal(trimTitle('Sr. Recruiter'), 'Sr. Recruiter');
});

test('a particle surname from a calendar attendee merges with the text mention', () => {
  const ics = `BEGIN:VCALENDAR
BEGIN:VEVENT
SUMMARY:Interview loop
DESCRIPTION:Panel: Pieter van der Berg - Engineering Manager
ATTENDEE;CN="van der Berg, Pieter":mailto:pvdb@example.test
END:VEVENT
END:VCALENDAR`;
  const r = analyzePanel(ics, table);
  assert.deepEqual(r.panelists.map((p) => p.name), ['Pieter van der Berg']);
  assert.equal(r.roles.find((x) => x.role === 'unknown'), undefined);
});

test('Name (Title) is read when the bracket holds a title word', () => {
  assert.deepEqual(pairs('Panel: Maria Rossi (Hiring Manager), Tom Lee (Data Privacy Officer)'), [
    ['Maria Rossi', 'Hiring Manager'],
    ['Tom Lee', 'Data Privacy Officer'],
  ]);
  assert.deepEqual(pairs('Hello Tom Lee (Data Privacy Officer) and Kim Park (Recruiter)'), [
    ['Tom Lee', 'Data Privacy Officer'],
    ['Kim Park', 'Recruiter'],
  ]);
  // pronouns and tool names are not titles
  assert.deepEqual(pairs('Maria Rossi (she/her), Tom Lee (Zoom host)'), []);
});

const ICS = `BEGIN:VCALENDAR
BEGIN:VEVENT
SUMMARY:Interview
DESCRIPTION:Meeting with Jane Doe - Senior Recruiter
ORGANIZER;CN="Doe, Jane":mailto:jane@example.test
ATTENDEE;CUTYPE=RESOURCE;CN="Boardroom Three":mailto:room@example.test
ATTENDEE;CUTYPE=GROUP;CN="Hiring Panel Group":mailto:group@example.test
ATTENDEE;CN=Tom Lee;ROLE=NON-PARTICIPANT:mailto:t@example.test
ATTENDEE;CN=Kim Park;ROLE=REQ-PARTICIPANT:mailto:k@example.test
ATTENDEE;CN="Rivera, Jordan PhD":mailto:j@example.test
END:VEVENT
END:VCALENDAR`;

test('calendar entries: last-first names merge, rooms/groups/non-participants are skipped', () => {
  const names = analyzePanel(ICS, table).panelists.map((p) => p.name);
  assert.deepEqual(names, ['Jane Doe', 'Kim Park', 'Rivera, Jordan PhD']);
});

test('a leading space in a parenthesized title does not drop the panelist', () => {
  assert.equal(trimTitle(' Sr. Recruiter'), 'Sr. Recruiter');
  assert.deepEqual(pairs('Panel: Jane Doe ( Sr. Recruiter)'), [['Jane Doe', 'Sr. Recruiter']]);
});
