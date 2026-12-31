// tests/location-filter-remote-title.test.mjs — some boards give the hiring
// office as the location and say "Remote" only in the title. Such a title can
// satisfy `allow`, never `block`, and only when "remote" is the work mode.
// Switching this off: tests/location-filter-remote-fallback.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildLocationFilter, titleSignalsRemote } from '../scan.mjs';

const filter = buildLocationFilter({
  allow: ['remote', 'united states', 'usa', 'us', 'new york'],
  block: ['india', 'united kingdom', 'london'],
});

test('a remote title admits a posting whose location is only a US city', () => {
  for (const [location, title] of [
    ['Costa Mesa, California', 'Sr. PBM Client Implementation Project Manager - Remote'],
    ['Las Vegas, Nevada', 'Program Manager - Remote'],
    ['St Louis, Missouri', 'Clinical Program Manager (Case Management) - Remote in MO'],
    ['Phoenix, Arizona', 'Project Manager (Remote)'],
    ['Dallas, Texas', 'IT Program Manager, Remote - US'],
  ]) assert.equal(filter(location, undefined, title), true, title);
});

test('a remote title does not admit a blocked location', () => {
  const hyderabad = 'https://x.wd1.myworkdayjobs.com/c/job/Hyderabad-Telangana-India/PM_R1';
  assert.equal(filter('Bengaluru, Karnataka, India', undefined, 'Program Manager - Remote'), false);
  assert.equal(filter('London, United Kingdom', undefined, 'Project Manager - Remote'), false);
  assert.equal(filter('5 Locations', hyderabad, 'Program Manager - Remote'), false);
});

test('a title that does not say remote leaves the location to decide', () => {
  for (const title of ['Senior Project Manager I', 'Project Manager - Non-Remote', undefined, 42, '   ']) {
    assert.equal(filter('Eden Prairie, Minnesota', undefined, title), false, String(title));
  }
  assert.equal(filter('United States', undefined, 'Program Manager'), true);
});

test('"remote" as part of another term or word is not a work mode', () => {
  assert.equal(filter('Redlands, California', undefined, 'Remote Sensing Program Manager'), false);
  assert.equal(filter('Austin, Texas', undefined, 'Remote Monitoring Project Manager'), false);
  assert.equal(titleSignalsRemote('Remote Sensing Analyst'), false);
  assert.equal(titleSignalsRemote('Telremote Engineer'), false);
  assert.equal(titleSignalsRemote('Telremote'), false);
  assert.equal(titleSignalsRemote('Program Manager - Remote'), true);
});

test('a negated "remote" never counts, whatever joins the two words', () => {
  for (const separator of ['-', '–', '—', '‑', '‒', '−', '', ' ', '/']) {
    const title = `Project Manager - Non${separator}Remote`;
    assert.equal(titleSignalsRemote(title), false, title);
  }
  for (const title of ['Project Manager - Not Remote', 'Office Manager (Non-Remote)', 'Program Manager - No Remote']) {
    assert.equal(titleSignalsRemote(title), false, title);
  }
});

test('a word that only starts with "no" is not a negation', () => {
  for (const word of ['Nonprofit', 'Not-for-Profit', 'Nordic', 'Notary']) {
    assert.equal(titleSignalsRemote(`${word} Program Manager - Remote`), true, word);
  }
});
