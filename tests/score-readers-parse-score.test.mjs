// A Score cell can hold a decimal comma (`4,5/5`), fullwidth digits (`４.５/5`)
// or bold (`**4.5/5**`). tracker-parse.mjs's parseScore() reads all three as
// 4.5; these reports must read them the same way (#9272).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeTrackerStats } from '../stats.mjs';

const HEADER = [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
];

function tracker(scores, status, report = () => '—') {
  return [
    ...HEADER,
    ...scores.map((score, i) => `| ${i + 1} | 2026-10-0${i + 1} | Company ${i + 1} | Engineer | ${score} | ${status} | ❌ | ${report(i + 1)} | fixture |`),
    '',
  ].join('\n');
}

test('stats reads a decimal-comma and a fullwidth score as the score', () => {
  const stats = computeTrackerStats(tracker(['４.５/5', '4,5/5', '2.0/5'], 'Applied'));
  assert.equal(stats.avgScore, 3.7);
  assert.equal(stats.avgScoreApplied, 3.7);
  assert.equal(stats.topScore, 4.5);
});

test('stats still leaves a cell with no number unscored', () => {
  const stats = computeTrackerStats(tracker(['N/A', '—', '4.0/5'], 'Applied'));
  assert.equal(stats.avgScore, 4);
});
