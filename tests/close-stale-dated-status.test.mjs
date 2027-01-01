// tests/close-stale-dated-status.test.mjs — close-stale.mjs reads a legacy
// Status cell (`Applied 2026-06-03`, `**Applied**`) as Applied, as the other
// tracker readers do through stripStatusDecoration. Runs the real CLI against a
// fixture tracker in a temp data root with a fixed --today.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'close-stale.mjs');
const TODAY = '2026-10-24';

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|------|---------|------|-------|--------|-----|--------|-------|';
const row = (n, date, company, status, notes = '') =>
  `| ${n} | ${date} | ${company} | Engineer | 4.0/5 | ${status} | ✅ | - | ${notes} |`;

function withRoot(rows, fn) {
  const root = mkdtempSync(join(tmpdir(), 'close-stale-dated-'));
  try {
    mkdirSync(join(root, 'data'), { recursive: true });
    const tracker = join(root, 'data', 'applications.md');
    writeFileSync(tracker, ['# Applications Tracker', '', HEADER, SEP, ...rows, ''].join('\n'));
    return fn({ root, tracker });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function run(root, args = []) {
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '', CAREER_OPS_DATA_DIR: '', CAREER_OPS_FOLLOWUPS: '' };
  const r = spawnSync(process.execPath, [SCRIPT, '--today', TODAY, ...args], { encoding: 'utf-8', env, timeout: 30_000 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* not JSON */ }
  return { ...r, json };
}

const lineFor = (text, n) => text.split('\n').find((l) => l.startsWith(`| ${n} |`));

test('a dated or bold Applied cell counts as Applied and is closed', () => {
  withRoot([
    row(1, '2026-06-01', 'Plain Co', 'Applied'),
    row(2, '2026-06-01', 'Dated Co', 'Applied 2026-06-03'),
    row(3, '2026-06-01', 'Bold Co', '**Applied** 2026-06-03'),
    row(4, '2026-06-01', 'Rejected Co', 'Rejected 2026-06-10'),
  ], ({ root }) => {
    const r = run(root);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(r.json.metadata.appliedRows, 3);
    assert.deepEqual(r.json.candidates.map((c) => c.num).sort(), [1, 2, 3]);
  });
});

test('the date in the Status cell keeps a recent application open', () => {
  // Date column is old, but the cell says the row became Applied 10 days ago.
  withRoot([row(1, '2026-06-01', 'Recent Co', 'Applied 2026-10-14')], ({ root }) => {
    const r = run(root);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.deepEqual(r.json.candidates, []);
  });
});

test('--confirm moves a dated Status cell into Notes whole', () => {
  withRoot([row(1, '2026-06-01', 'Ref Co', 'Applied 2026-06-03 via referral', 'sent CV')], ({ root, tracker }) => {
    const r = run(root, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const line = lineFor(readFileSync(tracker, 'utf-8'), 1);
    assert.match(line, /\| Discarded \|/);
    assert.match(line, /\| Applied 2026-06-03 via referral; sent CV; no response \(auto-closed 2026-10-24, 60d\) \|/);
  });
});

test('--confirm keeps the apply date of a bare dated Applied cell', () => {
  withRoot([
    row(1, '2026-06-01', 'Bare Co', 'Applied 2026-06-03'),
    row(2, '2026-06-01', 'Bold Co', '**Applied** (2026-06-04)', 'sent CV'),
  ], ({ root, tracker }) => {
    const r = run(root, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const text = readFileSync(tracker, 'utf-8');
    assert.match(lineFor(text, 1), /\| Discarded \| ✅ \| - \| Applied 2026-06-03; no response \(auto-closed 2026-10-24, 60d\) \|/);
    assert.match(lineFor(text, 2), /\| Discarded \| ✅ \| - \| \*\*Applied\*\* \(2026-06-04\); sent CV; no response \(auto-closed 2026-10-24, 60d\) \|/);
  });
});

test('--confirm puts the moved cell after an apply date already in Notes', () => {
  // parseAppliedDate() takes the first apply date in Notes, so the one the user
  // wrote there must stay ahead of the copy from the Status cell.
  withRoot([row(1, '2026-06-01', 'Noted Co', 'Applied 2026-06-03', 'Applied 2026-06-02 by email')], ({ root, tracker }) => {
    const r = run(root, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const line = lineFor(readFileSync(tracker, 'utf-8'), 1);
    assert.match(line, /\| Applied 2026-06-02 by email; Applied 2026-06-03; no response \(auto-closed 2026-10-24, 60d\) \|/);
  });
});

test('--confirm leaves Notes alone for an undated Status cell', () => {
  withRoot([row(1, '2026-06-01', 'Plain Co', '**Applied**', 'sent CV')], ({ root, tracker }) => {
    const r = run(root, ['--confirm']);
    assert.equal(r.status, 0, describeSpawn(r));
    const line = lineFor(readFileSync(tracker, 'utf-8'), 1);
    assert.match(line, /\| Discarded \| ✅ \| - \| sent CV; no response \(auto-closed 2026-10-24, 60d\) \|/);
  });
});
