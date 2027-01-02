// tests/followup-cadence-dated-status.test.mjs — a status cell with a date in
// it counts as its state in the follow-up cadence and the stats, however the
// date is written.
//
// followup-cadence's normalizeStatus() stripped a date only after a space, so
// `Applied 2026-01-02` was read and `Applied (2026-01-02)` was not. That row
// got no follow-ups, and stats.mjs counted it as "Unknown".
import { pass, fail, rmSync, ROOT } from './helpers.mjs';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { loadCanonicalStates } from '../tracker-utils.mjs';
import { normalizeStatus, analyzeFromContent, resolveAppliedDate, daysBetween, parseDate, addDays, resolveCadenceConfig } from '../followup-cadence.mjs';
import { computeTrackerStats } from '../stats.mjs';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };
const STATES = loadCanonicalStates(join(ROOT, 'templates', 'states.yml'));

const dated = (s) => [`${s} 2026-01-02`, `${s} (2026-01-02)`, `${s} - 2026-01-02`, `${s} – 2026-01-02`,
  `${s} — 2026-01-02`, `${s}, 2026-01-02`, `${s}: 2026-01-02`, `${s} / 2026-01-02`, `${s} on 2026-01-02`,
  `2026-01-02 ${s}`, `**${s}** (2026-01-02)`, `${s} (2026-01-02) via referral`];

const tracker = (...statuses) => [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|---|---|---|---|---|---|---|---|',
  ...statuses.map((s, i) => `| ${i + 1} | 2026-01-01 | Company ${i + 1} | Engineer | 4.0/5 | ${s} | ❌ | — | |`),
  '',
].join('\n');

console.log('\nfollowup-cadence — a dated status cell counts as its state');

ok('every states.yml spelling with a date resolves to its state id', () => {
  const wrong = [];
  let checked = 0;
  for (const state of STATES) {
    for (const spelling of [state.label, ...state.aliases]) {
      for (const cell of [spelling, ...dated(spelling)]) {
        checked++;
        if (normalizeStatus(cell) !== state.id.toLowerCase()) wrong.push(`${cell} → ${normalizeStatus(cell)}`);
      }
    }
  }
  assert.ok(checked >= 500, `expected the full states.yml vocabulary, checked ${checked} cells`);
  assert.deepStrictEqual(wrong, []);
});

ok('a dated word that is no state is not turned into one', () => {
  const ids = new Set(STATES.map(s => s.id.toLowerCase()));
  for (const cell of ['Pending (2026-01-02)', 'Applied (referral)', '2026-01-02', '']) {
    assert.ok(!ids.has(normalizeStatus(cell)), `${JSON.stringify(cell)} → ${normalizeStatus(cell)}`);
  }
});

ok('dated Applied forms use the submission date, not the evaluation date', () => {
  const cells = [...dated('Applied'), '(2026-01-02) Applied'];
  const { entries, metadata } = analyzeFromContent(tracker('Applied', ...cells));
  assert.strictEqual(entries.length, cells.length + 1);
  for (const entry of entries) {
    const plain = entry.num === 1;
    assert.strictEqual(entry.status, 'applied');
    assert.strictEqual(entry.appliedDate, plain ? '2026-01-01' : '2026-01-02');
    assert.strictEqual(entry.appDateSource, plain ? 'evaluation-date-fallback' : 'status-cell');
    assert.strictEqual(entry.nextFollowupDate, addDays(parseDate(entry.appliedDate), resolveCadenceConfig().applied_first));
    assert.strictEqual(entry.daysSinceApplication,
      daysBetween(parseDate(entry.appliedDate), parseDate(metadata.analysisDate)));
  }
});

ok('Notes and ledger dates outrank a legacy Applied cell', () => {
  const app = { date: '2026-01-01', status: 'Applied (2026-01-02)', notes: 'Applied 2026-01-04' };
  assert.deepStrictEqual(resolveAppliedDate(app, '2026-01-03'),
    { appliedDate: '2026-01-04', appDateSource: 'notes' });
  assert.deepStrictEqual(resolveAppliedDate({ ...app, notes: '' }, '2026-01-03'),
    { appliedDate: '2026-01-03', appDateSource: 'status-log' });
  assert.deepStrictEqual(resolveAppliedDate({ ...app, notes: 'Applied 2026-02-30' }),
    { appliedDate: '2026-01-02', appDateSource: 'status-cell' });
});

ok('malformed status dates and other stages do not become submission dates', () => {
  for (const status of ['Applied 2026-02-30', 'Applied (2026-13-01)',
    'Applied 2026-01-021', 'Applied 2026-01-02-extra', 'Applied 2026-01-02_foo',
    'Applied 2026-01-02-2026-01-03', 'Applied 2026-1-02',
    'Applied 2026-01-021 via referral 2026-01-02', 'Applied x2026-01-02',
    'Responded (2026-01-02)', 'Interview 2026-01-02', 'Applied']) {
    assert.deepStrictEqual(resolveAppliedDate({ date: '2026-01-01', status, notes: '' }),
      { appliedDate: '2026-01-01', appDateSource: 'evaluation-date-fallback' }, status);
  }
  assert.deepStrictEqual(resolveAppliedDate({ date: '2024-02-01', status: 'Applied (2024-02-29)' }),
    { appliedDate: '2024-02-29', appDateSource: 'status-cell' });
});

ok('stats count dated rows like plain ones', () => {
  const plain = computeTrackerStats(tracker('Applied', 'Offer', 'Rejected', 'SKIP'));
  const withDates = computeTrackerStats(tracker('Applied (2026-01-02)', 'Offer - 2026-01-20', 'Rejected: 2026-01-09', 'SKIP (2026-01-02)'));
  assert.ok(!plain.byStatus.Unknown, 'the plain rows are all known');
  assert.strictEqual(plain.activeApps, 2);
  assert.deepStrictEqual(withDates, plain);
});

ok('followup-seed accepts a dated Applied row without --force', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cadence-dated-test-'));
  const file = join(dir, 'applications.md');
  try {
    writeFileSync(file, tracker('Applied (2026-01-02)'));
    const r = spawnSync(process.execPath, [join(ROOT, 'followup-seed.mjs'), '1', '--dry-run', '--json'], {
      encoding: 'utf-8',
      env: {
        ...process.env,
        CAREER_OPS_ROOT: dir,
        CAREER_OPS_TRACKER: file,
        CAREER_OPS_PROFILE: join(dir, 'config', 'profile.yml'),
        CAREER_OPS_FOLLOWUPS: join(dir, 'data', 'follow-ups.md'),
      },
    });
    assert.strictEqual(r.status, 0, `followup-seed exited ${r.status}: ${r.stderr}`);
    // Exit 0 is also what it returns with follow-ups turned off, before it reads the status.
    assert.strictEqual(JSON.parse(r.stdout).seeded, true, r.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
