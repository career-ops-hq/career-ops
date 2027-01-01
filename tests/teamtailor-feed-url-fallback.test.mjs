import test from 'node:test';
import assert from 'node:assert/strict';
import teamtailor from '../providers/teamtailor.mjs';

// `api` and `careers_url` are validated independently: one unusable field must
// not hide a valid teamtailor careers_url on the same entry.
test('detect falls back to a valid careers_url when api is not a Teamtailor host', () => {
  assert.deepEqual(
    teamtailor.detect({ api: 'https://api.example.com/jobs', careers_url: 'https://acme.teamtailor.com/jobs' }),
    { url: 'https://acme.teamtailor.com/jobs.rss' },
  );
});

test('detect falls back to a valid careers_url when api is malformed', () => {
  assert.deepEqual(
    teamtailor.detect({ api: 'not a url', careers_url: 'https://acme.teamtailor.com/' }),
    { url: 'https://acme.teamtailor.com/jobs.rss' },
  );
});

test('a valid Teamtailor api still wins over careers_url', () => {
  assert.deepEqual(
    teamtailor.detect({ api: 'https://acme.teamtailor.com/api', careers_url: 'https://other.teamtailor.com/jobs' }),
    { url: 'https://acme.teamtailor.com/jobs.rss' },
  );
});

test('no valid candidate still returns null', () => {
  assert.equal(teamtailor.detect({ api: 'https://api.example.com/jobs', careers_url: 'https://app.teamtailor.com/jobs' }), null);
  assert.equal(teamtailor.detect({ api: 'https://api.example.com/jobs' }), null);
});
