// A Score cell can hold a decimal comma (`4,5/5`), fullwidth digits (`４.５/5`)
// or bold (`**4.5/5**`). tracker-parse.mjs's parseScore() reads all three as
// 4.5; these reports must read them the same way (#9272).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, describeSpawn } from './helpers.mjs';
import { resolveColumns, parseTrackerRow } from '../tracker-parse.mjs';
import { computeTrackerStats } from '../stats.mjs';
import { loadTrackerRows } from '../calibrate.mjs';
import { analyze } from '../analyze-patterns.mjs';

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

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'score-readers-parse-score-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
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

test('calibrate reads a decimal-comma, fullwidth or bold score as the score', (t) => {
  const file = join(scratch(t), 'applications.md');
  writeFileSync(file, tracker(['４.５/5', '4,5/5', '**4.5/5**', 'N/A'], 'Rejected'));
  assert.deepEqual(loadTrackerRows(file).map(r => r.score), [4.5, 4.5, 4.5, null]);
});

test('analyze-patterns compares a decimal-comma, fullwidth or bold score as the score', () => {
  const lines = tracker(['４.５/5', '4,5/5', '**4.5/5**', '4.5/5', '4.5/5', '2.0/5'], 'Rejected').split('\n');
  const colmap = resolveColumns(lines);
  const entries = lines.map(line => parseTrackerRow(line, colmap)).filter(Boolean);
  // An empty status log keeps the developer's own data/status-log.tsv out.
  const { negative } = analyze(entries, { statusLogContent: '' }).scoreComparison;
  assert.equal(negative.count, 6);
  assert.equal(negative.min, 2);
  assert.equal(negative.max, 4.5);
  // Count, min and max hold even if one 4.5 reads as 4; the average does not.
  assert.equal(negative.avg, 4.08);
});

test('upskill weights a gap by a decimal-comma or fullwidth tracker score', (t) => {
  const root = scratch(t);
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  const scores = ['4,5/5', '４.５/5', '4.5/5', '4.5/5', '4.5/5'];
  for (let n = 1; n <= scores.length; n++) {
    // No Global score in the report, so the tracker cell is the only score.
    writeFileSync(join(root, 'reports', `00${n}-company-${n}.md`), [
      `# Company ${n}`, '', '| Gap | Severity |', '|-----|----------|', '| Kubernetes | high |', '',
    ].join('\n'));
  }
  writeFileSync(join(root, 'data', 'applications.md'),
    tracker(scores, 'Rejected', n => `[${n}](../reports/00${n}-company-${n}.md)`));
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: root };
  // A developer shell can point these at a real tracker or profile. A profile
  // that lists Kubernetes as known would drop the gap this test reads.
  delete env.CAREER_OPS_TRACKER;
  delete env.CAREER_OPS_PROFILE;
  const result = spawnSync(process.execPath, [join(ROOT, 'upskill.mjs')], { env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(result.status, 0, describeSpawn(result));
  const output = JSON.parse(result.stdout);
  // A score read as NaN leaves its report unscored: 4/5 scored reports, no gap map.
  assert.equal(output.metadata?.reportsScored, 5, result.stdout);
  const gap = output.gaps.find(g => g.skill.toLowerCase() === 'kubernetes');
  assert.ok(gap, describeSpawn(result));
  // Five reports at 4.5 weigh 5 x (5.0 - 4.5).
  assert.equal(gap.weightedScore, 2.5);
});
