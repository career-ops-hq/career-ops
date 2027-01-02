// A legacy Status cell carries a date (`Applied 2026-08-03`). Every check in
// set-status.mjs that reads the current state has to strip it with
// stripStatusDecoration(), or the same row resolves to a state in one check
// and to nothing in the next (#9263).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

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
    env: { ...process.env, CAREER_OPS_ROOT: f.dir, CAREER_OPS_TRACKER: f.tracker, CAREER_OPS_TRACKER_LOCK: '', CAREER_OPS_FOLLOWUPS: '' },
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
  assert.ok(exitedNonZero(r), describeSpawn(r));
  assert.match(r.stdout, /invalid-current-state/);
  assert.equal(statusCell(f), 'Maybe 2026-08-03');
});

test('leaving a dated terminal state warns, as the undated one does', t => {
  const f = fixture(t, 'Rejected 2026-09-01');
  const r = setStatus(f, ['--row', '42', 'Interview']);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.stderr, /#42 was Rejected, a terminal state\. Reopened as Interview\./);
});

test('setting a dated terminal state to that same state does not warn', t => {
  const f = fixture(t, 'Rejected 2026-09-01');
  const r = setStatus(f, ['--row', '42', 'Rejected']);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.doesNotMatch(r.stderr, /terminal state/);
  assert.equal(statusCell(f), 'Rejected');
});

test('--undo reads a dated cell as the state its last logged change wrote', t => {
  const f = fixture(t, 'Applied');
  const forward = setStatus(f, ['--row', '42', 'Interview']);
  assert.equal(forward.status, 0, describeSpawn(forward));
  // A hand edit dates the cell after the logged change.
  writeFileSync(f.tracker, readFileSync(f.tracker, 'utf-8').replace('| Interview |', '| Interview 2026-09-05 |'));
  const r = setStatus(f, ['--row', '42', '--undo']);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(statusCell(f), 'Applied');
});

test('--expect-status compares states, not the spelling of a dated cell', t => {
  const f = fixture(t, 'Applied 2026-08-03');
  const r = setStatus(f, ['--row', '42', 'Interview', '--expect-status', 'Applied']);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(statusCell(f), 'Interview');
});

test('--expect-status still refuses a dated cell in another state', t => {
  const f = fixture(t, 'Applied 2026-08-03');
  const r = setStatus(f, ['--row', '42', 'Interview', '--expect-status', 'Evaluated']);
  assert.ok(exitedNonZero(r), describeSpawn(r));
  assert.match(r.stderr, /is now Applied 2026-08-03, not Evaluated/);
  assert.equal(statusCell(f), 'Applied 2026-08-03');
});

// A hand edit can put a second state behind the date. The cell strips to its
// first state, so --expect-status alone would let a write through over a row
// whose real state is terminal (the liveness mode hands this guard an approved
// Discarded plan).
test('--expect-status refuses a cell that names another state behind its date', t => {
  const f = fixture(t, 'Evaluated 2026-12-01, Rejected');
  const r = setStatus(f, ['--row', '42', 'Discarded', '--json', '--expect-status', 'Evaluated']);
  assert.ok(exitedNonZero(r), describeSpawn(r));
  assert.match(r.stdout, /status-changed/);
  assert.match(statusCell(f), /Rejected/, 'the row keeps its real state');
});

test('--expect-status still accepts a dated cell with a remark behind its date', t => {
  const f = fixture(t, 'Evaluated 2026-12-01 via referral');
  const r = setStatus(f, ['--row', '42', 'Discarded', '--json', '--expect-status', 'Evaluated']);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(statusCell(f), 'Discarded');
});

// The Go dashboard sends the status it displayed as --expect-status, so an
// unchanged row whose cell names a second state must pass with that same cell.
test('--expect-status accepts the displayed cell of a row that names a second state, as the dashboard sends it', t => {
  const f = fixture(t, 'Evaluated 2026-12-01, Rejected');
  const r = setStatus(f, ['--row', '42', 'Interview', '--json', '--expect-status', 'Evaluated 2026-12-01, Rejected']);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(statusCell(f), 'Interview');
});

for (const cell of [
  'Evaluated 2026-12-01, Rejected on 2026-12-02',
  'Evaluated 2026-12-01, Rejected (on 2026-12-02)',
  'Evaluated 2026-12-01 on 2026-12-02, Rejected',
]) {
  test(`--expect-status refuses a second state with a joining "on": ${cell}`, t => {
    const f = fixture(t, cell);
    const r = setStatus(f, ['--row', '42', 'Discarded', '--json', '--expect-status', 'Evaluated']);
    assert.ok(exitedNonZero(r), describeSpawn(r));
    assert.match(r.stdout, /status-changed/);
  });
}

// The retry exemption reads the same effective state: a row whose cell starts
// with the requested status but names a later one has not been written yet.
test('--expect-status refuses a stale discard over "Discarded <date>, Applied"', t => {
  const f = fixture(t, 'Discarded 2026-12-01, Applied');
  const r = setStatus(f, ['--row', '42', 'Discarded', '--json', '--expect-status', 'Evaluated']);
  assert.ok(exitedNonZero(r), describeSpawn(r));
  assert.match(r.stdout, /status-changed/);
  assert.equal(statusCell(f), 'Discarded 2026-12-01, Applied');
});

test('--expect-status refuses a plain row when the expected cell named a later state', t => {
  const f = fixture(t, 'Evaluated');
  const r = setStatus(f, ['--row', '42', 'Discarded', '--json', '--expect-status', 'Evaluated 2026-12-01, Rejected']);
  assert.ok(exitedNonZero(r), describeSpawn(r));
  assert.match(r.stdout, /status-changed/);
  assert.equal(statusCell(f), 'Evaluated');
});

// A dashboard that displayed `Rejected` under this number was showing another row.
test('--expect-status refuses the later state alone over a cell that leads with another', t => {
  const f = fixture(t, 'Evaluated 2026-12-01, Rejected');
  const r = setStatus(f, ['--row', '42', 'Interview', '--json', '--expect-status', 'Rejected']);
  assert.ok(exitedNonZero(r), describeSpawn(r));
  assert.match(r.stdout, /status-changed/);
  assert.equal(statusCell(f), 'Evaluated 2026-12-01, Rejected');
});

test('--expect-status refuses a stale retry that would rewrite "Evaluated <date>, Interview"', t => {
  const f = fixture(t, 'Evaluated 2026-12-01, Interview');
  const r = setStatus(f, ['--row', '42', 'Interview', '--json', '--expect-status', 'Offer']);
  assert.ok(exitedNonZero(r), describeSpawn(r));
  assert.match(r.stdout, /status-changed/);
  assert.equal(statusCell(f), 'Evaluated 2026-12-01, Interview');
});

// The ledger's `from` is what --undo restores, so it has to be the state the
// cell means, not the one it leads with.
test('a move from "Evaluated <date>, Rejected" is logged from Rejected, and --undo restores it', t => {
  const f = fixture(t, 'Evaluated 2026-12-01, Rejected');
  const r = setStatus(f, ['--row', '42', 'Interview', '--json']);
  assert.equal(r.status, 0, describeSpawn(r));
  const undo = setStatus(f, ['--row', '42', '--undo', '--json']);
  assert.equal(undo.status, 0, describeSpawn(undo));
  assert.equal(statusCell(f), 'Rejected');
});

test('an undated cell has no later state, and is logged as the state it names', t => {
  const f = fixture(t, 'Rejected');
  const r = setStatus(f, ['--row', '42', 'Interview', '--json']);
  assert.equal(r.status, 0, describeSpawn(r));
  const undo = setStatus(f, ['--row', '42', '--undo', '--json']);
  assert.equal(undo.status, 0, describeSpawn(undo));
  assert.equal(statusCell(f), 'Rejected');
});

test('a repeated --undo does not treat "Evaluated <date>, Interview" as already back at Evaluated', t => {
  const f = fixture(t, 'Evaluated');
  const first = setStatus(f, ['--row', '42', 'Applied', '--json']);
  assert.equal(first.status, 0, describeSpawn(first));
  writeFileSync(f.tracker, readFileSync(f.tracker, 'utf-8').replace('| Applied |', '| Evaluated 2026-12-01, Interview |'));
  const r = setStatus(f, ['--row', '42', '--undo', '--expect-status', 'Applied', '--json']);
  assert.ok(exitedNonZero(r), describeSpawn(r));
  assert.match(r.stdout, /undo-stale/);
  assert.equal(statusCell(f), 'Evaluated 2026-12-01, Interview');
});

test('--undo refuses a cell that names a later state than the one last logged', t => {
  const f = fixture(t, 'Evaluated');
  const first = setStatus(f, ['--row', '42', 'Interview', '--json']);
  assert.equal(first.status, 0, describeSpawn(first));
  writeFileSync(f.tracker, readFileSync(f.tracker, 'utf-8').replace('| Interview |', '| Interview 2026-12-01, Rejected |'));
  const r = setStatus(f, ['--row', '42', '--undo', '--expect-status', 'Interview 2026-12-01, Rejected', '--json']);
  assert.ok(exitedNonZero(r), describeSpawn(r));
  assert.match(r.stdout, /undo-stale/);
  assert.equal(statusCell(f), 'Interview 2026-12-01, Rejected');
});

test('the last of several dated states is the row\'s state', t => {
  const cell = 'Evaluated 2026-12-01, Applied 2026-12-02, Rejected 2026-12-03';
  const f = fixture(t, cell);
  const r = setStatus(f, ['--row', '42', 'Discarded', '--json', '--expect-status', 'Evaluated']);
  assert.ok(exitedNonZero(r), describeSpawn(r));
  assert.match(r.stdout, /status-changed/);
  assert.equal(statusCell(f), cell);
  const move = setStatus(f, ['--row', '42', 'Interview', '--json']);
  assert.equal(move.status, 0, describeSpawn(move));
  const undo = setStatus(f, ['--row', '42', '--undo', '--json']);
  assert.equal(undo.status, 0, describeSpawn(undo));
  assert.equal(statusCell(f), 'Rejected');
});

for (const cell of ['Discarded 2026-12-01', '**Discarded**']) {
  test(`a retry over a row already at ${cell} adds the note without rewriting the status`, t => {
    const f = fixture(t, cell);
    const r = setStatus(f, ['--row', '42', 'Discarded', '--note', 'posting closed', '--json', '--expect-status', 'Evaluated']);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(statusCell(f), cell);
    assert.match(readFileSync(f.tracker, 'utf-8'), /original; posting closed/);
    assert.equal(existsSync(join(f.dir, 'data', 'status-log.tsv')), false, 'no second move is logged');
  });
}

test('re-requesting Applied takes the date written after Applied, not the evaluation date', t => {
  const f = fixture(t, 'Evaluated 2026-12-01, Applied 2026-12-05');
  const r = setStatus(f, ['--row', '42', 'Applied', '--json']);
  assert.equal(r.status, 0, describeSpawn(r));
  const log = readFileSync(join(f.dir, 'data', 'status-log.tsv'), 'utf-8');
  // The row this run appended is the last one.
  assert.equal(log.trim().split('\n').at(-1).split('\t')[1], '2026-12-05');
});

test('an undated last Applied does not borrow the date of an earlier one', t => {
  const f = fixture(t, 'Applied 2025-01-10, Rejected 2025-02-01, Applied');
  const r = setStatus(f, ['--row', '42', 'Applied', '--json']);
  assert.equal(r.status, 0, describeSpawn(r));
  const log = readFileSync(join(f.dir, 'data', 'status-log.tsv'), 'utf-8');
  // The date column only: the note column keeps the old cell text.
  assert.notEqual(log.trim().split('\t')[1], '2025-01-10');
});

test('a state word inside a remark does not take the date of the Applied before it', t => {
  const f = fixture(t, 'Applied 2026-12-05, Applied 2026-12-05, email sent');
  const r = setStatus(f, ['--row', '42', 'Applied']);
  assert.equal(r.status, 0, describeSpawn(r));
  const ledger = readFileSync(join(f.dir, 'data', 'status-log.tsv'), 'utf-8').trim().split('\n').at(-1).split('\t');
  assert.equal(ledger[1], '2026-12-05');
});

test('a retry that expects the dated cell it finds leaves it as it is', t => {
  const f = fixture(t, 'Applied 2026-08-03');
  const r = setStatus(f, ['--row', '42', 'Applied', '--expect-status', 'Applied 2026-08-03']);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(statusCell(f), 'Applied 2026-08-03');
  assert.equal(existsSync(join(f.dir, 'data', 'status-log.tsv')), false);
});

test('a slash between Applied and its date keeps that date', t => {
  const f = fixture(t, 'Applied / 2026-12-05, Applied / 2026-12-05');
  const r = setStatus(f, ['--row', '42', 'Applied']);
  assert.equal(r.status, 0, describeSpawn(r));
  const ledger = readFileSync(join(f.dir, 'data', 'status-log.tsv'), 'utf-8').trim().split('\n').at(-1).split('\t');
  assert.equal(ledger[1], '2026-12-05');
});

test('an alias with its accent typed apart keeps the date written after it', t => {
  const f = fixture(t, 'Applied 2026-12-05, postulé 2026-12-05'.normalize('NFD'));
  const r = setStatus(f, ['--row', '42', 'Applied']);
  assert.equal(r.status, 0, describeSpawn(r));
  const ledger = readFileSync(join(f.dir, 'data', 'status-log.tsv'), 'utf-8').trim().split('\n').at(-1).split('\t');
  assert.equal(ledger[1], '2026-12-05');
});

for (const cell of ['Evaluated 2026-12-01, Applied - 2026-12-02', 'Evaluated 2026-12-01, Applied: 2026-12-02']) {
  test(`--expect-status Evaluated refuses ${cell}`, t => {
    const f = fixture(t, cell);
    const r = setStatus(f, ['--row', '42', 'Discarded', '--expect-status', 'Evaluated']);
    assert.ok(exitedNonZero(r), describeSpawn(r));
    assert.equal(statusCell(f), cell);
  });
}
