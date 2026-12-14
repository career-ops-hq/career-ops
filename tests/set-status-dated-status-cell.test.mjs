// A legacy Status cell carries a date (`Applied 2026-08-03`). Every check in
// set-status.mjs that reads the current state has to strip it with
// stripStatusDecoration(), or the same row resolves to a state in one check
// and to nothing in the next (#9263).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const HEADER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|---|---|---|---|---|---|---|---|',
];

function fixture(t, status) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-dated-status-'));
  mkdirSync(join(dir, 'data'));
  const tracker = join(dir, 'data', 'applications.md');
  writeFileSync(tracker, [
    ...HEADER,
    `| 42 | 2026-08-01 | Acme | Backend Engineer | 4.2/5 | ${status} | ❌ | [7](reports/007.md) | original |`, '',
  ].join('\n'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  return { dir, tracker };
}

function setStatus(f, args) {
  return spawnSync(process.execPath, [join(ROOT, 'set-status.mjs'), ...args], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 30_000,
    env: { ...process.env, CAREER_OPS_ROOT: f.dir, CAREER_OPS_TRACKER: f.tracker, CAREER_OPS_TRACKER_LOCK: '' },
  });
}

function statusCell(f) {
  const row = readFileSync(f.tracker, 'utf-8').split('\n').find(line => line.startsWith('| 42 '));
  return row.split('|')[6].trim();
}

// The Go dashboard sends exactly this argv (dashboard/internal/data/status_writer.go).
test('--report-link accepts a dated Status cell, as --row does', t => {
  const f = fixture(t, 'Applied 2026-08-03');
  const r = setStatus(f, ['--report-link', '7', 'Interview', '--json', '--expect-status', 'Applied 2026-08-03']);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(JSON.parse(r.stdout).newStatus, 'Interview');
  assert.equal(statusCell(f), 'Interview');
});

test('--report-link still refuses a Status cell that names no state', t => {
  const f = fixture(t, 'Maybe 2026-08-03');
  const r = setStatus(f, ['--report-link', '7', 'Interview', '--json']);
  assert.notEqual(r.status, 0, describeSpawn(r));
  assert.match(r.stdout, /invalid-current-state/);
  assert.equal(statusCell(f), 'Maybe 2026-08-03');
});

test('leaving a dated terminal state warns, as the undated one does', t => {
  const f = fixture(t, 'Rejected 2026-09-01');
  const r = setStatus(f, ['--row', '42', 'Interview']);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.stderr, /#42 was Rejected, a terminal state\. Reopened as Interview\./);
});
