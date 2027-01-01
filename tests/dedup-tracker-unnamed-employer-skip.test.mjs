// tests/dedup-tracker-unnamed-employer-skip.test.mjs — two separate
// unconfirmed-agency SKIP rows (#10741) share Company `?` and an empty Via.
// On a tracker with a Via column, merge-tracker refuses to merge `?` rows
// whose Via is empty; dedup must keep both rows too instead of collapsing them
// under the shared blind empty-Via key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NODE } from './helpers.mjs';

const SCRIPT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'dedup-tracker.mjs');
const HEADER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|-----|------|-------|--------|-----|--------|-------|',
];
const HEADER_NO_VIA = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
];

function dedup(t, rows, header = HEADER) {
  const root = mkdtempSync(join(tmpdir(), 'co-dedup-unnamed-skip-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tracker = join(root, 'applications.md');
  writeFileSync(tracker, [...header, ...rows, ''].join('\n'), 'utf8');
  const r = spawnSync(NODE, [SCRIPT], {
    cwd: root, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: '' },
  });
  return { r, out: `${r.stdout}\n${r.stderr}`, tracker: readFileSync(tracker, 'utf8') };
}

test('two unnamed-employer SKIP rows with no Via are both kept', (t) => {
  const { r, out, tracker } = dedup(t, [
    '| 1 | 2026-12-20 | ? | — | Staff Engineer | N/A | SKIP | ❌ | - | agency was not confirmed |',
    '| 2 | 2026-12-28 | ? | — | Staff Engineer | N/A | SKIP | ❌ | - | agency was not confirmed |',
  ]);
  assert.equal(r.status, 0, out);
  assert.match(tracker, /\| 1 \| 2026-12-20 \| \? \| — \| Staff Engineer \| N\/A \| SKIP \|/);
  assert.match(tracker, /\| 2 \| 2026-12-28 \| \? \| — \| Staff Engineer \| N\/A \| SKIP \|/);
  assert.doesNotMatch(out, /Remove #/);
});

test('two unnamed-employer SKIP rows with no Via column are both kept', (t) => {
  const { r, out, tracker } = dedup(t, [
    '| 1 | 2026-12-20 | ? | Staff Engineer | N/A | SKIP | ❌ | - | agency was not confirmed |',
    '| 2 | 2026-12-28 | ? | Staff Engineer | N/A | SKIP | ❌ | - | agency was not confirmed |',
  ], HEADER_NO_VIA);
  assert.equal(r.status, 0, out);
  assert.match(tracker, /\| 1 \| 2026-12-20 \| \? \| Staff Engineer \| N\/A \| SKIP \|/);
  assert.match(tracker, /\| 2 \| 2026-12-28 \| \? \| Staff Engineer \| N\/A \| SKIP \|/);
  assert.doesNotMatch(out, /Remove #/);
});

test('control: no-Via tracker keeps the legacy dedup for other SKIP rows', (t) => {
  const { r, out, tracker } = dedup(t, [
    '| 1 | 2026-12-20 | ? | Staff Engineer | N/A | SKIP | ❌ | - | no longer open |',
    '| 2 | 2026-12-28 | ? | Staff Engineer | N/A | SKIP | ❌ | - | no longer open |',
  ], HEADER_NO_VIA);
  assert.equal(r.status, 0, out);
  const rows = tracker.split('\n').filter((line) => /^\| [12] \|/.test(line));
  assert.equal(rows.length, 1, tracker);
});

test('control: unnamed-employer SKIP rows naming the same agency still deduplicate', (t) => {
  const { r, out, tracker } = dedup(t, [
    '| 1 | 2026-12-20 | ? | Hays | Staff Engineer | N/A | SKIP | ❌ | - | agency was not confirmed |',
    '| 2 | 2026-12-28 | ? | Hays | Staff Engineer | N/A | SKIP | ❌ | - | agency was not confirmed |',
  ]);
  assert.equal(r.status, 0, out);
  const rows = tracker.split('\n').filter((line) => /^\| [12] \|/.test(line));
  assert.equal(rows.length, 1, tracker);
});
