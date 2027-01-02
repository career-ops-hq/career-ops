// tests/dedup-tracker-status-date.test.mjs — dedup-tracker.mjs keeps the date
// of a Status cell it drops.
//
// When dedup-tracker merged a cluster it promoted the removed row's more
// advanced status onto the kept row without its date (`Applied 2026-09-03`
// became `Applied`), then deleted the removed row. The date was gone from the
// tracker, often the only record of when the row was applied to, and the
// follow-up seeded right after fell back to the kept row's evaluation date.
// The kept row's own dated cell was lost the same way when a promotion
// replaced it. normalize-statuses moves such a cell to Notes; dedup-tracker
// now does too.
//
// Drives the real CLI against a temp tracker via CAREER_OPS_TRACKER.
import { pass, fail, rmSync } from './helpers.mjs';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEDUP = join(HERE, '..', 'dedup-tracker.mjs');
const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|---|---|---|---|---|---|---|---|';
const REPORT = '[7](reports/007-acme-2026-09-01.md)';

function run(lines) {
  const dir = mkdtempSync(join(tmpdir(), 'dedup-status-date-'));
  const tracker = join(dir, 'applications.md');
  try {
    writeFileSync(tracker, ['# Applications Tracker', '', ...lines, ''].join('\n'));
    const r = spawnSync(process.execPath, [DEDUP], {
      encoding: 'utf-8',
      // An absent profile, so the default follow-up cadence applies.
      env: {
        ...process.env,
        CAREER_OPS_TRACKER: tracker,
        CAREER_OPS_FOLLOWUPS: join(dir, 'follow-ups.md'),
        CAREER_OPS_PROFILE: join(dir, 'profile.yml'),
        // A promotion takes a session-activity claim; keep it out of an
        // exported activity directory.
        CAREER_OPS_ACTIVITY_DIR: join(dir, 'activity'),
      },
    });
    assert.ok(!r.error && !r.signal && r.status === 0, describeSpawn(r, 'dedup-tracker failed'));
    const rows = readFileSync(tracker, 'utf-8').split('\n').filter((l) => /^\|\s*\d+\s*\|/.test(l));
    let followups = '';
    try { followups = readFileSync(join(dir, 'follow-ups.md'), 'utf-8'); } catch { /* none seeded */ }
    return { rows, followups, stderr: r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const cells = (row) => row.split('|').map((c) => c.trim());

console.log('\ndedup-tracker — a dropped Status cell date moves to Notes');

ok('a promoted dated status keeps its date in the kept row\'s Notes', () => {
  const { rows, followups } = run([HEADER, SEP,
    `| 1 | 2026-09-01 | Acme | Backend Engineer | 4.5/5 | Evaluated | ❌ | ${REPORT} | first |`,
    `| 2 | 2026-09-02 | Acme | Backend Engineer | 3.0/5 | Applied 2026-09-03 | ❌ | ${REPORT} | second |`,
  ]);
  assert.equal(rows.length, 1);
  assert.equal(cells(rows[0])[6], 'Applied');
  assert.equal(cells(rows[0])[9], 'Applied 2026-09-03; first; second');
  // The follow-up counts from the apply date, not the row's evaluation date.
  assert.match(followups, /next #1 2026-09-10/);
});

ok('the kept row\'s own dated cell is kept when a promotion replaces it', () => {
  const { rows } = run([HEADER, SEP,
    `| 1 | 2026-09-01 | Acme | Backend Engineer | 4.5/5 | Applied 2026-09-03 | ❌ | ${REPORT} | first |`,
    `| 2 | 2026-09-02 | Acme | Backend Engineer | 3.0/5 | **Interview** 2026-09-20 | ❌ | ${REPORT} | second |`,
  ]);
  assert.equal(rows.length, 1);
  assert.equal(cells(rows[0])[6], 'Interview');
  assert.equal(cells(rows[0])[9], 'Applied 2026-09-03; **Interview** 2026-09-20; first; second');
});

// The moved cells keep the merge's score order (kept row first), as one block
// ahead of the existing Notes. Prepending them one at a time reversed it.
ok('two moved dated cells keep the score order', () => {
  const { rows } = run([HEADER, SEP,
    `| 1 | 2026-09-01 | Acme | Backend Engineer | 4.5/5 | Evaluated 2026-09-01 | ❌ | ${REPORT} | first |`,
    `| 2 | 2026-09-02 | Acme | Backend Engineer | 3.0/5 | Interview 2026-09-20 | ❌ | ${REPORT} | |`,
  ]);
  assert.equal(rows.length, 1);
  assert.equal(cells(rows[0])[6], 'Interview');
  assert.equal(cells(rows[0])[9], 'Evaluated 2026-09-01; Interview 2026-09-20; first');
});

ok('three moved dated cells keep the score order', () => {
  const { rows } = run([HEADER, SEP,
    `| 1 | 2026-09-03 | Acme | Backend Engineer | 3.0/5 | Interview 2026-09-20 | ❌ | ${REPORT} | |`,
    `| 2 | 2026-09-01 | Acme | Backend Engineer | 4.5/5 | Evaluated 2026-09-01 | ❌ | ${REPORT} | first |`,
    `| 3 | 2026-09-02 | Acme | Backend Engineer | 4.0/5 | Applied 2026-09-03 | ❌ | ${REPORT} | |`,
  ]);
  assert.equal(rows.length, 1);
  assert.equal(cells(rows[0])[1], '2');
  assert.equal(cells(rows[0])[6], 'Interview');
  assert.equal(cells(rows[0])[9], 'Evaluated 2026-09-01; Applied 2026-09-03; Interview 2026-09-20; first');
});

ok('an apply date already in Notes stays first', () => {
  const { rows } = run([HEADER, SEP,
    `| 1 | 2026-09-01 | Acme | Backend Engineer | 4.5/5 | Evaluated | ❌ | ${REPORT} | Applied 2026-09-04 |`,
    `| 2 | 2026-09-02 | Acme | Backend Engineer | 3.0/5 | Applied 2026-09-03 | ❌ | ${REPORT} | |`,
  ]);
  assert.equal(cells(rows[0])[9], 'Applied 2026-09-04; Applied 2026-09-03');
});

ok('with no Report column, a final report link in Notes stays readable', () => {
  const { rows } = run([
    '| # | Date | Company | Role | Score | Status | PDF | Notes |',
    '|---|---|---|---|---|---|---|---|',
    `| 1 | 2026-09-01 | Acme | Backend Engineer | 4.5/5 | Evaluated | ❌ | applied 2026-09-04 via Easy Apply; Report: ${REPORT} |`,
    '| 2 | 2026-09-02 | Acme | Backend Engineer | 3.0/5 | Discarded 2026-09-10 | ❌ | |',
  ]);
  assert.equal(rows.length, 1);
  assert.equal(cells(rows[0])[8], `applied 2026-09-04 via Easy Apply; Report: ${REPORT}.; Discarded 2026-09-10`);
});

ok('an undated status merges as before', () => {
  const { rows } = run([HEADER, SEP,
    `| 1 | 2026-09-01 | Acme | Backend Engineer | 4.5/5 | Evaluated | ❌ | ${REPORT} | first |`,
    `| 2 | 2026-09-02 | Acme | Backend Engineer | 3.0/5 | Applied | ❌ | ${REPORT} | second |`,
  ]);
  assert.equal(rows.length, 1);
  assert.equal(cells(rows[0])[6], 'Applied');
  assert.equal(cells(rows[0])[9], 'first; second');
});

ok('a removed cell identical to the kept one is not copied to Notes', () => {
  const { rows } = run([HEADER, SEP,
    `| 1 | 2026-09-01 | Acme | Backend Engineer | 4.5/5 | Applied 2026-09-03 | ❌ | ${REPORT} | first |`,
    `| 2 | 2026-09-02 | Acme | Backend Engineer | 3.0/5 | Applied 2026-09-03 | ❌ | ${REPORT} | second |`,
  ]);
  assert.equal(rows.length, 1);
  assert.equal(cells(rows[0])[6], 'Applied 2026-09-03');
  assert.equal(cells(rows[0])[9], 'first; second');
});

ok('with no Notes column, a dated cell keeps the group intact', () => {
  const { rows, stderr } = run([
    '| # | Date | Company | Role | Score | Status | PDF | Report |',
    '|---|---|---|---|---|---|---|---|',
    `| 1 | 2026-09-01 | Acme | Backend Engineer | 4.5/5 | Evaluated | ❌ | ${REPORT} |`,
    `| 2 | 2026-09-02 | Acme | Backend Engineer | 3.0/5 | Applied 2026-09-03 | ❌ | ${REPORT} |`,
  ]);
  assert.equal(rows.length, 2);
  assert.equal(cells(rows[1])[6], 'Applied 2026-09-03');
  assert.match(stderr, /no Notes column to keep the status date/);
});
