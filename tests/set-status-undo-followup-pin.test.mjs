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
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, renameSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';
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

test('undo looks for the pin in the log the seed was written to when the tracker is at the legacy root', () => {
  const s = sandbox();
  try {
    // A root-level tracker keeps its follow-ups in data/ (#9088), not beside it.
    renameSync(join(s.dir, 'data', 'applications.md'), join(s.dir, 'applications.md'));
    const legacy = { CAREER_OPS_TRACKER: '', CAREER_OPS_FOLLOWUPS: '' };
    const applied = s.run(['--row', '7', 'Applied'], legacy);
    assert.equal(applied.status, 0, describeSpawn(applied));
    assert.equal(s.pins(7).length, 1);
    const undo = s.run(['--row', '7', '--undo', '--json'], legacy);
    assert.equal(undo.status, 0, describeSpawn(undo));
    assert.equal(JSON.parse(undo.stdout).followupRetracted.retracted, true);
    assert.deepEqual(s.pins(7), []);
  } finally {
    s.cleanup();
  }
});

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

// A move into Applied, ready to undo. `earlier` is what the ledger held before.
function applied({ earlier = '7\t2026-02-02\tSKIP\tEvaluated\tset-status\t\n', status = 'Applied', notes = '', due = '2026-02-10' } = {}) {
  const s = sandbox({
    status, notes, ledger: `${earlier}7\t2026-02-03\tEvaluated\tApplied\tset-status\t\n`,
    followups: `- next #7 ${due} (set 2026-02-03)\n`,
  });
  const read = (name) => readFileSync(join(s.dir, 'data', name), 'utf-8');
  // Run with `patch`, the body of a preload script that can use fs.
  const runPatched = (patch, args) => {
    const preload = join(s.dir, 'preload.cjs');
    writeFileSync(preload, `const fs = require('fs'); const rename = fs.renameSync;\n${patch}\nrequire('module').syncBuiltinESMExports();\n`);
    return s.run(args, { NODE_OPTIONS: `--require "${preload.replaceAll('\\', '/')}"` });
  };
  return { ...s, runPatched, state: () => [read('applications.md'), read('status-log.tsv'), s.followupsText()] };
}

test('an undo stopped after any of its writes is finished by running it again', () => {
  const cases = [
    {},
    // The old cell's text moves to the front of Notes; the pin's date is behind it.
    { status: 'Applied 2026-01-30 via portal', notes: 'Applied 2026-01-28', due: '2026-02-04' },
    // A date the user chose: it stays.
    { notes: 'Applied 2026-01-30; Applied 2026-01-28', due: '2026-02-04', chosen: true },
    // The same, where the copied cell text would explain that date.
    { status: 'Applied 2026-01-30 via portal', due: '2026-02-06', chosen: true },
  ];
  for (const options of cases) {
    const whole = applied(options);
    try {
      assert.equal(whole.run(['--row', '7', '--undo']).status, 0);
      for (const file of ['follow-ups.md', 'applications.md']) {
        const s = applied(options);
        try {
          const stop = `fs.renameSync = (from, to) => { rename(from, to); if (String(to).endsWith('${file}')) { fs.writeSync(1, 'KILLED'); process.kill(process.pid, 'SIGKILL'); } };`;
          const pins = s.followupsText();
          const stopped = s.runPatched(stop, ['--row', '7', '--undo']);
          // That undo never writes follow-ups.md.
          if (options.chosen && file === 'follow-ups.md') {
            assert.equal(stopped.status, 0, describeSpawn(stopped));
            assert.equal(s.followupsText(), pins);
            continue;
          }
          assert.ifError(stopped.error);
          assert.match(stopped.stdout, /KILLED$/, describeSpawn(stopped));
          // Windows reports a killed process as exit 1, with no signal.
          if (process.platform === 'win32') assert.ok(exitedNonZero(stopped), describeSpawn(stopped));
          else assert.equal(stopped.signal, 'SIGKILL', describeSpawn(stopped));
          const again = s.run(['--row', '7', '--undo', '--json']);
          assert.equal(again.status, 0, describeSpawn(again));
          assert.equal(JSON.parse(again.stdout).newStatus, 'Evaluated');
          assert.deepEqual(s.state(), whole.state(), `${file} ${JSON.stringify(options)}`);
        } finally { s.cleanup(); }
      }
    } finally { whole.cleanup(); }
  }
});

test('a row already back at the prior status keeps its reminder, whatever else its cell holds', () => {
  const pin = '- next #7 2026-02-10 (set 2026-02-03)\n';
  for (const status of ['Evaluated', 'Evaluated 2026-02-01']) {
    const s = sandbox({ status, ledger: '7\t2026-02-03\tEvaluated\tApplied\tset-status\t\n', followups: pin });
    try {
      const r = s.run(['--row', '7', '--undo', '--json']);
      assert.equal(r.status, 0, describeSpawn(r));
      assert.equal(s.followupsText(), pin, status);
    } finally { s.cleanup(); }
  }
});

test('a reminder set after an undo is not taken for one the undo left', () => {
  const s = applied();
  try {
    assert.equal(s.run(['--row', '7', '--undo']).status, 0);
    const chosen = '- next #7 2026-02-10 (set 2026-02-04)\n';
    writeFileSync(join(s.dir, 'data', 'follow-ups.md'), chosen);
    const r = s.run(['--row', '7', '--undo', '--json']);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(JSON.parse(r.stdout).newStatus, 'SKIP');
    assert.equal(s.followupsText(), chosen);
  } finally { s.cleanup(); }
});

test('an undo that cannot write the tracker leaves the row with its follow-up', () => {
  // The note would give a pin seeded now another date.
  const s = applied({ notes: 'Applied 2026-01-30' });
  const before = s.state();
  try {
    const r = s.runPatched(`fs.renameSync = (from, to) => {
      if (String(to).endsWith('applications.md')) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      rename(from, to);
    };`, ['--row', '7', '--undo', '--json']);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.equal(JSON.parse(r.stdout).code, 'write-failure');
    assert.deepEqual(s.state(), before);
  } finally { s.cleanup(); }
});

test('an undo that fails keeps the order of the pins, as the last one counts', () => {
  const seeded = '- next #7 2026-02-10 (set 2026-02-03)\n';
  const older = '- next #7 2026-02-08 (set 2026-02-01)\n';
  const chosen = '- next #7 2026-03-20 (set 2026-02-04) — call back\n';
  // The file is the user's too, and #007 is read as 7.
  for (const followups of [older + seeded, seeded + chosen, older + seeded + chosen, seeded.replace('#7', '#007')]) {
    const s = applied();
    try {
      writeFileSync(join(s.dir, 'data', 'follow-ups.md'), followups);
      const r = s.runPatched(`fs.renameSync = (from, to) => {
        if (String(to).endsWith('applications.md')) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
        rename(from, to);
      };`, ['--row', '7', '--undo', '--json']);
      assert.equal(r.status, 1, describeSpawn(r));
      assert.equal(s.followupsText(), followups);
    } finally { s.cleanup(); }
  }
});

test('a pin removed after the tracker write comes back too when the undo is not logged', () => {
  const seeded = '- next #7 2026-02-10 (set 2026-02-03)\n';
  const late = '- next #7 2026-02-10 (set 2026-02-04)\n';
  const older = '- next #7 2026-02-08 (set 2026-02-01)\n';
  for (const followups of [seeded, '', older + older + seeded]) {
    const s = applied();
    try {
      const file = join(s.dir, 'data', 'follow-ups.md');
      writeFileSync(file, followups);
      const r = s.runPatched(`const { appendFileSync, openSync, writeFileSync } = fs;
      const full = (to) => { if (String(to).endsWith('status-log.tsv')) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); };
      let seeded = false;
      fs.renameSync = (from, to) => {
        rename(from, to);
        if (String(to).endsWith('applications.md') && !seeded) { seeded = true; fs.appendFileSync(${JSON.stringify(file)}, ${JSON.stringify(late)}); }
        full(to);
      };
      fs.appendFileSync = (to, ...rest) => { full(to); return appendFileSync(to, ...rest); };
      fs.writeFileSync = (to, ...rest) => { full(to); return writeFileSync(to, ...rest); };
      fs.openSync = (to, flags, ...rest) => { if (flags !== 'r') full(to); return openSync(to, flags, ...rest); };`, ['--row', '7', '--undo', '--json']);
      assert.equal(r.status, 1, describeSpawn(r));
      assert.match(r.stdout + r.stderr, /undo-not-logged/);
      assert.equal(s.followupsText(), followups + late);
    } finally { s.cleanup(); }
  }
});

test('a pin that replaced the others during an undo that is not logged comes back alone', () => {
  const s = applied();
  try {
    const file = join(s.dir, 'data', 'follow-ups.md');
    writeFileSync(file, '- next #7 2026-02-08 (set 2026-02-01)\n- next #7 2026-02-10 (set 2026-02-03)\n');
    // The dashboard's override drops every pin of the row and writes one.
    const replacement = '- next #7 2026-02-10 (set 2026-02-04)\n';
    const r = s.runPatched(`const { appendFileSync, openSync, writeFileSync } = fs;
    const full = (to) => { if (String(to).endsWith('status-log.tsv')) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); };
    let replaced = false;
    fs.renameSync = (from, to) => {
      rename(from, to);
      if (String(to).endsWith('applications.md') && !replaced) { replaced = true; writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(replacement)}); }
      full(to);
    };
    fs.appendFileSync = (to, ...rest) => { full(to); return appendFileSync(to, ...rest); };
    fs.writeFileSync = (to, ...rest) => { full(to); return writeFileSync(to, ...rest); };
    fs.openSync = (to, flags, ...rest) => { if (flags !== 'r') full(to); return openSync(to, flags, ...rest); };`, ['--row', '7', '--undo', '--json']);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stdout + r.stderr, /undo-not-logged/);
    assert.equal(s.followupsText(), replacement);
  } finally { s.cleanup(); }
});

test('a reminder set while a failing undo runs stays the only one', () => {
  const s = applied();
  try {
    const chosen = '- next #7 2026-03-20 (set 2026-02-04) — call back\n';
    const followups = join(s.dir, 'data', 'follow-ups.md').replaceAll('\\', '/');
    const r = s.runPatched(`fs.renameSync = (from, to) => {
      if (String(to).endsWith('applications.md')) {
        fs.writeFileSync('${followups}', ${JSON.stringify(chosen)});
        throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      }
      rename(from, to);
    };`, ['--row', '7', '--undo', '--json']);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.equal(s.followupsText(), chosen);
  } finally { s.cleanup(); }
});

test('a failed second pin removal is in the JSON result', () => {
  const s = applied();
  try {
    const r = s.runPatched(`const read = fs.readFileSync; let written = false;
    fs.readFileSync = (file, ...rest) => {
      if (written && String(file).endsWith('follow-ups.md')) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return read(file, ...rest);
    };
    fs.renameSync = (from, to) => { rename(from, to); if (String(to).endsWith('applications.md')) written = true; };`, ['--row', '7', '--undo', '--json']);
    assert.equal(r.status, 0, describeSpawn(r));
    const { retracted, reason, pins } = JSON.parse(r.stdout).followupRetracted;
    assert.deepEqual({ retracted, reason, pins: pins.length }, { retracted: true, reason: 'error', pins: 1 });
  } finally { s.cleanup(); }
});

test('a pin seeded while the undo runs is removed too', () => {
  for (const before of ['', '- next #7 2026-02-10 (set 2026-02-03)\n']) {
    const s = applied();
    try {
      const followups = join(s.dir, 'data', 'follow-ups.md').replaceAll('\\', '/');
      writeFileSync(followups, before);
      // The seeder of a move into Applied that is still running, just before the row changes.
      const r = s.runPatched(`fs.renameSync = (from, to) => {
        if (String(to).endsWith('applications.md')) fs.writeFileSync('${followups}', '- next #7 2026-02-10 (set 2026-02-03)\\n');
        rename(from, to);
      };`, ['--row', '7', '--undo', '--json']);
      assert.equal(r.status, 0, describeSpawn(r));
      assert.equal(JSON.parse(r.stdout).followupRetracted.retracted, true);
      assert.deepEqual(s.pins(7), []);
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
