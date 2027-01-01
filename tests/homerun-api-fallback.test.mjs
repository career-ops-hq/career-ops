import { test } from 'node:test';
import assert from 'node:assert/strict';
import homerun, { resolveHomerunFeedUrl } from '../providers/homerun.mjs';

test('a non-Homerun api value does not hide a valid homerun careers_url', () => {
  assert.equal(
    resolveHomerunFeedUrl({ api: 'https://api.example.com/jobs', careers_url: 'https://acme.homerun.co' }),
    'https://feed.homerun.co/acme',
  );
  assert.equal(
    resolveHomerunFeedUrl({ api: 'not a url', careers_url: 'https://Acme.homerun.co/' }),
    'https://feed.homerun.co/acme',
  );
});

test('detect falls back to careers_url when api is unrelated', () => {
  assert.deepEqual(
    homerun.detect({ name: 'Acme', api: 'https://api.example.com/jobs', careers_url: 'https://acme.homerun.co' }),
    { url: 'https://feed.homerun.co/acme' },
  );
});

test('a valid Homerun api feed URL still wins, and bad input stays null', () => {
  assert.equal(
    resolveHomerunFeedUrl({ api: 'https://feed.homerun.co/other', careers_url: 'https://acme.homerun.co' }),
    'https://feed.homerun.co/other',
  );
  assert.equal(resolveHomerunFeedUrl({}), null);
  assert.equal(resolveHomerunFeedUrl({ api: 'https://www.homerun.co/jobs' }), null);
  assert.equal(resolveHomerunFeedUrl({ careers_url: 'https://www.homerun.co/jobs' }), null);
});
