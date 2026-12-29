// tests/analyze-patterns-reached-stages.test.mjs -- every rate in
// analyze-patterns.mjs counts the stage an application reached, not only the
// one it ended in. All rows are fictional.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze, repliedNums } from '../analyze-patterns.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const row = (num, status, extra = {}) => ({
  num, date: '2026-11-01', company: `Acme ${num}`, role: 'Analyst', score: '3.5/5', status, report: '', notes: '', via: '', ...extra,
});
const line = (num, day, from, to, source = 'set-status') => `${num}\t2026-11-${day}\t${from}\t${to}\t${source}\t\n`;
const interviewedThenRejected = (num) =>
  line(num, '02', 'Evaluated', 'Applied') + line(num, '10', 'Applied', 'Interview') + line(num, '20', 'Interview', 'Rejected');
const turnedDown = (num) => line(num, '02', 'Evaluated', 'Applied') + line(num, '20', 'Applied', 'Rejected');
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

// 10 rows through one agency, 4 of them interviewed and later rejected, and 10
// direct ones: 3 at Interview now, 7 rejected without a reply.
const viaRows = [
  ...range(1, 10).map((n) => row(n, 'Rejected', { via: 'Northwind Search', score: n <= 4 ? '3.6/5' : '3.1/5', notes: 'Hybrid' })),
  ...range(11, 20).map((n) => row(n, n <= 13 ? 'Interview' : 'Rejected', { via: '—', score: n <= 13 ? '4.2/5' : '3.1/5', notes: 'Fully remote' })),
];
const viaLog = range(1, 10).map((n) => (n <= 4 ? interviewedThenRejected(n) : turnedDown(n))).join('');

test('an interview that ended in rejection counts in every rate', () => {
  const r = analyze(viaRows, { statusLogContent: viaLog });
  assert.equal(r.viaChannelAnalysis.agencyAdvanceRate, 40);
  assert.equal(r.viaChannelAnalysis.breakdown[0].advanced, 4);
  assert.equal(r.vendorAnalysis.overallAdvanceRate, 35);
  assert.equal(r.metadata.byOutcome.positive, 7);
  assert.equal(r.metadata.byOutcome.negative, 13);
  assert.equal(r.metadata.outcomeRates.decidedRate, 35);
  assert.equal(r.archetypeBreakdown[0].positive, 7);
  assert.equal(r.scoreComparison.positive.count, 7);
  // The same report's role table already counted them.
  assert.equal(r.roleFamilyInterviewRate.overall.interviews, r.metadata.byOutcome.positive);
});

test('the advice no longer steers away from what got interviews', () => {
  const r = analyze(viaRows, { statusLogContent: viaLog });
  assert.equal(r.scoreThreshold.recommended, 3.6);
  assert.ok(!r.recommendations.some((x) => x.action.startsWith('Avoid')), JSON.stringify(r.recommendations));
});

test('without a status log only the current status counts', () => {
  const r = analyze(viaRows, { statusLogContent: '' });
  assert.equal(r.viaChannelAnalysis.agencyAdvanceRate, 0);
  assert.equal(r.metadata.byOutcome.positive, 3);
  assert.equal(r.scoreThreshold.recommended, 4.2);
  assert.ok(r.recommendations.some((x) => x.action.startsWith('Avoid')));
});

test('a rejection with no reply before it stays negative', () => {
  const rows = range(1, 6).map((n) => row(n, 'Rejected'));
  const r = analyze(rows, { statusLogContent: range(1, 6).map(turnedDown).join('') });
  assert.equal(r.metadata.byOutcome.positive, 0);
  assert.equal(r.metadata.byOutcome.negative, 6);
});

test('a retracted interview does not count', () => {
  const rows = range(1, 6).map((n) => row(n, 'Rejected'));
  const log = line(1, '02', 'Evaluated', 'Applied') + line(1, '10', 'Applied', 'Interview') + line(1, '10', '-', '-')
    + line(1, '20', 'Applied', 'Rejected');
  assert.equal(analyze(rows, { statusLogContent: log }).metadata.byOutcome.positive, 0);
  assert.equal(repliedNums(log).size, 0);
});

test('a reply that went quiet counts; withdrawn and skipped rows keep their own bucket', () => {
  const rows = [row(1, 'Timeout'), row(2, 'Discarded'), row(3, 'SKIP'), ...range(4, 9).map((n) => row(n, 'Applied'))];
  const log = line(1, '05', 'Applied', 'Responded') + line(2, '05', 'Applied', 'Interview') + line(3, '05', 'Applied', 'Interview');
  const { byOutcome } = analyze(rows, { statusLogContent: log }).metadata;
  assert.equal(byOutcome.positive, 1);
  assert.equal(byOutcome.no_response, 0);
  assert.equal(byOutcome.discarded, 1);
  assert.equal(byOutcome.self_filtered, 1);
});

test('the reasons for a rejection after an interview are still read', () => {
  const rows = range(1, 6).map((n) => row(n, 'Rejected', { notes: 'DISCARD: salary_too_low' }));
  const plain = analyze(rows, { statusLogContent: '' });
  const reached = analyze(rows, { statusLogContent: range(1, 6).map(interviewedThenRejected).join('') });
  assert.equal(reached.metadata.byOutcome.positive, 6);
  assert.equal(reached.discardReasonBase, 6);
  assert.equal(reached.discardReasonStats[0].frequency, 6);
  assert.deepEqual(reached.discardReasonStats, plain.discardReasonStats);
});

test('statuses recorded with set-status.mjs are read from the user\'s own files', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-reached-'));
  try {
    mkdirSync(join(root, 'data'));
    const table = range(1, 6).map((n) => `| ${n} | 2026-11-01 | Acme ${n} | Analyst | 3.5/5 | Applied | ❌ | — | |`).join('\n');
    writeFileSync(join(root, 'data', 'applications.md'),
      `# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n${table}\n`);
    const run = (...args) => {
      const r = spawnSync(process.execPath, args, {
        cwd: ROOT, encoding: 'utf-8', timeout: 60_000,
        env: { ...process.env, CAREER_OPS_DATA_DIR: root, CAREER_OPS_ROOT: '', CAREER_OPS_TRACKER: '' },
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    run('set-status.mjs', '1', 'Interview');
    run('set-status.mjs', '1', 'Rejected');
    const r = JSON.parse(run('analyze-patterns.mjs'));
    assert.equal(r.funnel.rejected, 1);
    assert.equal(r.metadata.byOutcome.positive, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
