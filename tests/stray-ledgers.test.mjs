// tests/stray-ledgers.test.mjs — follow-ups and contacts now follow the
// tracker's folder (#9088), so a ledger an older layout wrote goes unread.
// strayLedgers() names each one, and doctor and verify-pipeline warn about it
// without moving anything.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';
import { strayLedgers } from '../path-resolver.mjs';

const TRACKER = '# Applications Tracker\n\n'
  + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
  + '|---|---|---|---|---|---|---|---|---|\n'
  + '| 1 | 2026-10-01 | Acme Inc | Platform Engineer | 4.2/5 | Evaluated | ❌ | — | |\n';
const LANES = ['CAREER_OPS_TRACKER', 'CAREER_OPS_FOLLOWUPS', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_SCAN_HISTORY'];

/** A data root with a tracker in elsewhere/ and the old ledgers left in data/. */
function movedTracker() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'stray-ledgers-')));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'elsewhere'));
  writeFileSync(join(root, 'elsewhere', 'applications.md'), TRACKER);
  writeFileSync(join(root, 'data', 'follow-ups.md'), '- next #1 2026-10-20 (set 2026-10-13)\n');
  writeFileSync(join(root, 'data', 'contacts.tsv'), 'name\tapp\nAda\t1\n');
  return root;
}

/** Runs fn with only the named lane variables set. */
function withLanes(lanes, fn) {
  const saved = Object.fromEntries(LANES.map((k) => [k, process.env[k]]));
  for (const k of LANES) delete process.env[k];
  Object.assign(process.env, lanes);
  try { return fn(); } finally {
    for (const k of LANES) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

function run(script, args, root, lanes) {
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PROFILE: '', ...lanes };
  for (const k of LANES) if (!(k in lanes)) env[k] = '';
  return spawnSync(NODE, [join(ROOT, script), ...args], { cwd: ROOT, env, encoding: 'utf8' });
}

test('a moved tracker reports the data/ ledgers it no longer reads', () => {
  const root = movedTracker();
  try {
    const found = withLanes({ CAREER_OPS_TRACKER: join(root, 'elsewhere', 'applications.md') }, () => strayLedgers(root));
    assert.deepEqual(found, [
      { name: 'contacts.tsv', stray: join(root, 'data', 'contacts.tsv'), resolved: join(root, 'elsewhere', 'contacts.tsv') },
      { name: 'follow-ups.md', stray: join(root, 'data', 'follow-ups.md'), resolved: join(root, 'elsewhere', 'follow-ups.md') },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the default layout reports nothing', () => {
  const root = movedTracker();
  try {
    assert.deepEqual(withLanes({}, () => strayLedgers(root)), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a tracker reached through a symlinked data/ does not report its own ledgers', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'stray-ledgers-')));
  try {
    mkdirSync(join(root, 'real-data'));
    symlinkSync(join(root, 'real-data'), join(root, 'data'), 'junction');
    writeFileSync(join(root, 'real-data', 'applications.md'), TRACKER);
    writeFileSync(join(root, 'real-data', 'follow-ups.md'), '- next #1 2026-10-20 (set 2026-10-13)\n');
    writeFileSync(join(root, 'real-data', 'contacts.tsv'), 'name\tapp\nAda\t1\n');
    const found = withLanes({ CAREER_OPS_TRACKER: join(root, 'data', 'applications.md') }, () => strayLedgers(root));
    assert.deepEqual(found, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a legacy root-level follow-up log is reported', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'stray-ledgers-')));
  try {
    writeFileSync(join(root, 'follow-ups.md'), '- next #1 2026-10-20 (set 2026-10-13)\n');
    assert.deepEqual(withLanes({}, () => strayLedgers(root)),
      [{ name: 'follow-ups.md', stray: join(root, 'follow-ups.md'), resolved: join(root, 'data', 'follow-ups.md') }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an explicit CAREER_OPS_FOLLOWUPS reports no stray follow-up log', () => {
  const root = movedTracker();
  try {
    const found = withLanes({
      CAREER_OPS_TRACKER: join(root, 'elsewhere', 'applications.md'),
      CAREER_OPS_FOLLOWUPS: join(root, 'elsewhere', 'lane-follow-ups.md'),
    }, () => strayLedgers(root));
    assert.deepEqual(found.map((f) => f.stray), [join(root, 'data', 'contacts.tsv')]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('doctor --json and verify-pipeline warn about each stray ledger', () => {
  const root = movedTracker();
  const lanes = { CAREER_OPS_TRACKER: join(root, 'elsewhere', 'applications.md') };
  try {
    const doctor = run('doctor.mjs', ['--json'], root, lanes);
    const warning = JSON.parse(doctor.stdout).warnings.find((w) => w.includes('no longer read'));
    assert.ok(warning, `doctor --json carried no stray-ledger warning: ${doctor.stdout.slice(0, 400)}`);
    for (const name of ['contacts.tsv', 'follow-ups.md']) {
      assert.ok(warning.includes(join(root, 'data', name)), `doctor did not name data/${name}: ${warning}`);
    }

    const verify = run('verify-pipeline.mjs', [], root, lanes);
    for (const name of ['contacts.tsv', 'follow-ups.md']) {
      assert.ok(verify.stdout.includes(`${join(root, 'data', name)} is no longer read: this tracker's ledger is ${join(root, 'elsewhere', name)}`),
        `verify-pipeline did not warn about data/${name}: ${verify.stdout.slice(-1500)}`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('close-stale --confirm refuses while a stray follow-up log may hold a pin', () => {
  const root = movedTracker();
  const tracker = join(root, 'elsewhere', 'applications.md');
  writeFileSync(tracker, TRACKER.replace('| Evaluated |', '| Applied |').replace('2026-10-01', '2026-01-01'));
  try {
    const before = readFileSync(tracker, 'utf8');
    const r = run('close-stale.mjs', ['--confirm', '--today', '2026-10-24'], root, { CAREER_OPS_TRACKER: tracker });
    assert.equal(r.status, 2, `close-stale --confirm exited ${r.status}: ${r.stderr}`);
    assert.ok(r.stderr.includes(`${join(root, 'data', 'follow-ups.md')} is no longer read`), r.stderr);
    assert.equal(readFileSync(tracker, 'utf8'), before, 'the tracker was written');

    const dry = run('close-stale.mjs', ['--today', '2026-10-24'], root, { CAREER_OPS_TRACKER: tracker });
    assert.equal(dry.status, 0, `the dry run exited ${dry.status}: ${dry.stderr}`);
    assert.ok(dry.stdout.includes(`${join(root, 'data', 'follow-ups.md')} is no longer read`), dry.stdout);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('dedup-tracker keeps follow-up and contact moves pending while stray ledgers exist', () => {
  const root = movedTracker();
  const tracker = join(root, 'elsewhere', 'applications.md');
  writeFileSync(tracker, ['# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 7 | 2026-10-01 | Acme | Platform Engineer | 4.5/5 | Evaluated | ❌ | [40](reports/040-acme.md) |  |',
    '| 9 | 2026-01-02 | Acme | Platform Engineer | 4.0/5 | Applied | ❌ | [40](reports/040-acme.md) |  |',
    ''].join('\n'));
  const resolvedLog = join(root, 'elsewhere', 'follow-ups.md');
  const resolvedContacts = join(root, 'elsewhere', 'contacts.tsv');
  const contact = (num) => `Ada\tAcme\tRecruiter\t\t\t\t\t${num}\t\n`;
  writeFileSync(resolvedLog, '# Follow-ups\n');
  writeFileSync(resolvedContacts, contact(9));
  try {
    const r = run('dedup-tracker.mjs', [], root, { CAREER_OPS_TRACKER: tracker });
    assert.equal(r.status, 0, `dedup-tracker exited ${r.status}: ${r.stderr}`);
    assert.doesNotMatch(readFileSync(resolvedLog, 'utf8'), /moved #9/, 'a redirect was recorded for a row with no entries');
    assert.equal(readFileSync(resolvedContacts, 'utf8'), contact(7), 'the ledger in use still names the removed row');
    assert.doesNotMatch(readFileSync(resolvedLog, 'utf8'), /next #7/, 'a pin was seeded over the history still to come');
    assert.match(r.stderr, /no follow-up was scheduled for #7/);
    const pendingPath = join(root, 'elsewhere', '.dedup-pending-moves.json');
    assert.ok(existsSync(pendingPath), `no pending moves kept: ${r.stderr}`);
    const pending = JSON.parse(readFileSync(pendingPath, 'utf8'));
    assert.deepEqual(pending.followups, [{ from: 9, to: 7 }]);
    assert.deepEqual(pending.contacts, [{ from: 9, to: 7 }], 'the contact move was dropped');

    // The user merges the old log and deletes both: the next run finishes the
    // move, and the kept row has the removed row's pin.
    writeFileSync(resolvedLog, '# Follow-ups\n- next #9 2026-10-20 (set 2026-10-13)\n');
    rmSync(join(root, 'data', 'follow-ups.md'));
    rmSync(join(root, 'data', 'contacts.tsv'));
    const again = run('dedup-tracker.mjs', [], root, { CAREER_OPS_TRACKER: tracker });
    assert.equal(again.status, 0, again.stderr);
    assert.match(readFileSync(resolvedLog, 'utf8'), /moved #9 → #7/);
    assert.ok(!existsSync(pendingPath), 'the finished moves are still pending');
    assert.doesNotMatch(again.stderr, /has no follow-up/, 'the inherited pin was not seen');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a finished follow-up move that brings no pin says the kept row has none', () => {
  const root = movedTracker();
  const tracker = join(root, 'elsewhere', 'applications.md');
  const log = join(root, 'elsewhere', 'follow-ups.md');
  writeFileSync(tracker, TRACKER.replace('| 1 |', '| 7 |').replace('| Evaluated |', '| Applied |'));
  writeFileSync(join(root, 'elsewhere', '.dedup-pending-moves.json'),
    JSON.stringify({ contacts: [], followups: [{ from: 9, to: 7 }], salary: [], interviews: [] }));
  rmSync(join(root, 'data', 'follow-ups.md'));
  try {
    const lanes = { CAREER_OPS_TRACKER: tracker };
    const r = run('dedup-tracker.mjs', [], root, lanes);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /#7 is Applied and has no follow-up/);
    assert.ok(!existsSync(log), 'dedup-tracker seeded a pin the user may have removed');

    // The command it names works.
    const fix = run('set-status.mjs', ['--row', '7', 'Applied', '--repair-followup'], root, lanes);
    assert.equal(fix.status, 0, fix.stderr);
    assert.match(readFileSync(log, 'utf8'), /next #7 /);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an unreadable contacts ledger does not stop work on the follow-up log', { skip: process.platform === 'win32' }, () => {
  const root = movedTracker();
  const tracker = join(root, 'elsewhere', 'applications.md');
  writeFileSync(tracker, TRACKER.replace('| Evaluated |', '| Applied |').replace('2026-10-01', '2026-01-01'));
  rmSync(join(root, 'data', 'follow-ups.md'));
  rmSync(join(root, 'data', 'contacts.tsv'));
  symlinkSync('contacts.tsv', join(root, 'data', 'contacts.tsv'));
  try {
    const r = run('close-stale.mjs', ['--confirm', '--today', '2026-10-24'], root, { CAREER_OPS_TRACKER: tracker });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(tracker, 'utf8'), /\| Discarded \|/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('doctor --target reads the named checkout, not this shell\'s tracker', () => {
  const root = movedTracker();
  try {
    const r = run('doctor.mjs', ['--json', '--target', root], root, { CAREER_OPS_TRACKER: join(root, 'elsewhere', 'applications.md') });
    const { warnings } = JSON.parse(r.stdout);
    assert.ok(!warnings.some((w) => /no longer read/.test(w)), JSON.stringify(warnings));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('doctor --json reports a ledger it cannot inspect as a warning', { skip: process.platform === 'win32' }, () => {
  const root = movedTracker();
  try {
    rmSync(join(root, 'data', 'contacts.tsv'));
    symlinkSync('contacts.tsv', join(root, 'data', 'contacts.tsv'));
    const r = run('doctor.mjs', ['--json'], root, { CAREER_OPS_TRACKER: join(root, 'elsewhere', 'applications.md') });
    assert.ok(r.stdout.trim().startsWith('{'), `no JSON: ${r.stderr}`);
    const { warnings } = JSON.parse(r.stdout);
    assert.ok(warnings.some((w) => /Could not look for unread.*ELOOP/.test(w)), JSON.stringify(warnings));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('doctor reports an inbox it cannot resolve as a failed check and finishes', { skip: process.platform === 'win32' }, () => {
  const root = movedTracker();
  try {
    symlinkSync('pipeline.md', join(root, 'data', 'pipeline.md'));
    const r = run('doctor.mjs', [], root, {});
    assert.match(r.stdout, /✗ data\/pipeline\.md could not be read: ELOOP/, r.stderr);
    assert.match(r.stdout, /Result: \d+ issues? found/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('verify-pipeline names a stray ledger before the tracker exists', () => {
  const root = movedTracker();
  try {
    const lanes = { CAREER_OPS_TRACKER: join(root, 'elsewhere', 'applications.md') };
    rmSync(lanes.CAREER_OPS_TRACKER);
    const r = run('verify-pipeline.mjs', [], root, lanes);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /No applications\.md found/);
    for (const name of ['follow-ups.md', 'contacts.tsv']) {
      assert.ok(r.stdout.includes(`${join(root, 'data', name)} is no longer read`), r.stdout);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('doctor ignores a tracker only .env names: the ledger scripts never load it', () => {
  const root = movedTracker();
  try {
    writeFileSync(join(root, '.env'), `CAREER_OPS_TRACKER=${join(root, 'elsewhere', 'applications.md')}\n`);
    // Unset, not blank: dotenv leaves a variable that exists alone.
    const env = { ...process.env, CAREER_OPS_ROOT: root };
    for (const k of [...LANES, 'CAREER_OPS_CLI', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_PROFILE']) delete env[k];
    for (const args of [['--json'], []]) {
      const r = spawnSync(NODE, [join(ROOT, 'doctor.mjs'), ...args], { cwd: ROOT, env, encoding: 'utf8' });
      assert.ok(r.stdout.trim(), r.stderr);
      assert.doesNotMatch(r.stdout, /no longer read/, `doctor ${args.join(' ')}`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('no advice deletes a ledger that may be another tracker\'s', () => {
  const root = movedTracker();
  const tracker = join(root, 'elsewhere', 'applications.md');
  const stray = join(root, 'data', 'contacts.tsv');
  writeFileSync(join(root, 'elsewhere', '.dedup-pending-moves.json'),
    JSON.stringify({ contacts: [{ from: 9, to: 1 }], followups: [], salary: [], interviews: [] }));
  try {
    const lanes = { CAREER_OPS_TRACKER: tracker };
    const { warnings } = JSON.parse(run('doctor.mjs', ['--json'], root, lanes).stdout);
    assert.ok(warnings.some((w) => w.includes(`otherwise keep ${stray}`)), JSON.stringify(warnings));
    const dedup = run('dedup-tracker.mjs', [], root, lanes);
    assert.match(dedup.stderr, /contacts\.tsv is no longer read; if it belongs to this tracker.*otherwise keep it/);
    // The default tracker reads data/contacts.tsv, so moving it hides them there.
    const verify = run('verify-pipeline.mjs', [], root, lanes);
    assert.match(verify.stdout, /contacts\.tsv belongs to this tracker.*otherwise keep it/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('followup-cadence names a follow-up log it does not read, on stderr only', () => {
  const root = movedTracker();
  try {
    const lanes = { CAREER_OPS_TRACKER: join(root, 'elsewhere', 'applications.md') };
    const r = run('followup-cadence.mjs', [], root, lanes);
    assert.equal(r.status, 0, r.stderr);
    JSON.parse(r.stdout);
    assert.ok(r.stderr.includes(`${join(root, 'data', 'follow-ups.md')} is not read`), r.stderr);
    const own = run('followup-cadence.mjs', [], root, { ...lanes, CAREER_OPS_FOLLOWUPS: join(root, 'own.md') });
    assert.doesNotMatch(own.stderr, /is not read/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// chmod does not bind root, and Windows has no such mode.
const noModes = process.platform === 'win32' || process.getuid?.() === 0;

test('an unreadable data/ is an error, not "no stray ledger"', { skip: noModes }, () => {
  const root = movedTracker();
  const tracker = join(root, 'elsewhere', 'applications.md');
  const lane = join(root, 'lane.md');
  const state = join(root, 'elsewhere', 'state.tsv');
  writeFileSync(tracker, TRACKER.replace('| Evaluated |', '| Applied |').replace('2026-10-01', '2026-01-01'));
  writeFileSync(lane, '# Pipeline\n\n## Pending\n');
  writeFileSync(state, '');
  chmodSync(join(root, 'data'), 0o000);
  try {
    const before = readFileSync(tracker, 'utf8');
    const closed = run('close-stale.mjs', ['--confirm', '--today', '2026-10-24'], root, { CAREER_OPS_TRACKER: tracker });
    assert.equal(closed.status, 2, closed.stderr);
    assert.match(closed.stderr, /--confirm refused: .*EACCES/);
    assert.equal(readFileSync(tracker, 'utf8'), before, 'the tracker was written');

    // A named inbox never needs data/.
    const synced = run('sync-batch-input.mjs', ['--dry-run', '--input', join(root, 'input.tsv'), '--state', state], root, { CAREER_OPS_PIPELINE: lane });
    assert.doesNotMatch(synced.stderr, /EACCES/);
    assert.equal(synced.status, 0, synced.stderr);
  } finally {
    chmodSync(join(root, 'data'), 0o755);
    rmSync(root, { recursive: true, force: true });
  }
});
