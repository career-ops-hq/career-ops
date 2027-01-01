import test from 'node:test';
import assert from 'node:assert/strict';
import { writingProfileMessages } from '../generate-cover-letter.mjs';

const profile = { enough_samples: true };

test('an older writing-profile module without newerProfile does not throw', () => {
  const mod = { loadProfile: () => null, staleProfile: () => false };
  assert.deepEqual(writingProfileMessages(mod, 'x'), []);
});

test('an older module without staleProfile still returns profile notes', () => {
  const mod = { loadProfile: () => profile, profileNotes: () => ['note'] };
  assert.deepEqual(writingProfileMessages(mod, 'x'), ['note']);
});

test('stale and newer profiles give their own advice', () => {
  assert.match(writingProfileMessages({ loadProfile: () => null, staleProfile: () => true }, 'x')[0], /rebuild it/);
  assert.match(writingProfileMessages({ loadProfile: () => null, staleProfile: () => false, newerProfile: () => true }, 'x')[0], /newer career-ops/);
});
