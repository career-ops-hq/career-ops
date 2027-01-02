// tests/followup-seed-same-row.test.mjs — a follow-up is scheduled from the
// tracker as it is once the follow-ups lock is held, not as it was before the
// wait. In between, the row can leave Applied, or be deleted and its number
// given to another job.
//
// Run:  node --test tests/followup-seed-same-row.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedFollowup, seedBackfill, withFollowupsLock } from '../followup-seed.mjs';
import { writeFileAtomic } from '../tracker-utils.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FIRST = { company: 'First Co', role: 'Analyst' };
const SECOND = { company: 'Second Co', role: 'Engineer' };

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-same-row-'));
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'profile.yml'), 'candidate:\n  full_name: Test\n');
  return {
    dir,
    trackerPath: join(dir, 'data', 'applications.md'),
    followupsPath: join(dir, 'data', 'follow-ups.md'),
    profilePath: join(dir, 'profile.yml'),
    // The prefix CAREER_OPS_FOLLOWUPS_LOCK has to have to be used.
    lockDir: join(dir, 'career-ops-followups-test.lock'),
  };
}

// Atomic: a child process may be reading the tracker at the same moment.
function writeRow(box, { company, role }, status, { date = '2026-11-02', score = '4.4/5', notes = 'notes', report = '—', url } = {}) {
  writeFileAtomic(box.trackerPath, [
    '# Applications Tracker',
    '',
    `| # | Date | Company | Role | Score | Status | PDF | Report | Notes |${url ? ' URL |' : ''}`,
    `|---|------|---------|------|-------|--------|-----|--------|-------|${url ? '---|' : ''}`,
    ...(company ? [`| 7 | ${date} | ${company} | ${role} | ${score} | ${status} | — | ${report} | ${notes} |${url ? ` ${url} |` : ''}`] : []),
    '',
  ].join('\n'));
}

const pins = (box) => (existsSync(box.followupsPath)
  ? readFileSync(box.followupsPath, 'utf-8').split('\n').filter((line) => line.startsWith('- next #'))
  : []);

/** Start `seed` while the lock is held, change the tracker, then let it go on. */
async function changedWhileWaiting(box, seed, change) {
  let outcome;
  await withFollowupsLock(box.followupsPath, () => {
    outcome = seed().then((value) => ({ value }), (error) => ({ error }));
    change();
  }, { lockDir: box.lockDir });
  return outcome;
}

async function inSandbox(run) {
  const box = sandbox();
  try {
    writeRow(box, FIRST, 'Applied');
    await run(box);
  } finally {
    rmSync(box.dir, { recursive: true, force: true, maxRetries: 10 });
  }
}

const seedFirst = (box) => () => seedFollowup(7, { ...box, expectRow: FIRST, date: '2026-12-10' });

for (const status of ['Applied', 'Evaluated']) {
  test(`a number that now belongs to another ${status} job gets no follow-up`, () => inSandbox(async (box) => {
    const { error } = await changedWhileWaiting(box, seedFirst(box), () => writeRow(box, SECOND, status));
    assert.equal(error?.code, 'ROW_CHANGED');
    assert.match(error.message, /#7 is now Second Co — Engineer, not First Co — Analyst/);
    assert.deepEqual(pins(box), []);
  }));
}

// The command line passes only a number: it stands for the job it named when the
// command started.
const seedNumber = (box) => () => seedFollowup(7, { ...box, date: '2026-12-10' });

test('a number given alone is not seeded for the job that takes it over', () => inSandbox(async (box) => {
  const { error } = await changedWhileWaiting(box, seedNumber(box), () => writeRow(box, SECOND, 'Applied'));
  assert.equal(error?.code, 'ROW_CHANGED');
  assert.deepEqual(pins(box), []);
}));

for (const [what, before, code] of [
  ['is not Applied', (box) => writeRow(box, FIRST, 'Evaluated'), 'NOT_APPLIED'],
  ['is missing', (box) => writeRow(box, {}, ''), 'ROW_NOT_FOUND'],
]) {
  test(`a number whose row ${what} is refused before the wait`, () => inSandbox(async (box) => {
    before(box);
    const { error } = await changedWhileWaiting(box, seedNumber(box), () => writeRow(box, SECOND, 'Applied'));
    assert.equal(error?.code, code);
    assert.deepEqual(pins(box), []);
  }));
}

test('a row deleted during the wait gets no follow-up', () => inSandbox(async (box) => {
  const { error } = await changedWhileWaiting(box, seedFirst(box), () => writeRow(box, {}, ''));
  assert.equal(error?.code, 'ROW_NOT_FOUND');
  assert.deepEqual(pins(box), []);
}));

test('a row that left Applied during the wait gets no follow-up', () => inSandbox(async (box) => {
  const { error } = await changedWhileWaiting(box, seedFirst(box), () => writeRow(box, FIRST, 'Evaluated'));
  assert.equal(error?.code, 'NOT_APPLIED');
  assert.deepEqual(pins(box), []);
}));

test('the same job with a new note, score and date still gets its follow-up', () => inSandbox(async (box) => {
  const { value } = await changedWhileWaiting(box, seedFirst(box), () => writeRow(box, FIRST, 'Applied', { date: '2026-11-20', score: '3.9/5', notes: 'recruiter called' }));
  assert.equal(value?.seeded, true);
  assert.equal(value.appliedDate, '2026-12-10');
  assert.equal(pins(box).length, 1);
}));

// merge-tracker.mjs writes a new title, date and report when it re-evaluates a
// posting, which it recognizes by its URL: the row's cell, else its report's.
const POSTING = 'https://jobs.example.test/p/123456';
const RETITLED = { company: 'First Co', role: 'Senior Analyst' };
const linkedBy = {
  'URL cell': (box, url) => ({ url }),
  'report': (box, url, num) => {
    mkdirSync(join(box.dir, 'reports'), { recursive: true });
    writeFileSync(join(box.dir, 'reports', `${num}-job.md`), `# Eval\n\n**URL:** ${url}\n`);
    return { report: `[${num}](../reports/${num}-job.md)` };
  },
  'report in Notes': (box, url, num) => ({ report: '—', notes: `Report: [3](../reports/003-old.md). Report: ${linkedBy.report(box, url, num).report}.` }),
};
for (const [where, link] of Object.entries(linkedBy)) {
  for (const [what, seed, next] of [
    ['a given date', (box) => seedFollowup(7, { ...box, date: '2026-12-10' }), '2026-12-17'],
    ['only a number', (box) => seedFollowup(7, box), '2026-11-09'],
  ]) {
    test(`the same posting under a new title keeps its follow-up: ${where}, ${what}`, () => inSandbox(async (box) => {
      writeRow(box, FIRST, 'Applied', link(box, POSTING, '012'));
      const { error } = await changedWhileWaiting(box, () => seed(box), () => writeRow(box, RETITLED, 'Applied', { date: '2026-12-01', ...link(box, `${POSTING}?utm_source=x`, '013') }));
      assert.equal(error, undefined);
      assert.deepEqual(pins(box).map((line) => line.split(' ').slice(0, 4).join(' ')), [`- next #7 ${next}`]);
    }));
  }

  for (const [what, was, is] of [
    ['another posting', POSTING, 'https://jobs.example.test/p/999999'],
    ['the same list of openings', 'https://jobs.example.test/', 'https://jobs.example.test/'],
    ['no posting', 'N/A', 'N/A'],
  ]) {
    test(`a number taken over by another job gets no follow-up: ${where}, ${what}`, () => inSandbox(async (box) => {
      writeRow(box, FIRST, 'Applied', link(box, was, '012'));
      const { error } = await changedWhileWaiting(box, seedNumber(box), () => writeRow(box, SECOND, 'Applied', link(box, is, '013')));
      assert.equal(error?.code, 'ROW_CHANGED');
      assert.deepEqual(pins(box), []);
    }));
  }
}

// The key of such a link drops the query that names the posting.
for (const [is, code] of [['#/jobs/detail?utm_source=x&id=101', undefined], ['#/jobs/detail?id=202', 'ROW_CHANGED']]) {
  test(`a posting named in the query of a #/jobs/ route is told by that query: ${is}`, () => inSandbox(async (box) => {
    writeRow(box, FIRST, 'Applied', { url: 'https://jobs.example.test/#/jobs/detail?id=101' });
    const { error } = await changedWhileWaiting(box, seedNumber(box), () => writeRow(box, RETITLED, 'Applied', { url: `https://jobs.example.test/${is}` }));
    assert.equal(error?.code, code);
    assert.equal(pins(box).length, code ? 0 : 1);
  }));
}

test('a shared number is still seeded for the row that was expected', () => inSandbox(async (box) => {
  writeFileSync(box.trackerPath, `${readFileSync(box.trackerPath, 'utf-8').trimEnd()}\n| 7 | 2026-11-03 | Second Co | Engineer | 4.0/5 | Applied | — | — | notes |\n`);
  const result = await seedFollowup(7, { ...box, expectRow: SECOND, date: '2026-12-10' });
  assert.equal(result.seeded, true);
}));

// Backfill has no one job in mind: it dates each Applied row from that row, as it
// is once the lock is held, and reads no reports.
for (const [status, next] of [['Applied', ['2026-11-27']], ['Evaluated', []]]) {
  test(`backfill never gives a job's date to the ${status} job that takes its number`, () => inSandbox(async (box) => {
    const { value } = await changedWhileWaiting(box, () => seedBackfill(box), () => writeRow(box, SECOND, status, { date: '2026-11-20' }));
    assert.deepEqual(value?.seeded.map((row) => row.nextDate), next);
    assert.equal(pins(box).length, next.length);
  }));
}

test('backfill dates each row that shares a number from its own evaluation', () => inSandbox(async (box) => {
  const writeBoth = (notes) => {
    writeRow(box, FIRST, 'Applied', { url: POSTING });
    const first = readFileSync(box.trackerPath, 'utf-8').trimEnd();
    writeRow(box, RETITLED, 'Applied', { url: POSTING, date: '2026-11-20', notes });
    writeFileAtomic(box.trackerPath, `${first}\n${readFileSync(box.trackerPath, 'utf-8').trimEnd().split('\n').at(-1)}\n`);
  };
  writeBoth('notes');
  const { value } = await changedWhileWaiting(box, () => seedBackfill(box), () => writeBoth('recruiter called'));
  assert.deepEqual(value?.seeded.map((row) => row.nextDate), ['2026-11-09', '2026-11-27']);
}));

test('backfill leaves a row marked Applied during the wait to the run that marked it', () => inSandbox(async (box) => {
  writeRow(box, FIRST, 'Evaluated');
  const { value } = await changedWhileWaiting(box, () => seedBackfill(box), () => writeRow(box, FIRST, 'Applied'));
  assert.deepEqual(value?.seeded, []);
  await seedFirst(box)();
  assert.match(pins(box).join('\n'), /^- next #7 2026-12-17 \(set [\d-]+\)$/);
}));

test('backfill still schedules a row that stayed Applied', () => inSandbox(async (box) => {
  const { value } = await changedWhileWaiting(box, () => seedBackfill(box), () => writeRow(box, RETITLED, 'Applied', { score: '3.9/5' }));
  assert.equal(value?.seeded.length, 1);
  assert.equal(pins(box).length, 1);
}));

test('backfill without a tracker fails before the wait', () => inSandbox(async (box) => {
  rmSync(box.trackerPath);
  const { error } = await changedWhileWaiting(box, () => seedBackfill(box), () => writeRow(box, SECOND, 'Applied'));
  assert.equal(error?.code, 'ROW_NOT_FOUND');
  assert.deepEqual(pins(box), []);
}));

/** Run a script and, once `ready` says so, give #7 to another job while the script waits for the follow-ups lock. */
async function runWhileReplaced(box, args, ready) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('CAREER_OPS_')) env[name] = '';
  Object.assign(env, {
    CAREER_OPS_ROOT: box.dir,
    CAREER_OPS_TRACKER: box.trackerPath,
    CAREER_OPS_FOLLOWUPS: box.followupsPath,
    CAREER_OPS_PROFILE: box.profilePath,
    CAREER_OPS_FOLLOWUPS_LOCK: box.lockDir,
  });
  let run;
  await withFollowupsLock(box.followupsPath, async () => {
    const child = spawn(process.execPath, [join(ROOT, args[0]), ...args.slice(1)], { cwd: ROOT, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    run = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
    const deadline = Date.now() + 30_000;
    while (!ready() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(ready(), `${args[0]} never saved the status: ${stderr}`);
    writeRow(box, SECOND, 'Applied');
  }, { lockDir: box.lockDir });
  return run;
}

/** The status log is the last thing written under the tracker lock. */
const statusLogged = (box) => () => existsSync(join(box.dir, 'data', 'status-log.tsv'));

function setStatusWhileReplaced(box, ...args) {
  writeRow(box, FIRST, 'Evaluated');
  return runWhileReplaced(box, ['set-status.mjs', '--row', '7', 'Applied', '--on', '2026-12-10', ...args], statusLogged(box));
}

test('set-status keeps the saved status and says why nothing was scheduled', () => inSandbox(async (box) => {
  const { code, stdout, stderr } = await setStatusWhileReplaced(box, '--json');
  assert.equal(code, 0, stderr);
  const result = JSON.parse(stdout.slice(stdout.indexOf('{')));
  assert.equal(result.newStatus, 'Applied');
  assert.equal(result.followupSeeded.seeded, false);
  assert.match(result.followupSeeded.error, /#7 is now Second Co — Engineer, not First Co — Analyst/);
  assert.match(stderr, /follow-up seeding failed \(status change itself succeeded\)/);
  assert.deepEqual(pins(box), []);
}));

test('set-status does not suggest scheduling one for the other job', () => inSandbox(async (box) => {
  const { code, stderr } = await setStatusWhileReplaced(box);
  assert.equal(code, 0, stderr);
  assert.match(stderr, /#7 is now Second Co/);
  assert.doesNotMatch(stderr, /consider seeding follow-ups/);
  assert.deepEqual(pins(box), []);
}));

test('dedup-tracker does not schedule one for the job that takes over the kept number', () => inSandbox(async (box) => {
  const report = '[12](../reports/012-first-co-2026-11-02.md)';
  writeRow(box, FIRST, 'Evaluated', { score: '4.6/5' });
  const [row] = readFileSync(box.trackerPath, 'utf-8').split('\n').filter((line) => line.startsWith('| 7 '));
  const kept = row.replace('— | notes', `${report} | notes`);
  const duplicate = kept.replace('| 7 ', '| 9 ').replace('Evaluated', 'Applied').replace('4.6/5', '4.0/5');
  writeFileSync(box.trackerPath, readFileSync(box.trackerPath, 'utf-8').replace(row, `${kept}\n${duplicate}`));
  const { code, stderr } = await runWhileReplaced(box, ['dedup-tracker.mjs'], statusLogged(box));
  assert.equal(code, 0, stderr);
  assert.match(stderr, /#7 is now Second Co — Engineer, not First Co — Analyst/);
  assert.deepEqual(pins(box), []);
}));
