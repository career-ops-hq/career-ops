import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

// A move into Applied writes the tracker, then status-log.tsv, then the
// follow-up. A run killed in between left the later writes undone, and the
// retry found Applied already in the tracker, printed "already Applied" and
// exited 0 without saying what was missing.
const HEAD = '# Applications Tracker\n\n'
  + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
  + '|---|------|---------|------|-------|--------|-----|--------|-------|\n';
const LEDGER_ROW = '1\t2026-06-02\tEvaluated\tApplied\tset-status\t\n';
const PIN = '- next #1 2026-06-09 (set 2026-06-02)\n';

// `ledger` and `followups` are what the killed run had managed to write.
function sandbox(t, { status = 'Applied', notes = '—', ledger, followups, profile, extraRow = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'set-status-interrupted-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const data = join(dir, 'data');
  mkdirSync(data);
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(data, 'applications.md'), `${HEAD}| 1 | 2026-06-01 | Acme | Engineer | 4.2/5 | ${status} | ❌ | — | ${notes} |\n${extraRow}`);
  if (ledger) writeFileSync(join(data, 'status-log.tsv'), ledger);
  if (followups) writeFileSync(join(data, 'follow-ups.md'), followups);
  if (profile) writeFileSync(join(dir, 'config/profile.yml'), profile);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const read = (name) => (existsSync(join(data, name)) ? readFileSync(join(data, name), 'utf8') : '');
  return {
    ledger: () => read('status-log.tsv'),
    followups: () => read('follow-ups.md'),
    run: (...args) => {
      const r = spawnSync(process.execPath, [join(ROOT, 'set-status.mjs'), '--row', '1', ...args, '--json'], {
        cwd: ROOT, encoding: 'utf8', timeout: 30000, env: { ...env, CAREER_OPS_ROOT: dir },
      });
      assert.equal(r.status, 0, describeSpawn(r));
      return { json: JSON.parse(r.stdout), stderr: r.stderr };
    },
  };
}

test('a retry names the missing history and follow-up, and writes neither', (t) => {
  const sb = sandbox(t);
  const { json, stderr } = sb.run('Applied');
  assert.equal(json.changed, false);
  assert.equal(json.statusLogMissing, true);
  assert.equal(json.followupMissing, true);
  assert.match(stderr, /--repair-status-log --on/);
  assert.match(stderr, /--repair-followup/);
  assert.equal(sb.ledger(), '');
  assert.equal(sb.followups(), '');
});

test('the commands it names repair both, and the next retry is silent', (t) => {
  const sb = sandbox(t);
  const { json } = sb.run('Applied', '--repair-status-log', '--on', '2026-06-02', '--repair-followup');
  assert.equal(json.statusLogRepaired, true);
  assert.equal(json.followupSeeded?.seeded, true);
  assert.equal(sb.ledger(), '1\t2026-06-02\t-\tApplied\tcorrection\t\n');
  assert.match(sb.followups(), /next #1 /);
  const again = sb.run('Applied');
  assert.equal(again.json.statusLogMissing, undefined);
  assert.equal(again.json.followupMissing, undefined);
  assert.equal(again.stderr, '');
});

test('only the follow-up is named when the history was written', (t) => {
  const { json, stderr } = sandbox(t, { ledger: LEDGER_ROW }).run('Applied');
  assert.equal(json.statusLogMissing, undefined);
  assert.equal(json.followupMissing, true);
  assert.doesNotMatch(stderr, /--repair-status-log/);
  // The logged day is filled in, so the command works as printed.
  assert.match(stderr, /--repair-followup --on 2026-06-02$/m);
});

test('the follow-up command counts from the application, not the evaluation', (t) => {
  const sb = sandbox(t, { ledger: '1\t2026-06-20\tEvaluated\tApplied\tset-status\t\n' });
  const printed = sb.run('Applied').stderr.match(/set-status\.mjs --row 1 (.*)$/m)[1];
  assert.equal(sb.run(...printed.split(' ')).json.followupSeeded?.nextDate, '2026-06-27');
});

test('a repair that lacks the date it needs says so', (t) => {
  const { json, stderr } = sandbox(t, { followups: PIN }).run('Applied', '--repair-status-log');
  assert.equal(json.statusLogRepair.reason, 'no-history');
  assert.match(stderr, /--repair-status-log --on YYYY-MM-DD/);
});

test('a hand-written ledger spelling counts as Applied', (t) => {
  const ledger = LEDGER_ROW.replace('Applied', 'applied');
  assert.equal(sandbox(t, { ledger, followups: PIN }).run('Applied').stderr, '');
});

test('a day is filled in only when the records agree on it', (t) => {
  const ledger = LEDGER_ROW.replace('2026-06-02', '2026-06-20');
  const day = (options, ...args) => sandbox(t, { ledger, ...options }).run('Applied', ...args)
    .stderr.match(/--repair-followup --on (.*)$/m)?.[1];
  const notes = 'Applied 2026-06-05';
  assert.equal(day({}), '2026-06-20');
  assert.equal(day({ ledger: '', notes }), '2026-06-05');
  assert.equal(day({ notes: 'Applied 2026-06-20' }), '2026-06-20');
  assert.equal(day({ notes: 'Applied 2026-02-31' }), '2026-06-20');
  assert.equal(day({ notes }, '--on', '2026-06-03'), '2026-06-03');
  // The log holds either the --on of the killed run or the day of the edit.
  assert.match(day({ notes }), /^YYYY-MM-DD .*2026-06-05.*2026-06-20/);
});

test('the history command does not take its day from the notes', (t) => {
  // They may still hold the day of an earlier application.
  const line = (...args) => sandbox(t, { notes: 'Applied 2026-06-05', followups: PIN }).run('Applied', ...args).stderr;
  assert.match(line(), /--repair-status-log --on YYYY-MM-DD/);
  assert.match(line('--on', '2026-06-10'), /--repair-status-log --on 2026-06-10$/m);
});

test('nothing is claimed about a row whose number another row shares', (t) => {
  // The history and follow-up below could belong to either row, and so could
  // their absence. No command is printed: the repairs go by number too.
  const other = '| 1 | 2026-06-01 | Globex | Analyst | 4.0/5 | Evaluated | ❌ | — | — |\n';
  for (const written of [{}, { ledger: LEDGER_ROW, followups: PIN }]) {
    const { json, stderr } = sandbox(t, { extraRow: other, ...written }).run('Applied', '--role', 'Engineer');
    assert.equal(json.statusLogMissing, undefined);
    assert.equal(json.followupMissing, undefined);
    assert.match(stderr, /Several rows are #1, .* not checked/);
    assert.doesNotMatch(stderr, /--repair-/);
  }
  // An explicit repair writes nothing either: --undo would read the entry back
  // as the history of whichever row it is asked about.
  for (const ledger of ['', `${LEDGER_ROW}1\t2026-06-03\tApplied\tEvaluated\tset-status\t\n`]) {
    const sb = sandbox(t, { extraRow: other, ledger });
    const { json } = sb.run('Applied', '--role', 'Engineer', '--repair-status-log', '--on', '2026-06-10');
    assert.equal(json.statusLogRepair.reason, 'shared-number');
    assert.equal(sb.ledger(), ledger);
  }
});

test('a complete row is retried silently', (t) => {
  const { json, stderr } = sandbox(t, { ledger: LEDGER_ROW, followups: PIN }).run('Applied');
  assert.equal(json.statusLogMissing, undefined);
  assert.equal(json.followupMissing, undefined);
  assert.equal(stderr, '');
});

test('a history that ends elsewhere does not count as the move into Applied', (t) => {
  const ledger = `${LEDGER_ROW}1\t2026-06-03\tApplied\tEvaluated\tset-status\t\n`;
  const sb = sandbox(t, { ledger, followups: PIN });
  assert.equal(sb.run('Applied').json.statusLogMissing, true);
  // The repair is a second move into Applied. The first keeps its own date.
  sb.run('Applied', '--repair-status-log', '--on', '2026-06-10');
  assert.equal(sb.ledger(), `${ledger}1\t2026-06-10\tEvaluated\tApplied\tset-status\t\n`);
  assert.equal(sb.run('Applied').stderr, '');
});

test('nothing is said about follow-ups when they are turned off', (t) => {
  const { json } = sandbox(t, { ledger: LEDGER_ROW, profile: 'follow_ups:\n  enabled: false\n' }).run('Applied');
  assert.equal(json.followupMissing, undefined);
});

test('an ordinary edit, another state and a dry run stay silent', (t) => {
  assert.equal(sandbox(t).run('Applied', '--note', 'sent by email').stderr, '');
  assert.equal(sandbox(t, { status: 'Rejected' }).run('Rejected').stderr, '');
  assert.equal(sandbox(t).run('Applied', '--dry-run').stderr, '');
});

test('a retry that repeats a note the killed run already saved still reports', (t) => {
  const { json } = sandbox(t, { notes: 'sent by email' }).run('Applied', '--note', 'sent by email');
  assert.equal(json.changed, false);
  assert.equal(json.statusLogMissing, true);
});

test('a real move into Applied is unchanged and silent', (t) => {
  const sb = sandbox(t, { status: 'Evaluated' });
  const { json, stderr } = sb.run('Applied');
  assert.equal(json.changed, true);
  assert.equal(json.statusLogged, true);
  assert.equal(json.followupSeeded?.seeded, true);
  assert.equal(stderr, '');
});
