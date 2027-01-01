// tests/followup-cadence-stage-date.test.mjs — once a company replies, the
// follow-up clock runs from the reply, not from the application.
//
// A company that replied today was reported overdue since the week after the
// application: the first follow-up counted from the apply date, and the pin
// set-status seeds when a row turns Applied stayed in force after the reply.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localToday } from '../lib/local-today.mjs';
import { replaceNextPin, seedFollowup, seedBackfill } from '../followup-seed.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'cadence-stage-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));

function day(offset) {
  const d = new Date(`${localToday()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

function run(dir, script, ...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = dir;
  const r = spawnSync(process.execPath, [join(ROOT, script), ...args], { cwd: dir, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.status, 0, describeSpawn(r));
  return r.stdout;
}

// A row evaluated 40 days ago, moved through `moves` with set-status.
function workspace(...moves) {
  const dir = mkdtempSync(join(root, 'ws-'));
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'data/applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    `| 7 | ${day(-40)} | Acme | Engineer | 4.0/5 | Evaluated | ❌ | — |  |`,
    '',
  ].join('\n'));
  for (const [status, on] of moves) run(dir, 'set-status.mjs', '7', status, '--on', day(on));
  return dir;
}

const addToFollowups = (dir, line) => appendFileSync(join(dir, 'data/follow-ups.md'), `${line}\n`);

function entry(dir) {
  const { urgency, nextFollowupDate, daysSinceApplication } = JSON.parse(run(dir, 'followup-cadence.mjs')).entries[0];
  return { urgency, next: nextFollowupDate, daysSinceApplication };
}

for (const [status, urgency] of [['Responded', 'urgent'], ['Assessment', 'urgent'], ['Interview', 'waiting']]) {
  test(`${status} today: the first follow-up is due tomorrow, not since last month`, () => {
    const dir = workspace(['Applied', -30], [status, 0]);
    assert.deepEqual(entry(dir), { urgency, next: day(1), daysSinceApplication: 30 });
  });
}

for (const [status, on] of [['Responded', -1], ['Responded', -2], ['Assessment', -2], ['Interview', -1]]) {
  test(`${status} ${-on} day(s) ago with no follow-up since: due, as its next date says`, () => {
    const dir = workspace(['Applied', -30], [status, on]);
    assert.deepEqual(entry(dir), { urgency: 'overdue', next: day(on + 1), daysSinceApplication: 30 });
  });
}

test('a follow-up sent before the reply does not count as an answer to it', () => {
  const dir = workspace(['Applied', -30], ['Responded', -5]);
  addToFollowups(dir, `| 1 | 7 | ${day(-20)} | Acme | Engineer | email | — | — |`);
  assert.deepEqual(entry(dir), { urgency: 'overdue', next: day(-4), daysSinceApplication: 30 });
});

test('a follow-up sent after the reply restarts the clock', () => {
  const dir = workspace(['Applied', -30], ['Responded', -5]);
  addToFollowups(dir, `| 1 | 7 | ${day(-1)} | Acme | Engineer | email | — | — |`);
  assert.deepEqual(entry(dir), { urgency: 'waiting', next: day(2), daysSinceApplication: 30 });
});

test('control: a date the user pinned still wins', () => {
  const dir = workspace(['Applied', -30], ['Responded', -5]);
  addToFollowups(dir, `- next #7 ${day(10)} (set ${day(-6)})`);
  assert.deepEqual(entry(dir), { urgency: 'waiting', next: day(10), daysSinceApplication: 30 });
});

for (const status of ['Responded', 'Assessment', 'Interview']) {
  test(`${status}: a later explicit pin equal to the initial seed date wins`, () => {
    const dir = workspace(['Applied', -4], [status, -2]);
    addToFollowups(dir, `- next #7 ${day(3)} (set ${day(0)})`);
    assert.deepEqual(entry(dir), { urgency: 'waiting', next: day(3), daysSinceApplication: 4 });
    const result = JSON.parse(run(dir, 'followup-cadence.mjs')).entries[0];
    assert.equal(result.nextOverride, day(3));
  });
}

test('an explicit same-date replacement made before the reply still wins', () => {
  const dir = workspace(['Applied', -4], ['Responded', -2]);
  writeFileSync(join(dir, 'data/follow-ups.md'), `- next #7 ${day(3)} (set ${day(-4)})\n`);
  addToFollowups(dir, `- next #7 ${day(3)} (set ${day(-3)})`);
  const result = JSON.parse(run(dir, 'followup-cadence.mjs')).entries[0];
  assert.equal(result.nextOverride, day(3));
  assert.deepEqual(entry(dir), { urgency: 'waiting', next: day(3), daysSinceApplication: 4 });
});

test('a genuine seed stamped today for backdated transitions still yields to the reply', () => {
  const dir = workspace(['Applied', -4], ['Responded', -2]);
  assert.deepEqual(entry(dir), { urgency: 'overdue', next: day(-1), daysSinceApplication: 4 });
});

test('a genuine apply-day seed still yields to the reply', () => {
  const dir = workspace(['Applied', -4], ['Responded', -2]);
  writeFileSync(join(dir, 'data/follow-ups.md'), `- next #7 ${day(3)} (set ${day(-4)})\n`);
  assert.deepEqual(entry(dir), { urgency: 'overdue', next: day(-1), daysSinceApplication: 4 });
});

test('a follow-up after the later same-date pin resumes the stage cadence', () => {
  const dir = workspace(['Applied', -4], ['Responded', -2]);
  writeFileSync(join(dir, 'data/follow-ups.md'), `- next #7 ${day(3)} (set ${day(-4)})\n`);
  addToFollowups(dir, `- next #7 ${day(3)} (set ${day(-1)})`);
  const before = JSON.parse(run(dir, 'followup-cadence.mjs')).entries[0];
  assert.equal(before.nextOverride, day(3));
  assert.equal(before.urgency, 'waiting');
  addToFollowups(dir, `| 1 | 7 | ${day(0)} | Acme | Engineer | email | — | — |`);
  const result = JSON.parse(run(dir, 'followup-cadence.mjs')).entries[0];
  assert.equal(result.nextOverride, null);
  assert.deepEqual(entry(dir), { urgency: 'waiting', next: day(3), daysSinceApplication: 4 });
});

test('control: the seeded pin still applies while the row is Applied', () => {
  const dir = workspace(['Applied', -3]);
  assert.deepEqual(entry(dir), { urgency: 'waiting', next: day(4), daysSinceApplication: 3 });
});

test('replacement API preserves a seed-date choice without accumulating pins', async () => {
  const dir = workspace(['Applied', -4], ['Responded', -2]);
  await replaceNextPin(7, { date: day(3), followupsPath: join(dir, 'data/follow-ups.md') });
  const result = JSON.parse(run(dir, 'followup-cadence.mjs')).entries[0];
  assert.equal(result.nextOverride, day(3));
});

test('a stamped replacement after an unmarked future pin remains explicit', () => {
  const dir = workspace(['Applied', -4], ['Responded', -2]);
  writeFileSync(join(dir, 'data/follow-ups.md'), `- next #7 ${day(20)}\n- next #7 ${day(3)} (set ${day(0)})\n`);
  assert.equal(JSON.parse(run(dir, 'followup-cadence.mjs')).entries[0].nextOverride, day(3));
});

for (const backfill of [false, true]) {
  test(`forced ${backfill ? 'backfill' : 'single seed'} creates the canonical log when missing`, async () => {
    const dir = workspace(['Applied', -4]);
    const followupsPath = join(dir, 'data/follow-ups.md');
    const original = readFileSync(followupsPath, 'utf8');
    rmSync(followupsPath);
    const options = { force: true, trackerPath: join(dir, 'data/applications.md'),
      followupsPath, profilePath: join(dir, 'profile.yml') };
    if (backfill) await seedBackfill(options);
    else await seedFollowup(7, options);
    const header = original.slice(0, original.indexOf('- next #7'));
    assert.ok(header.trim().length > 0);
    assert.equal(readFileSync(followupsPath, 'utf8').split('- next #7')[0], header);
  });
  test(`forced ${backfill ? 'backfill' : 'single seed'} does not manufacture explicit intent`, async () => {
    const dir = workspace(['Applied', -4]);
    // Backfill resolves authored dates, not the transition ledger.
    writeFileSync(join(dir, 'data/applications.md'), [
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|---|',
      `| 7 | ${day(-40)} | Acme | Engineer | 4.0/5 | Applied | ❌ | — | Applied ${day(-4)} |`, '',
    ].join('\n'));
    const options = { force: true, trackerPath: join(dir, 'data/applications.md'),
      followupsPath: join(dir, 'data/follow-ups.md'), profilePath: join(dir, 'profile.yml') };
    if (backfill) await seedBackfill(options);
    else await seedFollowup(7, options);
    run(dir, 'set-status.mjs', '7', 'Responded', '--on', day(-2));
    const result = JSON.parse(run(dir, 'followup-cadence.mjs')).entries[0];
    assert.equal(result.nextOverride, null);
    assert.equal(result.nextFollowupDate, day(-1));
  });
}

test('backfill and cadence agree on a legacy status-cell application date', async () => {
  const dir = workspace();
  writeFileSync(join(dir, 'data/applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    `| 7 | ${day(-40)} | Acme | Engineer | 4.0/5 | Applied (${day(-4)}) | ❌ | — | |`, '',
  ].join('\n'));
  const result = await seedBackfill({ trackerPath: join(dir, 'data/applications.md'),
    followupsPath: join(dir, 'data/follow-ups.md'), profilePath: join(dir, 'profile.yml') });
  assert.equal(result.seeded[0].appDateSource, 'status-cell');
  assert.equal(result.seeded[0].appliedDate, day(-4));
  assert.equal(entry(dir).next, day(3));
});

test('control: without a status log nothing changes', () => {
  const dir = workspace(['Applied', -30], ['Responded', 0]);
  rmSync(join(dir, 'data/status-log.tsv'));
  assert.deepEqual(entry(dir), { urgency: 'overdue', next: day(-23), daysSinceApplication: 40 });
});
