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
  assert.deepEqual(pairs('Wei Chen - Jnr. Software Engineer'), [['Wei Chen', 'Jnr. Software Engineer']]);
  assert.equal(trimTitle('Asst. Director of Data. Please join at 3pm'), 'Asst. Director of Data');
  assert.equal(trimTitle('Jr. Data Engineer. Please join at 3pm'), 'Jr. Data Engineer');
  assert.equal(trimTitle('Jnr. Data Engineer. Please join at 3pm'), 'Jnr. Data Engineer');
  assert.equal(trimTitle('Snr. Recruiter. Please join at 3pm'), 'Snr. Recruiter');
  assert.equal(trimTitle('Jnr. Asst. Engineer'), 'Jnr. Asst. Engineer');
  // a period after the last word of a title still ends it
  assert.deepEqual(pairs('Jane Doe - VP. Please join us at 3pm'), [['Jane Doe', 'VP']]);
  assert.deepEqual(pairs('Jane Doe - Sr. Recruiter. Please join'), [['Jane Doe', 'Sr. Recruiter']]);
  assert.deepEqual(pairs('Jane Doe - Jnr. Engineer. Please join'), [['Jane Doe', 'Jnr. Engineer']]);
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

const ics1 = (desc, cn) => `BEGIN:VCALENDAR
BEGIN:VEVENT
SUMMARY:Interview loop
DESCRIPTION:${desc}
ATTENDEE;CN="${cn}":mailto:x@example.test
END:VEVENT
END:VCALENDAR`;

test('review round 4: dotted credentials, nested brackets, completed abbreviation, do/dos/das', () => {
  // Doe, Jane Ph.D. keeps its original order instead of becoming "Jane Ph.D. Doe"
  const r1 = analyzePanel(ics1('Panel: Jane Doe - Recruiter', 'Doe, Jane Ph.D.'), table);
  assert.ok(!r1.panelists.some((p) => p.name === 'Jane Ph.D. Doe'));
  // a balanced nested bracket is a whole title
  assert.deepEqual(pairs('Panel: Jane Doe (Head of Talent (EMEA))'), [['Jane Doe', 'Head of Talent (EMEA)']]);
  // a bare completed abbreviation ends the title, an opening one does not
  assert.deepEqual(pairs('Jane Doe - Exec. Please contact the recruiter for directions.').map((p) => p[1]), ['Exec']);
  assert.equal(trimTitle('Exec. Director'), 'Exec. Director');
  assert.equal(trimTitle('Sr. Recruiter'), 'Sr. Recruiter');
  // do/dos/das surname particles merge a reversed calendar name
  const r2 = analyzePanel(ics1('Panel: Ana dos Santos Silva - Engineering Manager', 'dos Santos Silva, Ana'), table);
  assert.deepEqual(r2.panelists.map((p) => p.name), ['Ana dos Santos Silva']);
  assert.equal(r2.roles.find((x) => x.role === 'unknown'), undefined);
});

test('review round 5: Exec. opens a longer title, and the bracket scan is bounded', () => {
  assert.equal(trimTitle('Exec. Vice President'), 'Exec. Vice President');
  assert.equal(trimTitle('Sr. Exec. Director'), 'Sr. Exec. Director');
  assert.equal(trimTitle('Exec. Sr. Recruiter'), 'Exec. Sr. Recruiter');
  assert.equal(trimTitle('Exec. Please contact the recruiter for directions.'), 'Exec');
  assert.deepEqual(pairs('Jane Doe - Exec. Vice President').map((p) => p[1]), ['Exec. Vice President']);
  const t0 = Date.now();
  const hostile = 'Jane Doe ('.repeat(10000);
  assert.deepEqual(pairs(hostile), []);
  assert.ok(Date.now() - t0 < 2000, 'hostile bracket line must not scan quadratically');
  assert.deepEqual(pairs('Panel: Jane Doe (Head of Talent (EMEA))'), [['Jane Doe', 'Head of Talent (EMEA)']]);
});
