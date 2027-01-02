// Workable's widget API carries the posting's work model as the boolean
// `telecommuting`, and the public XML feed as <remote>true</remote>. The
// provider only used the flag to append "Remote" to the location string, so
// workplaceType was never set and a workplace_filter reading it missed every
// remote Workable posting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWorkableWidget, feedRowToWidgetRow } from '../../providers/workable.mjs';

test('parseWorkableWidget maps telecommuting: true to workplaceType remote', () => {
  const jobs = parseWorkableWidget({
    jobs: [
      { title: 'Staff Engineer', shortlink: 'https://apply.workable.com/j/A1', city: 'Ghent', country: 'Belgium', telecommuting: true },
      { title: 'Desk Analyst', shortlink: 'https://apply.workable.com/j/A2', city: 'Ghent', country: 'Belgium', telecommuting: false },
      { title: 'Office Lead', shortlink: 'https://apply.workable.com/j/A3', city: 'Ghent', country: 'Belgium' },
    ],
  }, 'Acme');
  const byTitle = Object.fromEntries(jobs.map((j) => [j.title, j]));
  assert.equal(byTitle['Staff Engineer'].workplaceType, 'remote');
  assert.equal(byTitle['Staff Engineer'].location, 'Ghent, Belgium · Remote');
  assert.equal('workplaceType' in byTitle['Desk Analyst'], false);
  assert.equal('workplaceType' in byTitle['Office Lead'], false);
});

test('a fanned-out posting is remote when any location row says telecommuting', () => {
  const [job] = parseWorkableWidget({
    jobs: [
      { title: 'Solutions Engineer', shortcode: 'S1', shortlink: 'https://apply.workable.com/j/S1', city: 'Oslo', country: 'Norway', telecommuting: false },
      { title: 'Solutions Engineer', shortcode: 'S1', shortlink: 'https://apply.workable.com/j/S1', city: 'Berlin', country: 'Germany', telecommuting: true },
    ],
  }, 'Acme');
  assert.equal(job.location, 'Oslo, Norway · Berlin, Germany · Remote');
  assert.equal(job.workplaceType, 'remote');
});

test('the XML feed <remote> flag reaches workplaceType through feedRowToWidgetRow', () => {
  const row = feedRowToWidgetRow('<job><title>Backend Engineer</title><url>https://apply.workable.com/j/F1</url><city>Lisbon</city><country>PT</country><remote>true</remote><date>2026-12-01</date></job>');
  const [job] = parseWorkableWidget({ jobs: [row] }, 'Acme');
  assert.equal(job.location, 'Lisbon, Portugal · Remote');
  assert.equal(job.workplaceType, 'remote');
});
