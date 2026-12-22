// tests/set-status-undo-followup-pin.test.mjs — --undo of a move into Applied
// takes back the follow-up pin that move seeded.
//
// Before this, the pin stayed. A later move into Applied then found it,
// reported `already-seeded`, and kept the old date. Only a pin the seeder could
// have written goes: no note, set on or after the undone move, due on the
// cadence default from that move. Logged follow-ups, pins with a note, chosen
// dates, older pins and other rows' pins stay.
//
// Run:  node --test tests/set-status-undo-followup-pin.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { retractSeededPin } from '../followup-seed.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// A developer shell may point these at real files. The child must not.
const CLEARED = [
  'CAREER_OPS_DATA_DIR', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_SCAN_HISTORY',
  'CAREER_OPS_PORTALS', 'CAREER_OPS_PROFILE', 'CAREER_OPS_REPORTS', 'CAREER_OPS_CV',
  'CAREER_OPS_JDS', 'CAREER_OPS_ADDITIONS', 'CAREER_OPS_ACTIVITY_DIR',
  'CAREER_OPS_FOLLOWUPS_LOCK',
];

function sandbox({ status = 'Evaluated', notes = '', ledger = null, followups = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-undo-pin-'));
  mkdirSync(join(dir, 'data'));
  const tracker = join(dir, 'data', 'applications.md');
  const followupsPath = join(dir, 'data', 'follow-ups.md');
  writeFileSync(tracker, [
    '# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    `| 7 | 2026-02-01 | Acme | Backend Engineer | 4.4/5 | ${status} | ❌ | | ${notes} |`, '',
  ].join('\n'));
  if (ledger) writeFileSync(join(dir, 'data', 'status-log.tsv'), ledger);
  if (followups) writeFileSync(followupsPath, followups);
  const run = (args, extraEnv = {}) => {
    const env = { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: followupsPath, ...extraEnv };
    for (const name of CLEARED) env[name] = '';
    return spawnSync(process.execPath, [join(ROOT, 'set-status.mjs'), ...args], { cwd: ROOT, encoding: 'utf-8', timeout: 30_000, env });
  };
  const followupsText = () => (existsSync(followupsPath) ? readFileSync(followupsPath, 'utf-8') : '');
  const pins = (num) => followupsText().split('\n').filter((l) => l.startsWith(`- next #${num} `));
  return { dir, run, followupsText, pins, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const LOGGED = [
  '# Follow-ups', '',
  '| num | appNum | date | company | role | channel | contact | notes |',
  '|---|---|---|---|---|---|---|---|',
  '| 1 | 7 | 2026-02-04 | Acme | Backend Engineer | email | jane@acme.test | first nudge |',
].join('\n');

test('undo of a move into Applied removes the seeded pin, so re-applying seeds a fresh one', () => {
  const s = sandbox();
  try {
    assert.equal(s.run(['--row', '7', 'Applied']).status, 0);
    assert.equal(s.pins(7).length, 1);
    const r = s.run(['--row', '7', '--undo', '--json']);
    assert.equal(r.status, 0, describeSpawn(r));
    const out = JSON.parse(r.stdout);
    assert.equal(out.followupRetracted.retracted, true);
    assert.equal(out.followupRetracted.pins.length, 1);
    assert.deepEqual(s.pins(7), []);
    const again = s.run(['--row', '7', 'Applied', '--json']);
    assert.equal(again.status, 0, describeSpawn(again));
    assert.equal(JSON.parse(again.stdout).followupSeeded.seeded, true);
    assert.equal(s.pins(7).length, 1);
  } finally { s.cleanup(); }
});

test('undo keeps logged follow-ups and every pin the seeder did not write for that move', () => {
  const s = sandbox({
    status: 'Applied',
    ledger: '7\t2026-02-03\tEvaluated\tApplied\tset-status\t\n',
    followups: [
      LOGGED,
      '- next #7 2026-02-08 (set 2026-02-01)',
      '- next #7 2026-02-10',
      '- next #7 2026-02-10 (set 2026-02-03)',
      '- next #7 2026-02-24 (set 2026-02-04)',
      '- next #7 2026-02-10 (set 2026-02-05) — recruiter asked for Friday',
      '- next #8 2026-02-10 (set 2026-02-03)',
      '',
    ].join('\n'),
  });
  try {
    const r = s.run(['--row', '7', '--undo', '--json']);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.deepEqual(JSON.parse(r.stdout).followupRetracted, { retracted: true, pins: ['- next #7 2026-02-10 (set 2026-02-03)'] });
    assert.deepEqual(s.pins(7), [
      '- next #7 2026-02-08 (set 2026-02-01)',
      '- next #7 2026-02-10',
      '- next #7 2026-02-24 (set 2026-02-04)',
      '- next #7 2026-02-10 (set 2026-02-05) — recruiter asked for Friday',
    ]);
    assert.equal(s.pins(8).length, 1);
    assert.match(s.followupsText(), /\| 1 \| 7 \| 2026-02-04 \|/);
  } finally { s.cleanup(); }
});

test('undo removes a pin seeded from an Applied date in the notes', () => {
  const s = sandbox({
    status: 'Applied',
    notes: 'Applied 2026-01-30',
    ledger: '7\t2026-02-03\tEvaluated\tApplied\tset-status\t\n',
    followups: '- next #7 2026-02-06 (set 2026-02-03)\n',
  });
  try {
    const r = s.run(['--row', '7', '--undo', '--json']);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(JSON.parse(r.stdout).followupRetracted.retracted, true);
    assert.deepEqual(s.pins(7), []);
  } finally { s.cleanup(); }
});

test('the removal keeps the pin when the row is Applied again by the time it runs', async () => {
  const followups = '- next #7 2026-02-10 (set 2026-02-03)\n';
  const s = sandbox({ status: 'Applied', followups });
  try {
    const result = await retractSeededPin(7, {
      since: '2026-02-03',
      trackerPath: join(s.dir, 'data', 'applications.md'),
      followupsPath: join(s.dir, 'data', 'follow-ups.md'),
      profilePath: join(s.dir, 'config', 'profile.yml'),
      lockDir: join(s.dir, 'followups.lock'),
    });
    assert.deepEqual(result, { retracted: false, pins: [], reason: 'applied-again' });
    assert.equal(s.followupsText(), followups);
  } finally { s.cleanup(); }
});

// A move into Applied, then an undo stopped after the retraction was logged.
function stoppedUndo(earlier = '') {
  const s = sandbox({ status: 'Evaluated', ledger: earlier || null });
  assert.equal(s.run(['--row', '7', 'Applied']).status, 0);
  const pin = s.followupsText();
  assert.equal(s.run(['--row', '7', '--undo']).status, 0);
  writeFileSync(join(s.dir, 'data', 'follow-ups.md'), pin);
  return { ...s, log: () => readFileSync(join(s.dir, 'data', 'status-log.tsv'), 'utf-8') };
}

test('repeating an undo that was stopped before the pin removal removes the pin', () => {
  const s = stoppedUndo();
  try {
    assert.equal(s.pins(7).length, 1);
    const log = s.log();
    const preview = s.run(['--row', '7', '--undo', '--dry-run', '--json']);
    assert.equal(preview.status, 0, describeSpawn(preview));
    assert.equal(s.pins(7).length, 1);
    const r = s.run(['--row', '7', '--undo', '--json']);
    assert.equal(r.status, 0, describeSpawn(r));
    const out = JSON.parse(r.stdout);
    assert.equal(out.changed, false);
    assert.equal(out.newStatus, 'Evaluated');
    assert.equal(out.followupRetracted.retracted, true);
    assert.deepEqual(s.pins(7), []);
    assert.equal(s.log(), log);
    const again = s.run(['--row', '7', '--undo', '--json']);
    assert.equal(JSON.parse(again.stdout).code, 'nothing-to-undo');
  } finally { s.cleanup(); }
});

test('finishing a stopped undo does not step back an earlier change', () => {
  const s = stoppedUndo('7\t2026-02-02\tSKIP\tEvaluated\tset-status\t\n');
  try {
    const r = s.run(['--row', '7', '--undo', '--json']);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(JSON.parse(r.stdout).newStatus, 'Evaluated');
    assert.deepEqual(s.pins(7), []);
    const next = s.run(['--row', '7', '--undo', '--json']);
    assert.equal(next.status, 0, describeSpawn(next));
    assert.equal(JSON.parse(next.stdout).newStatus, 'SKIP');
  } finally { s.cleanup(); }
});

test('finishing a stopped undo still honours the review guards', () => {
  const s = stoppedUndo();
  try {
    const r = s.run(['--row', '7', '--undo', '--expect-row', '0'.repeat(64), '--json']);
    assert.equal(r.status, 3, describeSpawn(r));
    assert.equal(JSON.parse(r.stdout).code, 'row-changed');
    assert.equal(s.pins(7).length, 1);
  } finally { s.cleanup(); }
});

test('finishing a stopped undo checks the reviewed status', () => {
  const s = stoppedUndo();
  try {
    const r = s.run(['--row', '7', '--undo', '--expect-status', 'Interview', '--json']);
    assert.equal(r.status, 3, describeSpawn(r));
    assert.equal(JSON.parse(r.stdout).code, 'status-changed');
    assert.equal(s.pins(7).length, 1);
    // A page that still shows the undone status is retrying the same undo.
    const retry = s.run(['--row', '7', '--undo', '--expect-status', 'Applied', '--json']);
    assert.equal(retry.status, 0, describeSpawn(retry));
    assert.deepEqual(s.pins(7), []);
  } finally { s.cleanup(); }
});

test('a row that moved on after a stopped undo keeps its pin', () => {
  const s = stoppedUndo();
  try {
    const tracker = join(s.dir, 'data', 'applications.md');
    writeFileSync(tracker, readFileSync(tracker, 'utf-8').replace('| Evaluated |', '| Interview |'));
    const log = s.log();
    const r = s.run(['--row', '7', '--undo', '--json']);
    assert.equal(r.status, 2, describeSpawn(r));
    assert.equal(JSON.parse(r.stdout).code, 'nothing-to-undo');
    assert.equal(s.pins(7).length, 1);
    assert.equal(s.log(), log);
  } finally { s.cleanup(); }
});

test('a repeat that cannot read the pin stops instead of stepping back an earlier change', () => {
  const s = stoppedUndo('7\t2026-02-02\tSKIP\tEvaluated\tset-status\t\n');
  try {
    const log = s.log();
    const broken = join(s.dir, 'data', 'follow-ups-dir');
    mkdirSync(broken);
    const r = s.run(['--row', '7', '--undo', '--json'], { CAREER_OPS_FOLLOWUPS: broken });
    assert.equal(r.status, 1, describeSpawn(r));
    assert.equal(JSON.parse(r.stdout).code, 'undo-not-finished');
    assert.equal(s.log(), log);
  } finally { s.cleanup(); }
});

test('an undo stopped before the retraction still removes the pin when repeated', () => {
  // The first run had put the old cell's text at the front of Notes; the pin
  // was set from the Applied date behind it.
  for (const [notes, due] of [
    ['', '2026-02-10'],
    ['Applied 2026-01-30 via portal; Applied 2026-01-28', '2026-02-04'],
    ['Applied 2026-01-30; via portal; Applied 2026-01-28', '2026-02-04'],
  ]) {
    const s = sandbox({
      status: 'Evaluated', notes, ledger: '7\t2026-02-03\tEvaluated\tApplied\tset-status\t\n',
      followups: `- next #7 ${due} (set 2026-02-03)\n`,
    });
    try {
      const r = s.run(['--row', '7', '--undo', '--json']);
      assert.equal(r.status, 0, describeSpawn(r));
      const out = JSON.parse(r.stdout);
      assert.equal(out.changed, false);
      assert.equal(out.statusLogged, true);
      assert.deepEqual(s.pins(7), [], notes);
    } finally { s.cleanup(); }
  }
});

test('undo --dry-run reports the pin it would remove and writes nothing', () => {
  const followups = `${LOGGED}\n- next #7 2026-02-10 (set 2026-02-03)\n`;
  const s = sandbox({ status: 'Applied', ledger: '7\t2026-02-03\tEvaluated\tApplied\tset-status\t\n', followups });
  try {
    const r = s.run(['--row', '7', '--undo', '--dry-run', '--json']);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(JSON.parse(r.stdout).followupRetracted.retracted, true);
    assert.equal(s.followupsText(), followups);
  } finally { s.cleanup(); }
});

test('undo that leaves the row Applied, or of a move out of Applied, keeps the pin', () => {
  const pin = '- next #7 2026-02-10 (set 2026-02-03)\n';
  for (const [status, ledger] of [
    ['Applied', '7\t2026-02-03\tEvaluated\tApplied\tset-status\t\n7\t2026-02-05\tApplied\tApplied\tweb\t\n'],
    ['Responded', '7\t2026-02-03\tEvaluated\tApplied\tset-status\t\n7\t2026-02-05\tApplied\tResponded\tset-status\t\n'],
  ]) {
    const s = sandbox({ status, ledger, followups: pin });
    try {
      const r = s.run(['--row', '7', '--undo', '--json']);
      assert.equal(r.status, 0, describeSpawn(r));
      assert.equal(JSON.parse(r.stdout).followupRetracted, undefined);
      assert.equal(s.followupsText(), pin);
    } finally { s.cleanup(); }
  }
});

test('a failed pin removal does not fail the undo', () => {
  const s = sandbox({ status: 'Applied', ledger: '7\t2026-02-03\tEvaluated\tApplied\tset-status\t\n' });
  try {
    // A directory where the follow-ups file should be: reading it throws.
    const broken = join(s.dir, 'data', 'follow-ups-dir');
    mkdirSync(broken);
    const r = s.run(['--row', '7', '--undo', '--json'], { CAREER_OPS_FOLLOWUPS: broken });
    assert.equal(r.status, 0, describeSpawn(r));
    const out = JSON.parse(r.stdout);
    assert.equal(out.newStatus, 'Evaluated');
    assert.equal(out.followupRetracted.retracted, false);
    assert.equal(out.followupRetracted.reason, 'error');
  } finally { s.cleanup(); }
});
