import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from './helpers.mjs';
import { computeTrackerStats, trackerStatusByNum } from '../stats.mjs';

// set-status.mjs and dedup-tracker.mjs accept an indented or tab-separated
// header above ordinary pipe rows. Here Status comes before Score, so the
// legacy fixed layout reads the score as the status and the status as the score.
const header = '| # | Date | Company | Role | Status | Score | PDF | Report | Notes |';
const separator = '|---|---|---|---|---|---|---|---|---|';
const rows = [
  '| 1 | 2026-12-01 | Acme | Engineer | Applied | 4.2/5 | ✅ | [1](reports/001-acme-2026-12-01.md) | |',
  '| 2 | 2026-12-02 | Beta | Designer | Evaluated | 3.5/5 | ❌ | [2](reports/002-beta-2026-12-02.md) | |',
];

const layouts = [
  ['plain', header],
  ['indented', `  ${header}`],
  ['tab-separated', '|#\tDate\tCompany\tRole\tStatus\tScore\tPDF\tReport\tNotes|'],
];

const tracker = heading => ['# Applications Tracker', '', heading, separator, ...rows, ''].join('\n');

for (const [layout, heading] of layouts) {
  test(`${layout} header: tracker roll-up reads Status and Score by name`, () => {
    const stats = computeTrackerStats(tracker(heading));
    assert.equal(stats.total, 2);
    assert.equal(stats.byStatus.Applied, 1);
    assert.equal(stats.byStatus.Evaluated, 1);
    assert.equal(stats.byStatus.Unknown ?? 0, 0);
    assert.equal(stats.activeApps, 1);
    assert.equal(stats.topScore, 4.2);
    assert.equal(stats.avgScore, 3.9);
  });

  test(`${layout} header: status-by-number map reads the Status column`, () => {
    assert.deepEqual([...trackerStatusByNum(tracker(heading))], [[1, 'Applied'], [2, 'Evaluated']]);
  });
}

test('stats.mjs --summary reports statuses under an indented header', t => {
  const root = mkdtempSync(join(tmpdir(), 'stats-header-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'applications.md'), tracker(`  ${header}`));
  const { stdout, stderr, status } = spawnSync(process.execPath, [join(ROOT, 'stats.mjs'), '--summary'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: root },
  });
  assert.equal(status, 0, stderr);
  assert.match(stdout, /Tracker:\s+2 total \| 1 active/);
  assert.match(stdout, /Status:\s+Evaluated 1 · Applied 1/);
  assert.doesNotMatch(stdout, /Unknown/);
});
