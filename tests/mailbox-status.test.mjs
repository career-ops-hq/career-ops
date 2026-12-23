// tests/mailbox-status.test.mjs — the opt-in status labels of the mailbox mode
// (mailbox-status.mjs) on an invented tracker. No Gmail: a small stand-in applies the
// printed changes, and every CLI run uses a disposable data root.
//
// Run: node --test tests/mailbox-status.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PREFIX, PLACE_FOR, labelsFor, readConfig } from '../mailbox-status.mjs';
import { loadYaml } from '../lib/yaml-document.mjs';
import { loadCanonicalStates } from '../tracker-utils.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ON = 'mailbox_status_labels:\n  enabled: true\n  prefix: Applications\n';

const tracker = statuses => `# Applications

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|---|---|---|---|---|---|---|---|
${Object.entries(statuses).map(([n, s]) => `| ${n} | 2026-11-01 | Example Labs ${n} | Engineer | 4.0/5 | ${s} | ❌ | - | |`).join('\n')}
`;

/** A disposable data root. `threads` maps thread ids to tracker numbers, as the mode matched them. */
function setup(t, { statuses = { 7: 'Applied' }, threads = { t7: 7 }, profile = ON } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mailbox-status-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data', 'mailbox'), { recursive: true });
  mkdirSync(join(root, 'config'));
  const box = {
    record: join(root, 'data', 'mailbox', 'status-labels.json'),
    gmail: {},
    status: s => writeFileSync(join(root, 'data', 'applications.md'), tracker(s)),
    profile: text => writeFileSync(join(root, 'config', 'profile.yml'), text),
    match: map => writeFileSync(join(root, 'data', 'mailbox', 'state.json'), JSON.stringify({
      version: 1, last_run: '2026-12-01',
      threads: Object.fromEntries(Object.entries(map).map(([id, app]) => [id, { app, labels: [], date: '2026-12-01', messages: 1, category: 'receipt' }])),
    })),
    run: (...args) => {
      const env = { ...process.env, CAREER_OPS_ROOT: root };
      delete env.CAREER_OPS_PROFILE;
      delete env.CAREER_OPS_DATA_DIR;
      delete env.CAREER_OPS_TRACKER;
      const r = spawnSync(process.execPath, [join(ROOT, 'mailbox-status.mjs'), ...args], { encoding: 'utf8', env });
      return { code: r.status, out: r.stdout.trim(), err: r.stderr, ops: r.status === 0 ? r.stdout.split('\n').filter(Boolean).map(l => JSON.parse(l)) : [], id: r.stderr.match(/^plan: (\w+)$/m)?.[1] };
    },
    apply: ops => {
      for (const { thread, add, remove } of ops) {
        const now = new Set(box.gmail[thread]);
        add.forEach(l => now.add(l));
        remove.forEach(l => now.delete(l));
        box.gmail[thread] = [...now].sort();
      }
    },
    /** plan (or clear), apply every change, done. */
    sync: (cmd = 'plan') => {
      const p = box.run(cmd);
      assert.equal(p.code, 0, p.err + p.out);
      if (!p.ops.length) return p;
      box.apply(p.ops);
      const d = box.run('done', '--plan', p.id, ...p.ops.map(o => o.thread));
      assert.equal(d.code, 0, d.err + d.out);
      return p;
    },
  };
  box.status(statuses);
  box.match(threads);
  box.profile(profile);
  return box;
}

test('every canonical status has a place, or none on purpose', () => {
  const ids = loadCanonicalStates(join(ROOT, 'templates', 'states.yml')).map(s => s.id).sort();
  assert.deepEqual(Object.keys(PLACE_FOR).sort(), ids);
});

test('off by default: no profile, no block, or enabled false changes nothing', t => {
  for (const profile of ['', 'candidate:\n  full_name: Jane Example\n', 'mailbox_status_labels:\n  prefix: Applications\n', 'mailbox_status_labels:\n  enabled: false\n']) {
    const box = setup(t, { profile });
    const r = box.run('plan');
    assert.equal(r.code, 0);
    assert.equal(r.out, '');
    assert.match(r.err, /status labels are off/);
    assert.equal(existsSync(box.record), false);
  }
});

test('the shipped example config keeps it off', () => {
  const text = readFileSync(join(ROOT, 'config', 'profile.example.yml'), 'utf8');
  assert.equal(readConfig(loadYaml(text)).enabled, false);
  const block = text.match(/^# mailbox_status_labels:\n(?:#   .*\n)+/m)[0].replace(/^# /gm, '');
  assert.deepEqual(readConfig(loadYaml(block)), { enabled: false, prefix: DEFAULT_PREFIX });
});

test('a setting that is not clear is refused, not guessed', () => {
  for (const raw of [true, [], { enabled: 'yes' }, { enabled: 1 }]) assert.throws(() => readConfig({ mailbox_status_labels: raw }), /mailbox_status_labels/);
  for (const prefix of ['', ' a', 'a/', '/a', 'a"b', 'a\nb', 7, 'x'.repeat(201)]) {
    assert.throws(() => readConfig({ mailbox_status_labels: { enabled: true, prefix } }), /prefix/, JSON.stringify(prefix));
  }
  for (const prefix of ['A', 'Job hunt/2026', 'Candidaturas']) assert.equal(readConfig({ mailbox_status_labels: { prefix } }).prefix, prefix);
});

test('each status gets its label, and Past is set with its children', t => {
  const statuses = { 1: 'Applied', 2: 'Responded', 3: 'Assessment', 4: 'Interview', 5: 'Offer', 6: 'Hired', 7: 'Rejected', 8: 'Discarded', 9: 'Evaluated', 10: 'SKIP', 11: 'Speculative' };
  const box = setup(t, { statuses, threads: Object.fromEntries(Object.keys(statuses).map(n => [`t${n}`, Number(n)])) });
  box.sync();
  const ongoing = ['Applications/Ongoing'];
  assert.deepEqual(box.gmail, {
    t1: ongoing, t2: ongoing, t3: ongoing, t4: ongoing, t5: ['Applications/Offers'],
    t6: ['Applications/Past', 'Applications/Past/Accepted'],
    t7: ['Applications/Past', 'Applications/Past/Rejected'],
    t8: ['Applications/Past', 'Applications/Past/Withdrawn'],
  });
  assert.deepEqual(box.run('plan').ops, []);
});

test('a status alias from states.yml counts as its status', t => {
  const box = setup(t, { statuses: { 7: 'Rechazado' } });
  box.sync();
  assert.deepEqual(box.gmail.t7, labelsFor('Applications', 'Past/Rejected'));
});

test('a status change moves the thread, and only then', t => {
  const box = setup(t);
  box.sync();
  // Moved by hand: the recorded status has not changed, so it is left alone.
  box.gmail.t7 = ['Applications/Offers'];
  assert.deepEqual(box.run('plan').ops, []);
  // When the status changes, a label moved by hand comes off too.
  box.status({ 7: 'Rejected' });
  const p = box.sync();
  assert.deepEqual(p.ops, [{
    thread: 't7', add: ['Applications/Past', 'Applications/Past/Rejected'],
    remove: ['Applications/Offers', 'Applications/Ongoing', 'Applications/Past/Accepted', 'Applications/Past/Withdrawn'],
  }]);
  assert.deepEqual(box.gmail.t7, labelsFor('Applications', 'Past/Rejected'));
  assert.match(p.err, /labels used: Applications\/Past, Applications\/Past\/Rejected/);
  // Moved by hand again, Past too: a new status sets its whole target.
  box.gmail.t7 = ['Applications/Offers'];
  box.status({ 7: 'Discarded' });
  assert.deepEqual(box.sync().ops, [{
    thread: 't7', add: ['Applications/Past', 'Applications/Past/Withdrawn'],
    remove: ['Applications/Offers', 'Applications/Ongoing', 'Applications/Past/Accepted', 'Applications/Past/Rejected'],
  }]);
  assert.deepEqual(box.gmail.t7, labelsFor('Applications', 'Past/Withdrawn'));
  box.status({ 7: 'Evaluated' });
  box.sync();
  assert.deepEqual(box.gmail.t7, []);
});

test('a plan applied but never recorded is repaired, even when the status changed in between', t => {
  const box = setup(t);
  box.apply(box.run('plan').ops); // the session ends here, before `done`
  box.status({ 7: 'Rejected' });
  box.sync();
  assert.deepEqual(box.gmail.t7, labelsFor('Applications', 'Past/Rejected'));
  assert.deepEqual(box.run('plan').ops, []);
});

test('a plan half applied is finished by the next one', t => {
  const box = setup(t, { statuses: { 7: 'Applied', 8: 'Applied' }, threads: { t7: 7, t8: 8 } });
  box.sync();
  box.status({ 7: 'Rejected', 8: 'Rejected' });
  const p = box.run('plan');
  box.apply([p.ops[0], { ...p.ops[1], remove: [] }]);
  assert.match(box.run('done', '--plan', p.id, 't7').err, /recorded 1, 1 left/);
  assert.deepEqual(box.run('plan').ops.map(o => o.thread), ['t8']);
  box.sync();
  assert.deepEqual(box.gmail.t8, labelsFor('Applications', 'Past/Rejected'));
});

test('done refuses an unknown plan id and threads the plan does not name', t => {
  const box = setup(t);
  const first = box.run('plan');
  box.status({ 7: 'Offer' });
  const second = box.run('plan');
  assert.notEqual(first.id, second.id);
  const before = readFileSync(box.record, 'utf8');
  for (const args of [['--plan', 'abcdef012345', 't7'], ['--plan', second.id, 't7', 'other'], ['--plan', first.id, 'other']]) {
    const r = box.run('done', ...args);
    assert.equal(r.code, 2);
    assert.match(r.out, /^HALT: /);
  }
  assert.equal(readFileSync(box.record, 'utf8'), before);
  assert.equal(box.run('done', `--plan=${second.id}`, 't7').code, 0);
});

test('asked again before anything changed, plan prints the same id', t => {
  const box = setup(t);
  box.sync();
  box.gmail.t7 = ['Applications/Offers']; // moved by hand
  box.status({ 7: 'Rejected' });
  const first = box.run('plan');
  const again = box.run('plan');
  assert.equal(again.id, first.id);
  assert.deepEqual(again.ops, first.ops, 'the recheck asks for exactly what the user approved');
  // A thread new to the plan too.
  box.match({ t7: 7, t8: 7 });
  const withNew = box.run('plan');
  assert.deepEqual(box.run('plan').ops, withNew.ops);
  assert.notEqual(withNew.id, first.id);
  box.status({ 7: 'Offer' });
  assert.notEqual(box.run('plan').id, withNew.id, 'a tracker change makes another plan');
});

test('a replaced plan applied after the newer one is repaired by the next plan', t => {
  const box = setup(t);
  const older = box.run('plan'); // approved in one session…
  box.status({ 7: 'Rejected' });
  const newer = box.run('plan'); // …while another prints, applies and records this one
  box.apply(newer.ops);
  assert.equal(box.run('done', '--plan', newer.id, 't7').code, 0);
  box.apply(older.ops); // the older one lands last
  const late = box.run('done', '--plan', older.id, 't7');
  assert.equal(late.code, 0, late.out + late.err);
  assert.match(late.err, /was replaced by a newer one/);
  assert.deepEqual(box.gmail.t7, [...labelsFor('Applications', 'Past/Rejected'), 'Applications/Ongoing'].sort());
  box.sync();
  assert.deepEqual(box.gmail.t7, labelsFor('Applications', 'Past/Rejected'));
  assert.deepEqual(box.run('plan').ops, []);
  assert.equal(box.run('done', '--plan', older.id, 't7').code, 2, 'a replaced plan is recorded once');
});

test('a replaced plan that lands after a newer one recorded no labels, and is never recorded, is cleaned up by the next move', t => {
  const box = setup(t);
  const older = box.run('plan'); // approved in one session…
  box.status({ 7: 'Evaluated' });
  const newer = box.run('plan'); // …while another prints, applies and records this one
  box.apply(newer.ops);
  assert.equal(box.run('done', '--plan', newer.id, 't7').code, 0);
  box.apply(older.ops); // the older one lands last, and its session stops before `done`
  assert.deepEqual(box.gmail.t7, ['Applications/Ongoing']);
  box.status({ 7: 'Offer' });
  box.sync();
  assert.deepEqual(box.gmail.t7, labelsFor('Applications', 'Offers'));
});

test('a first plan applied but not recorded, its label moved by hand, is cleaned up by the next move', t => {
  const box = setup(t);
  const first = box.run('plan');
  box.apply(first.ops); // its session stops before `done`
  assert.deepEqual(box.run('plan').ops, first.ops, 'a recheck prints the same change');
  box.gmail.t7 = ['Applications/Offers']; // the user moves it by hand
  box.status({ 7: 'Rejected' });
  box.sync();
  assert.deepEqual(box.gmail.t7, labelsFor('Applications', 'Past/Rejected'));
  assert.deepEqual(box.run('plan').ops, []);
});

test('the profile named by CAREER_OPS_PROFILE turns it on', t => {
  const box = setup(t, { profile: '' });
  const other = join(dirname(box.record), 'other-profile.yml');
  writeFileSync(other, ON);
  const r = spawnSync(process.execPath, [join(ROOT, 'mailbox-status.mjs'), 'plan'], {
    encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: dirname(dirname(dirname(box.record))), CAREER_OPS_PROFILE: other, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '' },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n').map(l => JSON.parse(l)), [{ thread: 't7', add: ['Applications/Ongoing'], remove: [] }]);
});

test('a linked thread follows its application, whatever labels it had and whatever the mode matched', t => {
  const box = setup(t, { statuses: { 7: 'Applied', 8: 'Rejected' }, threads: { t7: 7 } });
  box.gmail = { t7: ['Applications/Ongoing'], old: ['Applications/Ongoing', 'Travel'] };
  assert.equal(box.run('link', 't7', '8').code, 0);
  assert.equal(box.run('link', 'old', '8').code, 0);
  box.sync();
  assert.deepEqual(box.gmail.t7, labelsFor('Applications', 'Past/Rejected'));
  assert.deepEqual(box.gmail.old, [...labelsFor('Applications', 'Past/Rejected'), 'Travel']);
  assert.deepEqual(box.run('plan').ops, []);
});

test('a link made while a plan waits takes the thread out of that plan', t => {
  const box = setup(t, { statuses: { 7: 'Applied', 8: 'Rejected' } });
  const p = box.run('plan');
  box.apply(p.ops);
  box.run('link', 't7', '8');
  assert.equal(box.run('done', '--plan', p.id, 't7').code, 2);
  box.sync();
  assert.deepEqual(box.gmail.t7, labelsFor('Applications', 'Past/Rejected'));
});

test('link refuses an unknown row and a value that is not a thread id', t => {
  const box = setup(t);
  for (const args of [['t1', '99'], ['t1', 'x'], ['a b', '7']]) assert.equal(box.run('link', ...args).code, 2, args.join(' '));
  assert.equal(existsSync(box.record), false);
});

test('a row that is gone, a number used twice and an unknown status leave the thread alone', t => {
  const box = setup(t, { statuses: { 7: 'Applied', 8: 'Applied', 9: 'Applied' }, threads: { t7: 7, t8: 8, t9: 9 } });
  box.sync();
  box.status({ 8: 'Rejected', '08': 'Offer', 9: 'On the moon' });
  const r = box.run('plan');
  assert.deepEqual(r.ops, []);
  assert.match(r.err, /left alone, not a status in templates\/states\.yml: "On the moon"/);
});

test('a new prefix moves the labels, and clear takes them all off, also when off', t => {
  const box = setup(t, { statuses: { 7: 'Rejected' } });
  box.sync();
  box.profile(ON.replace('Applications', 'Jobs'));
  box.sync();
  assert.deepEqual(box.gmail.t7, labelsFor('Jobs', 'Past/Rejected'));
  box.profile('mailbox_status_labels:\n  enabled: false\n');
  box.sync('clear');
  assert.deepEqual(box.gmail.t7, []);
  assert.deepEqual(box.run('clear').ops, []);
});

test('a damaged record stops the run instead of starting over', t => {
  const box = setup(t);
  for (const text of ['{', '[]', '{"version":1,"threads":{"t7":{"app":"7","labels":[]}}}', '{"version":1,"threads":{},"plan":{"id":"x","targets":{"t7":[]}}}']) {
    writeFileSync(box.record, text);
    const r = box.run('plan');
    assert.equal(r.code, 2, text);
    assert.match(r.out, /^HALT: .*status-labels\.json/);
    assert.equal(readFileSync(box.record, 'utf8'), text);
  }
});

test('usage: help works, and a wrong command, flag or count is an error', t => {
  const box = setup(t);
  for (const args of [['--help'], ['-h'], ['plan', '--help']]) {
    const r = spawnSync(process.execPath, [join(ROOT, 'mailbox-status.mjs'), ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /Usage: node mailbox-status\.mjs/);
  }
  for (const args of [[], ['nope'], ['constructor'], ['plan', 'x'], ['plan', '--plan', 'a'], ['done', 't7'], ['done', '--plan'], ['done', '--plan', 'a'], ['link', 't7'], ['plan', '--force']]) {
    assert.equal(box.run(...args).code, 1, args.join(' '));
  }
  assert.equal(existsSync(box.record), false);
});
