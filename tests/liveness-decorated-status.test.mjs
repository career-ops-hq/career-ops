// tests/liveness-decorated-status.test.mjs — a Status cell that carries bold or
// a date is still the same state.
//
// `stripStatusDecoration` exists because rows carry "**Evaluated** 2026-12-01"
// and "Applied (2026-12-01)"; closing-soon and close-stale strip it. The
// liveness sweep compared the raw cell, so every decorated row was skipped:
// never checked for closure, and never discarded when its posting had closed.
//
// Run: node --test tests/liveness-decorated-status.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trackerLivenessTargets, planExpiredDiscards } from '../liveness-core.mjs';

const HEADER = [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
  '|---|---|---|---|---|---|---|---|---|---|',
];

const tracker = (...rows) => [...HEADER, ...rows].join('\n');
const row = (num, status, url) => `| ${num} | 2026-12-01 | Acme ${num} | Engineer | 4/5 | ${status} | - | - | | ${url} |`;

test('a decorated status is targeted and discarded like the plain one', () => {
  const text = tracker(
    row(1, 'Evaluated', 'https://jobs.example.com/1'),
    row(2, '**Evaluated** 2026-12-01', 'https://jobs.example.com/2'),
    row(3, 'Evaluated (2026-12-01)', 'https://jobs.example.com/3'),
    row(4, '**Applied** 2026-12-01', 'https://jobs.example.com/4'),
  );
  const { targets } = trackerLivenessTargets(text);
  assert.deepEqual(targets.map(t => t.num), [1, 2, 3, 4]);
  // The status it reports is the state, without the decoration.
  assert.equal(targets[1].status, 'Evaluated');
  assert.equal(targets[3].status, 'Applied');

  // Discards are Evaluated rows only (DEFAULT_DISCARD_STATUSES); the Applied row
  // is a sweep target, not a discard.
  const expired = [1, 2, 3, 4].map(n => `https://jobs.example.com/${n}`);
  assert.deepEqual(planExpiredDiscards(text, expired).map(r => r.num), [1, 2, 3]);
});

test('a decorated terminal status is still not a sweep target', () => {
  const text = tracker(
    row(1, '**Discarded** 2026-12-01', 'https://jobs.example.com/1'),
    row(2, 'Hired (2026-12-01)', 'https://jobs.example.com/2'),
  );
  assert.deepEqual(trackerLivenessTargets(text).targets, []);
  assert.deepEqual(planExpiredDiscards(text, ['https://jobs.example.com/1', 'https://jobs.example.com/2']), []);
});

test('a decorated row with no URL still lands in noUrl', () => {
  const text = tracker('| 1 | 2026-12-01 | Acme | Engineer | 4/5 | **Evaluated** 2026-12-01 | - | - | | |');
  const { targets, noUrl } = trackerLivenessTargets(text);
  assert.deepEqual(targets, []);
  assert.deepEqual(noUrl, [1]);
});
