// tests/liveness-sweep-plan.test.mjs — what the on-demand sweep (modes/liveness.md)
// needs from the liveness checker: every tracker row that shares a posting
// hears its verdict, each planned discard carries the --expect-row hash
// set-status.mjs checks, and --skip-linkedin leaves LinkedIn unrequested.
//
// Run:  node --test tests/liveness-sweep-plan.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './helpers.mjs';
import { trackerLivenessTargets, planExpiredDiscards } from '../liveness-core.mjs';
import { resolveColumns, parseTrackerRow, trackerRowIdentity } from '../tracker-parse.mjs';

const SHARED = 'https://jobs.example.test/acme/1';
const tracker = [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|-----|',
  `| 1 | 2026-11-01 | Acme | Platform Engineer | 4.1/5 | Evaluated | ❌ | — | | ${SHARED} |`,
  `| 2 | 2026-11-02 | Acme | Platform Engineer | 4.1/5 | Applied | ✅ | — | applied | ${SHARED} |`,
  '| 3 | 2026-11-03 | Globex | Engineer | 4.0/5 | Evaluated | ❌ | — | | https://jobs.example.test/globex/3 |',
].join('\n');

test('trackerLivenessTargets checks a shared posting once but keeps every row that shares it', () => {
  const { targets, rowsByUrl } = trackerLivenessTargets(tracker, { statuses: ['Evaluated', 'Applied'] });
  assert.deepEqual(targets.map((t) => t.num), [1, 3]);
  assert.deepEqual(rowsByUrl.get(SHARED).map((r) => [r.num, r.status]), [[1, 'Evaluated'], [2, 'Applied']]);
});

test('planExpiredDiscards carries the --expect-row hash of each planned row', () => {
  const [planned] = planExpiredDiscards(tracker, [SHARED]);
  assert.equal(planned.num, 1);
  const lines = tracker.split('\n');
  const colmap = resolveColumns(lines);
  const row = lines.map((l) => parseTrackerRow(l, colmap)).find((r) => r && r.num === 1);
  assert.equal(planned.rowIdentity, trackerRowIdentity(row));
  assert.match(planned.rowIdentity, /^[a-f0-9]{64}$/);
});

test('--skip-linkedin lists LinkedIn URLs as not checked and requests none of them', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'liveness-skip-linkedin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'urls.txt');
  writeFileSync(file, 'https://www.linkedin.com/jobs/view/123\nhttps://linkedin.com/jobs/view/456\n');
  const r = spawnSync(process.execPath, ['check-liveness.mjs', '--skip-linkedin', '--no-record', '--file', file], {
    cwd: ROOT, encoding: 'utf-8', timeout: 60_000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Not checked \(LinkedIn\): 2/);
  assert.match(r.stdout, /Checking 0 URL\(s\)/);
});

test('an indented, reordered tracker header hashes the same row set-status.mjs reads', () => {
  const indented = [
    '  | # | Date | Role | Company | Score | Status | PDF | Report | Notes | URL |',
    '|---|------|------|---------|-------|--------|-----|--------|-------|-----|',
    `| 1 | 2026-11-01 | Platform Engineer | Acme | 4.1/5 | Evaluated | ❌ | — | | ${SHARED} |`,
  ].join('\n');
  const options = { allowTabs: true, allowIndentation: true };
  const lines = indented.split('\n');
  const row = parseTrackerRow(lines[2], resolveColumns(lines, options), options);
  const [planned] = planExpiredDiscards(indented, [SHARED]);
  assert.deepEqual([planned.company, planned.role], ['Acme', 'Platform Engineer']);
  assert.equal(planned.rowIdentity, trackerRowIdentity(row));
  assert.equal(trackerLivenessTargets(indented).targets[0].company, 'Acme');
});
