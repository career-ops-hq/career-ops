import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, rmSync } from './helpers.mjs';
import { parseTrackerRow, resolveColumns, trackerRowIdentity } from '../tracker-parse.mjs';

const HEADER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
];
const ROWS = [
  '| 42 | 2026-09-01 | Acme | Backend Engineer | 4.2/5 | Evaluated | ❌ | — | first |',
  '| 42 | 2026-09-02 | Beta | Data Analyst | 3.9/5 | Interview | ✅ | — | onsite booked |',
];
const tracker = rows => [...HEADER, ...rows, ''].join('\n');

test('delete refuses an ambiguous number without changing either row', t => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-delete-duplicate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'applications.md');
  const before = tracker(ROWS);
  writeFileSync(file, before);

  const lines = tracker(ROWS).split('\n');
  const columns = resolveColumns(lines);
  const identities = ROWS.map(row => trackerRowIdentity(parseTrackerRow(row, columns)));
  const result = spawnSync(process.execPath, [join(ROOT, 'tracker.mjs'), 'delete', '--num', '42'], {
    cwd: root,
    env: { ...process.env, CAREER_OPS_TRACKER: file, CAREER_OPS_TRACKER_DB: join(root, 'applications.db') },
    encoding: 'utf8',
    timeout: 30_000,
  });

  assert.equal(result.status, 3, `${result.stdout ?? ''}${result.stderr ?? ''}`);
  for (const identity of identities) assert.ok(result.stderr.includes(identity), `missing row identity ${identity}`);
  assert.equal(readFileSync(file, 'utf8'), before, 'the ambiguous delete changed the tracker');
});
