import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findMeetingUrl } from '../ics-interview.mjs';

const meet = 'https://meet.google.com/abc-defg-hij';

for (const other of [
  'https://jobs.example.org/guides/zoom.us',
  'https://jobs.example.org/?service=zoom.us',
  'https://zoom.us.example.org/j/123',
  'https://notzoom.us/j/123',
  'https://zoom.us:invalid/j/123',
]) {
  test(`prefer the meeting link over ${other}`, () => {
    assert.equal(findMeetingUrl(other, `Join: ${meet}`), meet);
  });
}

test('keep the first meeting link intact, including subdomain, port and query', () => {
  const zoom = 'https://Team.Zoom.us:443/j/123?pwd=AbC';
  assert.equal(findMeetingUrl('https://jobs.example.org', zoom, meet), zoom);
});

test('recognize a fully qualified meeting host with a trailing dot', () => {
  const zoom = 'https://zoom.us./j/123';
  assert.equal(findMeetingUrl('https://jobs.example.org', zoom), zoom);
});

test('fall back to the first URL if no meeting host matches', () => {
  const first = 'https://jobs.example.org/interview';
  assert.equal(findMeetingUrl(first, 'https://example.org/contact'), first);
});
