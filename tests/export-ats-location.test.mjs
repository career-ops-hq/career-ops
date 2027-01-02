import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadYaml } from '../lib/yaml-document.mjs';
import { formatAtsText, normalizeProfile, parseCvMarkdown } from '../scripts/export-ats-text.mjs';

const profile = loadYaml(`
location:
  city: Vancouver
  timezone: America/Vancouver
  visa_status: No sponsorship needed
`);

test('ATS uses the CV contact location when the profile has location settings', () => {
  const cv = parseCvMarkdown('**Location:** Vancouver, BC');
  const personal = formatAtsText(normalizeProfile(profile, cv), { section: 'personal' });
  assert.equal(personal, '--- PERSONAL INFORMATION ---\nLocation: Vancouver, BC');
});

test('location settings alone do not create a personal information section', () => {
  assert.equal(formatAtsText(profile), '');
});

test('ATS prefers candidate location, then a top-level location string, over the CV', () => {
  const cv = { location: 'Vancouver, BC' };
  const raw = { candidate: { location: 'Toronto, ON' }, location: 'Ottawa, ON' };
  assert.equal(normalizeProfile(raw, cv).location, 'Toronto, ON');
  raw.candidate.location = '  ';
  assert.equal(normalizeProfile(raw, cv).location, 'Ottawa, ON');
});
