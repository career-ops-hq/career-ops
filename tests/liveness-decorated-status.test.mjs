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

// The canonical states, as loadCanonicalStates() shapes them. A hand-edited cell
// can name a second state behind its date; the caller that holds the states
// passes them so the sweep can read it.
const STATES = [
  { id: 'evaluated', label: 'Evaluated', aliases: [] },
  { id: 'applied', label: 'Applied', aliases: [] },
  { id: 'interview', label: 'Interview', aliases: ['Interviewing'] },
  { id: 'rejected', label: 'Rejected', aliases: ['Rejected by employer'] },
  { id: 'discarded', label: 'Discarded', aliases: [] },
];

test('a state named after the date wins over the one in front of it', () => {
  const text = tracker(
    row(1, 'Evaluated 2026-12-01, Rejected', 'https://jobs.example.com/1'),
    row(2, 'Applied 2026-01-02, Interview', 'https://jobs.example.com/2'),
    row(3, 'Evaluated 2026-12-01', 'https://jobs.example.com/3'),
  );
  const urls = [1, 2, 3].map(n => `https://jobs.example.com/${n}`);

  const { targets, superseded } = trackerLivenessTargets(text, { states: STATES });
  assert.deepEqual(targets.map(t => t.num), [3]);
  assert.deepEqual(superseded, [1, 2]);

  // Row 1 is the one that mattered: reading only the state in front of the date
  // planned a discard for a row the tracker already shows as Rejected.
  assert.deepEqual(planExpiredDiscards(text, urls, { states: STATES }).map(r => r.num), [3]);
});

test('text after a date that names no state leaves the row alone', () => {
  const text = tracker(
    row(1, 'Evaluated 2026-12-01 via referral', 'https://jobs.example.com/1'),
    row(2, 'Applied 2026-01-02, waiting on them', 'https://jobs.example.com/2'),
  );
  const { targets, superseded } = trackerLivenessTargets(text, { states: STATES });
  assert.deepEqual(targets.map(t => t.num), [1, 2]);
  assert.deepEqual(superseded, []);
});

test('a decorated row with no URL still lands in noUrl', () => {
  const text = tracker('| 1 | 2026-12-01 | Acme | Engineer | 4/5 | **Evaluated** 2026-12-01 | - | - | | |');
  const { targets, noUrl } = trackerLivenessTargets(text);
  assert.deepEqual(targets, []);
  assert.deepEqual(noUrl, [1]);
});

test('a state behind the date still reads when it carries a date of its own', () => {
  // CodeRabbit on #9679: `, Rejected (2026-12-02)` is Rejected, not an unknown
  // text, so the row is not swept and not planned for discard.
  const text = tracker(
    row(1, 'Evaluated 2026-12-01, Rejected (2026-12-02)', 'https://jobs.example.com/1'),
    row(2, 'Evaluated 2026-12-01, Discarded 2026-12-02', 'https://jobs.example.com/2'),
    row(3, 'Evaluated 2026-12-01 → Discarded 2026-12-05', 'https://jobs.example.com/3'),
    row(4, 'Evaluated 2026-12-01, Rejected 2026-01-10', 'https://jobs.example.com/4'),
  );
  const urls = [1, 2, 3, 4].map(n => `https://jobs.example.com/${n}`);
  const { targets, superseded } = trackerLivenessTargets(text, { states: STATES });
  assert.deepEqual(targets, []);
  assert.deepEqual(superseded, [1, 2, 3, 4]);
  assert.deepEqual(planExpiredDiscards(text, urls, { states: STATES }), []);
});

test('a row whose later state is one the sweep checks is reported, never planned for discard', () => {
  const text = tracker(
    row(1, 'Evaluated 2026-12-01, Applied 2026-12-05', 'https://jobs.example.com/1'),
    row(2, 'Evaluated 2026-12-01, Applied 2026-12-02, Rejected 2026-12-03', 'https://jobs.example.com/2'),
  );
  const urls = [1, 2].map(n => `https://jobs.example.com/${n}`);
  const { targets, superseded } = trackerLivenessTargets(text, { states: STATES });
  assert.deepEqual(targets.map(t => [t.num, t.status]), [[1, 'Applied']]);
  assert.deepEqual(superseded, [2]);
  assert.deepEqual(planExpiredDiscards(text, urls, { states: STATES }), []);
});

test('a later state joined to its date by a dash or colon is not discarded as Evaluated', () => {
  const text = tracker(
    row(1, 'Evaluated 2026-12-01, Applied - 2026-12-02', 'https://jobs.example.com/1'),
    row(2, 'Evaluated 2026-12-01, Applied: 2026-12-02', 'https://jobs.example.com/2'),
  );
  assert.deepEqual(planExpiredDiscards(text, ['https://jobs.example.com/1', 'https://jobs.example.com/2'], { states: STATES }), []);
});
