// tests/tracker-delete-ambiguous.test.mjs — `tracker.mjs delete --num N` on a
// number that two rows carry removes nothing (#49).
//
// removeRowByNum used to drop every row whose `#` cell matched, so a tracker
// with a duplicated number lost both applications and reported "2 rows" after
// the fact. set-status.mjs fails closed on the same ambiguity (#1704); delete
// now does too, and `--expect-row <trackerRowIdentity hash>` picks one row.
//
// Each case runs the real CLI against its own temp tracker and asserts on the
// bytes left on disk.
import { pass, fail, rmSync, ROOT, NODE } from './helpers.mjs';
import assert from 'node:assert';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { removeRowByNum } from '../tracker.mjs';
import { resolveColumns, parseTrackerRow, trackerRowIdentity } from '../tracker-parse.mjs';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const ACME = '| 42 | 2026-09-01 | Acme | Backend Engineer | 4.2/5 | Evaluated | ❌ | [42](reports/042-acme-2026-09-01.md) | first |';
const BETA = '| 42 | 2026-09-02 | Beta | Data Analyst | 3.9/5 | Interview | ✅ | [43](reports/043-beta-2026-09-02.md) | onsite booked |';
const GAMMA = '| 44 | 2026-09-03 | Gamma | Platform Lead | 4.5/5 | Applied | ✅ | [44](reports/044-gamma-2026-09-03.md) | keep |';
const HEADER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
];
const TRACKER = [...HEADER, ACME, BETA, GAMMA, ''].join('\n');

function identityOf(line) {
  return trackerRowIdentity(parseTrackerRow(line, resolveColumns(HEADER)));
}

function sandbox(fn) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tracker-delete-ambiguous-')));
  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, TRACKER);
  const cli = (...args) => {
    const r = spawnSync(NODE, [join(ROOT, 'tracker.mjs'), 'delete', ...args], {
      encoding: 'utf-8',
      timeout: 30_000,
      env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_TRACKER_DB: join(dir, 'applications.db') },
    });
    return { ...r, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  try { return fn({ tracker, cli }); } finally { rmSync(dir, { recursive: true, force: true }); }
}

ok('delete --num on a duplicated # exits 3, removes nothing, writes no backup', () => sandbox(({ tracker, cli }) => {
  const r = cli('--num', '42');
  assert.equal(r.status, 3, describeSpawn(r));
  assert.match(r.all, /Application #42 is on 2 rows in .*; nothing was removed\./);
  assert.equal(readFileSync(tracker, 'utf-8'), TRACKER, 'the tracker was modified');
  assert.ok(!existsSync(`${tracker}.pre-delete.bak`), 'a backup was written although nothing was deleted');
}));

ok('the refusal lists each row with the --expect-row hash that selects it', () => sandbox(({ cli }) => {
  const r = cli('--num', '42');
  assert.ok(r.all.includes(`--expect-row ${identityOf(ACME)}  2026-09-01  Acme — Backend Engineer`), r.all);
  assert.ok(r.all.includes(`--expect-row ${identityOf(BETA)}  2026-09-02  Beta — Data Analyst`), r.all);
}));

ok('delete --dry-run on a duplicated # is refused the same way', () => sandbox(({ tracker, cli }) => {
  const r = cli('--num', '42', '--dry-run');
  assert.equal(r.status, 3, describeSpawn(r));
  assert.match(r.all, /is on 2 rows/);
  assert.doesNotMatch(r.all, /Would remove/);
  assert.equal(readFileSync(tracker, 'utf-8'), TRACKER);
}));

// With Notes left of #, a pipe typed in the note moves the raw number cell.
ok('a pipe in a Notes column left of # does not hide a duplicate', () => sandbox(({ tracker, cli }) => {
  const content = [
    '| Notes | # | Date | Company | Role | Score | Status | PDF | Report |',
    '|---|---|---|---|---|---|---|---|---|',
    '| fine | 42 | 2026-09-01 | Acme | SRE | 4.0/5 | Applied | ❌ | — |',
    '| C|C++ | 42 | 2026-09-02 | Beta | SRE | 4.1/5 | Applied | ❌ | — |',
    // The note's tail reads 42, but the row is #7.
    '| level | 42 | 7 | 2026-09-03 | Gamma | SRE | 4.2/5 | Applied | ❌ | — |',
    '',
  ].join('\n');
  writeFileSync(tracker, content);
  const r = cli('--num', '42');
  assert.equal(r.status, 3, describeSpawn(r));
  assert.match(r.all, /Application #42 is on 2 rows in/);
  assert.doesNotMatch(r.all, /Gamma/);
  assert.equal(readFileSync(tracker, 'utf-8'), content);
}));

ok('a # cell that only starts with the number is not that number', () => sandbox(({ tracker, cli }) => {
  const odd = GAMMA.replace('| 44 |', '| 42abc |');
  const content = [...HEADER, odd, ''].join('\n');
  writeFileSync(tracker, content);
  const miss = cli('--num', '42');
  assert.equal(miss.status, 1, describeSpawn(miss));
  assert.match(miss.all, /No application numbered 42 in/);
  assert.equal(readFileSync(tracker, 'utf-8'), content);
  // It doesn't make a valid #42 ambiguous either.
  writeFileSync(tracker, [...HEADER, ACME, odd, ''].join('\n'));
  const hit = cli('--num', '42');
  assert.equal(hit.status, 0, describeSpawn(hit));
  assert.equal(readFileSync(tracker, 'utf-8'), content);
}));

ok('--expect-row deletes only the row it names', () => sandbox(({ tracker, cli }) => {
  const r = cli('--num', '42', '--expect-row', identityOf(BETA));
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(readFileSync(tracker, 'utf-8'), [...HEADER, ACME, GAMMA, ''].join('\n'));
  assert.equal(readFileSync(`${tracker}.pre-delete.bak`, 'utf-8'), TRACKER, 'the backup is not the pre-delete tracker');
  assert.match(r.all, /report file may now be orphaned — \[43\]\(reports\/043-beta-2026-09-02\.md\)/);
}));

ok('--expect-row --dry-run previews the named row and writes nothing', () => sandbox(({ tracker, cli }) => {
  const r = cli('--num', '42', '--expect-row', identityOf(ACME), '--dry-run');
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.all, /Would remove application 42/);
  assert.match(r.all, /\(report file would be orphaned: \[42\]\(reports\/042-acme-2026-09-01\.md\)\)/);
  assert.ok(r.all.includes(`(row identity: ${identityOf(ACME)})`), 'the preview does not name the row it would delete');
  assert.equal(readFileSync(tracker, 'utf-8'), TRACKER);
}));

ok('an --expect-row that matches no row carrying the number exits 3 and removes nothing', () => sandbox(({ tracker, cli }) => {
  const r = cli('--num', '42', '--expect-row', identityOf(GAMMA));
  assert.equal(r.status, 3, describeSpawn(r));
  assert.match(r.all, /matches --expect-row; the row changed since review/);
  assert.equal(readFileSync(tracker, 'utf-8'), TRACKER);
}));

ok('--expect-row on a unique # still refuses a row that changed since review', () => sandbox(({ tracker, cli }) => {
  const stale = identityOf(GAMMA.replace('| keep |', '| old note |'));
  const r = cli('--num', '44', '--expect-row', stale);
  assert.equal(r.status, 3, describeSpawn(r));
  assert.equal(readFileSync(tracker, 'utf-8'), TRACKER);
}));

ok('two rows that differ only in Status are still ambiguous under --expect-row', () => sandbox(({ tracker, cli }) => {
  const twin = ACME.replace('| Evaluated |', '| Applied |');
  // BETA carries #42 too, so the total (3) is not the count the hash matches (2).
  const content = [...HEADER, ACME, twin, BETA, ''].join('\n');
  writeFileSync(tracker, content);
  const r = cli('--num', '42', '--expect-row', identityOf(ACME));
  assert.equal(r.status, 3, describeSpawn(r));
  assert.match(r.all, /Application #42 is on 3 rows in .*; nothing was removed\./);
  assert.match(r.all, /2 of them match --expect-row \(they differ only in Status\)/);
  assert.equal(readFileSync(tracker, 'utf-8'), content);
}));

ok('a malformed --expect-row is a usage error', () => sandbox(({ tracker, cli }) => {
  const r = cli('--num', '42', '--expect-row', 'abc');
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.all, /--expect-row expects a lowercase SHA-256 hash/);
  assert.equal(readFileSync(tracker, 'utf-8'), TRACKER);
}));

ok('a number too long for Number() deletes only its own row', () => {
  const long = GAMMA.replace('| 44 |', '| 9007199254740992 |');
  const content = [...HEADER, long, ''].join('\n');
  assert.equal(removeRowByNum(content, '9007199254740993').removed, false);
  assert.equal(removeRowByNum(content, '9007199254740992').removed, true);
  assert.equal(removeRowByNum([...HEADER, GAMMA, ''].join('\n'), '044').removed, true);
});

ok('a unique # still deletes without --expect-row', () => sandbox(({ tracker, cli }) => {
  const r = cli('--num', '44');
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(readFileSync(tracker, 'utf-8'), [...HEADER, ACME, BETA, ''].join('\n'));
}));

// A contact logged against #42 still belongs to the row left carrying #42, so
// deleting one duplicate must not call it orphaned. Deleting the last #42 does.
ok('the orphaned follow-ups notice waits until no row carries the number', () => sandbox(({ tracker, cli }) => {
  writeFileSync(join(dirname(tracker), 'contacts.tsv'), 'Jo Lee\tBeta\trecruiter\t\t\t\t\t42\t\n');
  const orphaned = /will belong to no application/;
  const preview = cli('--num', '42', '--expect-row', identityOf(ACME), '--dry-run');
  assert.equal(preview.status, 0, describeSpawn(preview));
  assert.doesNotMatch(preview.all, orphaned);
  const first = cli('--num', '42', '--expect-row', identityOf(ACME));
  assert.equal(first.status, 0, describeSpawn(first));
  assert.doesNotMatch(first.all, orphaned);
  const last = cli('--num', '42');
  assert.equal(last.status, 0, describeSpawn(last));
  assert.match(last.all, /1 contact for #42 .* will belong to no application/);
}));
